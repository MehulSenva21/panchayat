import { HttpStatus, Injectable } from '@nestjs/common';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { type ConsentDto, type VerifyOtpDto } from './dto/auth.dto';
import { outstandingConsents } from './consent-rules';
import { ConsentService } from './consent.service';
import { OtpService } from './otp.service';
import { maskPhone, normalizePhone } from './phone';
import { type IssuedTokens, SessionService } from './session.service';

export interface SignInResult extends Omit<IssuedTokens, 'sessionId'> {
  isNewUser: boolean;
  user: { id: string; phone: string; fullName: string | null; preferredLanguageCode: string };
}

/** Mobile OTP sign-in (registration and login are the same flow), refresh and sign-out. */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly consentService: ConsentService,
  ) {}

  /** Always answers the same way whether or not the number is registered. */
  async requestOtp(phoneInput: string, language: string, meta: RequestMeta) {
    const phone = this.normalize(phoneInput);
    return this.otp.request(phone, language, meta);
  }

  async verifyOtp(dto: VerifyOtpDto, language: string, meta: RequestMeta): Promise<SignInResult> {
    const phone = this.normalize(dto.phone);
    await this.otp.verify(phone, dto.code, meta);

    const existing = await this.prisma.user.findUnique({ where: { phone } });
    if (existing && existing.status !== 'ACTIVE') {
      throw new AppException(HttpStatus.FORBIDDEN, ErrorCode.ACCOUNT_SUSPENDED, 'This account is not active');
    }
    // New people accept the current legal documents; existing people accept them again when a
    // version has changed or they withdrew. Checked after the code, so it reveals nothing about
    // whether a number is registered; the code stays valid for the retry with the consents.
    this.consentService.assertCurrentVersions(dto.consents);
    const owed = existing
      ? await this.consentService.outstanding(existing.id)
      : this.consentService.required();
    const missing = outstandingConsents(owed, [], dto.consents ?? []);
    if (missing.length > 0) {
      throw AppException.badRequest(
        existing
          ? 'The terms of service or privacy policy have changed; please accept the current version'
          : 'Please accept the terms of service and privacy policy',
        { required: missing },
        ErrorCode.CONSENT_REQUIRED,
      );
    }
    await this.otp.consume(phone);

    const preferredLanguageCode = await this.registeredLanguage(language);
    const user = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const row = existing
        ? await tx.user.update({
            where: { id: existing.id },
            data: { phoneVerifiedAt: now, lastLoginAt: now },
          })
        : await tx.user.create({
            data: { phone, phoneVerifiedAt: now, lastLoginAt: now, preferredLanguageCode },
          });
      const consents: ConsentDto[] = dto.consents ?? [];
      if (consents.length > 0) {
        await tx.consent.createMany({
          data: consents.map((c) => ({
            userId: row.id,
            purpose: c.purpose,
            version: c.version,
            granted: c.granted,
            ipAddress: meta.ipAddress,
          })),
        });
      }
      await this.audit.record(
        {
          actorId: row.id,
          action: existing ? 'auth.sign-in' : 'auth.register',
          entityType: 'User',
          entityId: row.id,
          changes: { phone: maskPhone(phone) },
        },
        meta,
        tx,
      );
      return row;
    });

    const { sessionId: _sessionId, ...tokens } = await this.sessions.start(
      user.id,
      'OTP_SMS',
      dto.device ?? {},
      meta,
    );
    return {
      ...tokens,
      isNewUser: !existing,
      user: {
        id: user.id,
        phone: user.phone,
        fullName: user.fullName,
        preferredLanguageCode: user.preferredLanguageCode,
      },
    };
  }

  async refresh(refreshToken: string, meta: RequestMeta) {
    const { sessionId: _sessionId, ...tokens } = await this.sessions.refresh(refreshToken, meta);
    return tokens;
  }

  /** Sign-out by refresh token. Says nothing about whether the token was valid. */
  async revoke(refreshToken: string, meta: RequestMeta): Promise<void> {
    const userId = await this.sessions.revokeByRefreshToken(refreshToken);
    if (!userId) return;
    await this.audit.record(
      {
        actorId: userId,
        action: 'auth.sign-out',
        entityType: 'User',
        entityId: userId,
        changes: { method: 'refresh-token' },
      },
      meta,
    );
  }

  async signOut(principal: Principal, everywhere: boolean, meta: RequestMeta): Promise<void> {
    if (everywhere) await this.sessions.revokeAllForUser(principal.userId, 'sign_out_everywhere');
    else await this.sessions.endFamilyOf(principal.sessionId, 'sign_out');
    await this.audit.record(
      {
        actorId: principal.userId,
        action: everywhere ? 'auth.sign-out-everywhere' : 'auth.sign-out',
        entityType: 'User',
        entityId: principal.userId,
      },
      meta,
    );
  }

  private normalize(input: string): string {
    const phone = normalizePhone(input);
    if (!phone)
      throw AppException.badRequest('Enter a valid mobile number', undefined, ErrorCode.INVALID_PHONE);
    return phone;
  }

  private async registeredLanguage(code: string): Promise<string> {
    const language = await this.prisma.language.findUnique({
      where: { code },
      select: { code: true, isEnabled: true },
    });
    return language?.isEnabled ? language.code : 'gu';
  }
}
