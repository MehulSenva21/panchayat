import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import { type RequestMeta } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { AppConfigService } from '../../config/app-config.service';
import { type AuthMethod, type DevicePlatform } from '../../generated/prisma/enums';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { REDIS } from '../../infrastructure/redis/redis.module';
import { AuditService } from '../audit/audit.service';
import { newRefreshToken, sha256Hex } from './otp-crypto';
import { sessionExpiry } from './session-policy';

export const JWT_ISSUER = 'gram-panchayat-api';
export const JWT_AUDIENCE = 'gram-panchayat-clients';

export interface DeviceInfo {
  deviceId?: string;
  platform?: DevicePlatform;
}

export interface IssuedTokens {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: string;
  sessionId: string;
}

interface AccessPayload {
  sub: string;
  sid: string;
}

/** Longest a rotation may hold its token's lock (a backstop; a rotation takes milliseconds). */
const REFRESH_LOCK_MS = 5_000;

/** How often a reuse revocation checks whether a running rotation has finished. */
const ROTATION_POLL_MS = 25;

const lockKey = (tokenHash: string) => `auth:refresh:lock:${tokenHash}`;
/** Present while a rotation of the family is writing its successor session. */
const rotatingKey = (familyId: string) => `auth:refresh:rotating:${familyId}`;

type SessionForRefresh = { id: string; userId: string; familyId: string; createdAt: Date };

/** Identifies the client of a rotation (hash of IP and User-Agent); never stored beyond the lock. */
export function clientFingerprint(meta: RequestMeta): string {
  return sha256Hex(`${meta.ipAddress ?? ''}\n${meta.userAgent ?? ''}`);
}

/**
 * Sessions with rotating refresh tokens. Each refresh replaces the token (same session family).
 * A refresh token yields new tokens exactly once; there is no grace period and no sharing of a
 * rotation's result, so a copied token can never obtain a valid session.
 *
 * Presenting a token that has already been rotated, or presenting it from a *different* client
 * while its rotation is running, means it was copied: the whole family is revoked (including the
 * tokens just issued) and the event is audited. The only exception is the rotating client's own
 * parallel request (same IP and User-Agent, within REFRESH_LOCK_MS of the rotation, and before
 * the new token has been used): it gets 409 REFRESH_IN_PROGRESS and no tokens, and should use the
 * tokens the first request receives. Clients should send one refresh at a time per sign-in.
 *
 * Lifetimes (session-policy.ts): citizens slide REFRESH_TOKEN_TTL_DAYS; officials (any active role
 * assignment or permission grant) get an idle timeout and an absolute limit from first sign-in,
 * re-evaluated at every refresh so a new appointment takes effect within one access-token lifetime.
 */
@Injectable()
export class SessionService {
  private readonly logger = new Logger(SessionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /**
   * Starts a new session family. `authMethod` records which sign-in created it; only the sign-in
   * services call this, never with a value taken from the request. It is copied to every refreshed
   * successor and never changes (enforced again by the sessions_auth_method_fixed trigger).
   */
  async start(
    userId: string,
    authMethod: AuthMethod,
    device: DeviceInfo,
    meta: RequestMeta,
  ): Promise<IssuedTokens> {
    return this.issue(userId, randomUUID(), new Date(), authMethod, device, meta);
  }

  async refresh(refreshToken: string, meta: RequestMeta): Promise<IssuedTokens> {
    const tokenHash = sha256Hex(refreshToken);
    const client = clientFingerprint(meta);
    const session = await this.prisma.session.findUnique({
      where: { refreshTokenHash: tokenHash },
      include: { user: { select: { status: true } } },
    });
    if (!session || session.revokedAt) throw this.invalid();
    if (session.rotatedAt) return this.concurrentOrReuse(tokenHash, session, client, meta);
    if (session.expiresAt <= new Date()) throw this.invalid();
    if (session.user.status !== 'ACTIVE') throw this.invalid();

    const locked = await this.redis.set(lockKey(tokenHash), client, 'PX', REFRESH_LOCK_MS, 'NX');
    if (locked !== 'OK') return this.concurrentOrReuse(tokenHash, session, client, meta);

    let rotated = false;
    await this.redis.set(rotatingKey(session.familyId), '1', 'PX', REFRESH_LOCK_MS);
    try {
      // Claim the token in the database too (a backstop should the lock ever expire mid-rotation).
      const claimed = await this.prisma.session.updateMany({
        where: { id: session.id, rotatedAt: null, revokedAt: null },
        data: { rotatedAt: new Date(), lastUsedAt: new Date() },
      });
      if (claimed.count !== 1) return await this.revokeForReuse(session, meta);

      const familyStartedAt = await this.familyStartedAt(session.familyId);
      if ((await this.lifetimeFor(session.userId, familyStartedAt)).expiresAt <= new Date()) {
        await this.revokeFamily(session.familyId, 'session_max_age');
        throw new AppException(
          HttpStatus.UNAUTHORIZED,
          ErrorCode.SESSION_INVALID,
          'This sign-in has reached its maximum length; please sign in again',
        );
      }
      const tokens = await this.issue(
        session.userId,
        session.familyId,
        familyStartedAt,
        session.authMethod,
        { deviceId: session.deviceId ?? undefined, platform: session.platform ?? undefined },
        meta,
      );
      // A copy presented meanwhile revoked the family; hand out nothing (and sweep the successor).
      const still = await this.prisma.session.findUnique({
        where: { id: session.id },
        select: { revokedAt: true },
      });
      if (still?.revokedAt) {
        await this.revokeFamily(session.familyId, 'refresh_token_reuse');
        throw this.reused();
      }
      await this.prisma.deviceToken.updateMany({
        where: { sessionId: session.id },
        data: { sessionId: tokens.sessionId },
      });
      rotated = true;
      return tokens;
    } finally {
      await this.redis.del(rotatingKey(session.familyId));
      // After a successful rotation the lock stays until it expires, so the same client's late
      // parallel request gets 409 rather than ending the sign-in. On failure it is released
      // (compare-and-delete: only our own lock).
      if (!rotated)
        await this.redis.eval(
          "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
          1,
          lockKey(tokenHash),
          client,
        );
    }
  }

  /** Ends the sign-in a refresh token belongs to (used when the access token has already expired). */
  async revokeByRefreshToken(refreshToken: string): Promise<string | null> {
    const session = await this.prisma.session.findUnique({
      where: { refreshTokenHash: sha256Hex(refreshToken) },
      select: { userId: true, familyId: true, revokedAt: true },
    });
    if (!session || session.revokedAt) return null;
    await this.revokeFamily(session.familyId, 'sign_out');
    return session.userId;
  }

  /**
   * The token is being rotated or already was. Only the rotating client's own parallel request,
   * within the lock window and before the new token has itself been used, is told to wait (409,
   * no tokens); anything else is reuse.
   */
  private async concurrentOrReuse(
    tokenHash: string,
    session: SessionForRefresh,
    client: string,
    meta: RequestMeta,
  ): Promise<never> {
    const rotatingClient = await this.redis.get(lockKey(tokenHash));
    if (rotatingClient !== null && rotatingClient === client && !(await this.successorUsed(session))) {
      throw new AppException(
        HttpStatus.CONFLICT,
        ErrorCode.REFRESH_IN_PROGRESS,
        'This sign-in is already being refreshed; use the tokens from that request',
      );
    }
    return this.revokeForReuse(session, meta);
  }

  /** Whether a later token of the family has already been rotated (the holder moved on). */
  private async successorUsed(session: SessionForRefresh): Promise<boolean> {
    const used = await this.prisma.session.count({
      where: { familyId: session.familyId, createdAt: { gt: session.createdAt }, rotatedAt: { not: null } },
    });
    return used > 0;
  }

  private async revokeForReuse(session: SessionForRefresh, meta: RequestMeta): Promise<never> {
    await this.revokeFamily(session.familyId, 'refresh_token_reuse');
    // A rotation running now may write its successor after the sweep above: wait for it to end
    // (bounded by the marker's expiry) and sweep again, so no session of the family survives.
    const deadline = Date.now() + REFRESH_LOCK_MS;
    while (Date.now() < deadline && (await this.redis.exists(rotatingKey(session.familyId)))) {
      await new Promise((resolve) => setTimeout(resolve, ROTATION_POLL_MS));
    }
    await this.revokeFamily(session.familyId, 'refresh_token_reuse');
    this.logger.warn({ familyId: session.familyId }, 'Refresh token reuse: session family revoked');
    await this.audit.record(
      {
        actorId: null, // whoever presented the copied token is unknown
        action: 'auth.refresh-token-reuse',
        entityType: 'User',
        entityId: session.userId,
        changes: { familyId: session.familyId, sessionId: session.id },
      },
      meta,
    );
    throw this.reused();
  }

  private reused(): AppException {
    return new AppException(
      HttpStatus.UNAUTHORIZED,
      ErrorCode.REFRESH_TOKEN_REUSED,
      'This sign-in was ended for safety because an old token was used; please sign in again',
    );
  }

  /** Ends one sign-in (all tokens of the family) and stops push to devices registered in it. */
  async endFamilyOf(sessionId: string, reason: string): Promise<void> {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { familyId: true },
    });
    if (session) await this.revokeFamily(session.familyId, reason);
  }

  async revokeFamily(familyId: string, reason: string): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.deviceToken.deleteMany({ where: { session: { familyId } } }),
      this.prisma.session.updateMany({
        where: { familyId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: reason },
      }),
    ]);
  }

  async revokeAllForUser(userId: string, reason: string): Promise<void> {
    await this.prisma.$transaction([
      this.prisma.deviceToken.deleteMany({ where: { userId } }),
      this.prisma.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: reason },
      }),
    ]);
  }

  async verifyAccessToken(token: string): Promise<AccessPayload> {
    try {
      return await this.jwt.verifyAsync<AccessPayload>(token, {
        secret: this.config.get('JWT_ACCESS_SECRET'),
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      });
    } catch {
      throw this.invalid();
    }
  }

  /** When the sign-in (session family) began: its first session. */
  private async familyStartedAt(familyId: string): Promise<Date> {
    const first = await this.prisma.session.findFirstOrThrow({
      where: { familyId },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    });
    return first.createdAt;
  }

  /** An official holds an active role assignment or an active, unexpired permission grant. */
  private async isOfficial(userId: string): Promise<boolean> {
    const now = new Date();
    const [roles, grants] = await Promise.all([
      this.prisma.roleAssignment.count({ where: { userId, revokedAt: null } }),
      this.prisma.permissionGrant.count({
        where: { userId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      }),
    ]);
    return roles + grants > 0;
  }

  private async lifetimeFor(userId: string, familyStartedAt: Date) {
    return sessionExpiry({
      official: await this.isOfficial(userId),
      now: new Date(),
      familyStartedAt,
      citizenTtlDays: this.config.get('REFRESH_TOKEN_TTL_DAYS'),
      staffIdleMinutes: this.config.get('STAFF_SESSION_IDLE_MINUTES'),
      staffMaxHours: this.config.get('STAFF_SESSION_MAX_HOURS'),
    });
  }

  private async issue(
    userId: string,
    familyId: string,
    familyStartedAt: Date,
    authMethod: AuthMethod | null,
    device: DeviceInfo,
    meta: RequestMeta,
  ): Promise<IssuedTokens> {
    const { token, hash } = newRefreshToken();
    const { expiresAt } = await this.lifetimeFor(userId, familyStartedAt);
    const session = await this.prisma.session.create({
      data: {
        userId,
        familyId,
        refreshTokenHash: hash,
        authMethod,
        deviceId: device.deviceId,
        platform: device.platform,
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
        expiresAt,
        lastUsedAt: new Date(),
      },
      select: { id: true },
    });
    // Never outlive the session itself (officials' sessions can be shorter than the default).
    const expiresIn = Math.max(
      1,
      Math.min(
        this.config.get('JWT_ACCESS_TTL_SECONDS'),
        Math.floor((expiresAt.getTime() - Date.now()) / 1000),
      ),
    );
    const accessToken = await this.jwt.signAsync(
      { sid: session.id },
      {
        subject: userId,
        secret: this.config.get('JWT_ACCESS_SECRET'),
        algorithm: 'HS256',
        expiresIn,
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      },
    );
    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn,
      refreshToken: token,
      refreshExpiresAt: expiresAt.toISOString(),
      sessionId: session.id,
    };
  }

  private invalid(): AppException {
    return new AppException(HttpStatus.UNAUTHORIZED, ErrorCode.SESSION_INVALID, 'Please sign in again');
  }
}
