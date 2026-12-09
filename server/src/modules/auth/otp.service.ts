import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { type RequestMeta } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { safeError } from '../../common/errors/safe-error';
import { AppConfigService } from '../../config/app-config.service';
import { REDIS } from '../../infrastructure/redis/redis.module';
import { otpMessage, SMS_SENDER, type SmsSender } from '../../infrastructure/sms/sms-sender';
import { AuditService } from '../audit/audit.service';
import { generateOtp, hmac, safeEqualHex } from './otp-crypto';

/**
 * Atomically counts one verification attempt. Returns -1 when no challenge exists (expired or
 * never requested), otherwise [attempts, storedHash].
 */
/**
 * What a code is for. Codes of different purposes live under different keys and are hashed with
 * the purpose, so a sign-in code can never confirm an account deletion or the other way round.
 * The cooldown and the hourly quotas are shared by all purposes.
 */
export type OtpPurpose = 'sign-in' | 'account-deletion';

const ATTEMPT_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 0 then return -1 end
local attempts = redis.call('HINCRBY', KEYS[1], 'a', 1)
return { attempts, redis.call('HGET', KEYS[1], 'h') }`;

/**
 * One-time passwords in Redis. Only an HMAC of the code is stored (keyed with OTP_HASH_SECRET);
 * Redis keys use an HMAC of the phone number, so neither numbers nor codes appear in Redis.
 * Limits: resend cooldown, per-number hourly quota, per-IP hourly quota, attempts per code.
 * Wrong codes, cancelled codes and exhausted quotas are written to the audit log under entity
 * "OtpChallenge" with the HMAC phone key as id (never the number or the code).
 */
@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(SMS_SENDER) private readonly sms: SmsSender,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
  ) {
    if (config.get('OTP_EXPOSE_IN_RESPONSE')) {
      this.logger.warn(
        'OTP_EXPOSE_IN_RESPONSE is on: sent codes are returned in API responses (testing only)',
      );
    }
  }

  async request(
    phone: string,
    language: string,
    meta: RequestMeta,
    purpose: OtpPurpose = 'sign-in',
  ): Promise<{ expiresIn: number; resendAfter: number; testCode?: string }> {
    const key = this.phoneKey(phone);
    const challenge = challengeKey(purpose, key);
    const ttl = this.config.get('OTP_TTL_SECONDS');
    const cooldown = this.config.get('OTP_RESEND_COOLDOWN_SECONDS');

    const waiting = await this.redis.ttl(`otp:cd:${key}`);
    if (waiting > 0) throw this.rateLimited('Please wait before requesting another code', waiting);
    await this.countOrRefuse(
      `otp:ip:${meta.ipAddress ?? 'unknown'}`,
      this.config.get('OTP_MAX_PER_IP_PER_HOUR'),
      { key, quota: 'request-per-ip', meta },
    );
    await this.countOrRefuse(`otp:hr:${key}`, this.config.get('OTP_MAX_PER_PHONE_PER_HOUR'), {
      key,
      quota: 'request-per-number',
      meta,
    });

    const code = generateOtp();
    await this.redis
      .multi()
      .del(challenge)
      .hset(challenge, 'h', this.codeHash(purpose, key, code), 'a', 0)
      .expire(challenge, ttl)
      .set(`otp:cd:${key}`, '1', 'EX', Math.max(cooldown, 1))
      .exec();

    try {
      const ttlMinutes = Math.ceil(ttl / 60);
      await this.sms.sendOtp({
        phone,
        code,
        message: otpMessage(code, ttlMinutes, language, purpose),
        purpose,
        language,
        ttlMinutes,
      });
    } catch (error) {
      await this.redis.del(challenge, `otp:cd:${key}`);
      this.logger.error({ err: safeError(error), purpose }, 'OTP SMS could not be sent');
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        ErrorCode.OTP_DELIVERY_FAILED,
        'The verification code could not be sent; please try again',
      );
    }
    // Testing only (OTP_EXPOSE_IN_RESPONSE, refused in production by the env schema).
    if (this.config.get('OTP_EXPOSE_IN_RESPONSE'))
      return { expiresIn: ttl, resendAfter: cooldown, testCode: code };
    return { expiresIn: ttl, resendAfter: cooldown };
  }

  /**
   * Throws unless the code matches. Every check counts as an attempt. Call `consume` once the
   * sign-in has succeeded; a code is valid for one sign-in only.
   */
  async verify(
    phone: string,
    code: string,
    meta: RequestMeta,
    purpose: OtpPurpose = 'sign-in',
  ): Promise<void> {
    const key = this.phoneKey(phone);
    const challenge = challengeKey(purpose, key);
    const tag: Record<string, string> = purpose === 'sign-in' ? {} : { purpose };
    await this.countOrRefuse(
      `otp:vip:${meta.ipAddress ?? 'unknown'}`,
      this.config.get('OTP_MAX_PER_IP_PER_HOUR') * 3,
      { key, quota: 'verify-per-ip', meta },
    );

    const result = (await this.redis.eval(ATTEMPT_SCRIPT, 1, challenge)) as -1 | [number, string];
    if (result === -1) {
      throw AppException.badRequest(
        'The code has expired; request a new one',
        undefined,
        ErrorCode.OTP_EXPIRED,
      );
    }
    const [attempts, storedHash] = result;
    const max = this.config.get('OTP_MAX_ATTEMPTS');
    if (attempts > max) {
      await this.redis.del(challenge);
      await this.record('auth.otp-locked', key, { attempts, ...tag }, meta);
      throw new AppException(
        HttpStatus.TOO_MANY_REQUESTS,
        ErrorCode.OTP_TOO_MANY_ATTEMPTS,
        'Too many wrong codes; request a new one',
      );
    }
    if (!/^\d+$/.test(code) || !safeEqualHex(this.codeHash(purpose, key, code), storedHash)) {
      const cancelled = attempts >= max;
      if (cancelled) await this.redis.del(challenge);
      await this.record(
        cancelled ? 'auth.otp-locked' : 'auth.otp-failed',
        key,
        { attempts, remainingAttempts: max - attempts, ...tag },
        meta,
      );
      throw AppException.badRequest(
        'The code is not correct',
        { remainingAttempts: max - attempts },
        ErrorCode.OTP_INVALID,
      );
    }
  }

  /** Single use: only the caller that deletes the challenge wins a concurrent race. */
  async consume(phone: string, purpose: OtpPurpose = 'sign-in'): Promise<void> {
    if ((await this.redis.del(challengeKey(purpose, this.phoneKey(phone)))) !== 1) {
      throw AppException.badRequest(
        'The code has expired; request a new one',
        undefined,
        ErrorCode.OTP_EXPIRED,
      );
    }
  }

  private async countOrRefuse(
    counterKey: string,
    limit: number,
    audit: { key: string; quota: string; meta: RequestMeta },
  ): Promise<void> {
    const [[, count], [, ttl]] = (await this.redis.multi().incr(counterKey).ttl(counterKey).exec()) as [
      [null, number],
      [null, number],
    ];
    if (ttl < 0) await this.redis.expire(counterKey, 3600);
    if (count > limit) {
      // Audit only the first refusal of each window, so a flood cannot flood the audit log too.
      if (count === limit + 1)
        await this.record('auth.otp-quota-exceeded', audit.key, { quota: audit.quota }, audit.meta);
      throw this.rateLimited('Too many requests; try again later', ttl > 0 ? ttl : 3600);
    }
  }

  private record(action: string, key: string, changes: Record<string, string | number>, meta: RequestMeta) {
    return this.audit.record({ action, entityType: 'OtpChallenge', entityId: key, changes }, meta);
  }

  private rateLimited(message: string, retryAfterSeconds: number): AppException {
    return new AppException(HttpStatus.TOO_MANY_REQUESTS, ErrorCode.RATE_LIMITED, message, {
      retryAfterSeconds,
    });
  }

  /** Sign-in keeps its original form, so codes issued before this change stay valid. */
  private codeHash(purpose: OtpPurpose, key: string, code: string): string {
    return hmac(this.secret, purpose === 'sign-in' ? `${key}:${code}` : `${purpose}:${key}:${code}`);
  }

  private phoneKey(phone: string): string {
    return hmac(this.secret, `phone:${phone}`).slice(0, 32);
  }

  private get secret(): string {
    return this.config.get('OTP_HASH_SECRET');
  }
}

function challengeKey(purpose: OtpPurpose, key: string): string {
  return purpose === 'sign-in' ? `otp:c:${key}` : `otp:c:${purpose}:${key}`;
}
