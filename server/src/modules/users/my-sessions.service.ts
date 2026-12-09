import { Injectable } from '@nestjs/common';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { SessionService } from '../auth/session.service';
import { maskIp } from './mask-ip';

/**
 * The signed-in person's own sign-ins. A sign-in is a session family; it is identified to the
 * client by its family id, and only ever looked up together with the caller's user id, so one
 * person can neither see nor end another person's sign-ins (unknown and foreign ids both 404).
 */
@Injectable()
export class MySessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async list(principal: Principal) {
    const now = new Date();
    const [current, heads] = await Promise.all([
      this.prisma.session.findUnique({ where: { id: principal.sessionId }, select: { familyId: true } }),
      // The live head of each family: not revoked, not rotated, not expired.
      this.prisma.session.findMany({
        where: { userId: principal.userId, revokedAt: null, rotatedAt: null, expiresAt: { gt: now } },
        orderBy: { lastUsedAt: 'desc' },
        select: {
          familyId: true,
          platform: true,
          userAgent: true,
          ipAddress: true,
          lastUsedAt: true,
          expiresAt: true,
        },
      }),
    ]);
    const started = await this.prisma.session.groupBy({
      by: ['familyId'],
      where: { familyId: { in: heads.map((h) => h.familyId) } },
      _min: { createdAt: true },
    });
    return heads.map((h) => ({
      id: h.familyId,
      current: h.familyId === current?.familyId,
      platform: h.platform,
      userAgent: h.userAgent,
      network: maskIp(h.ipAddress),
      signedInAt: started.find((s) => s.familyId === h.familyId)?._min.createdAt ?? null,
      lastUsedAt: h.lastUsedAt,
      expiresAt: h.expiresAt,
    }));
  }

  async revoke(principal: Principal, familyId: string, meta: RequestMeta): Promise<void> {
    const owned = await this.prisma.session.findFirst({
      where: { familyId, userId: principal.userId, revokedAt: null },
      select: { id: true },
    });
    if (!owned) throw AppException.notFound('Sign-in');
    const current = await this.prisma.session.findUnique({
      where: { id: principal.sessionId },
      select: { familyId: true },
    });
    await this.sessions.revokeFamily(familyId, 'revoked_by_user');
    await this.audit.record(
      {
        actorId: principal.userId,
        action: 'auth.session-revoke',
        entityType: 'User',
        entityId: principal.userId,
        changes: { familyId, current: current?.familyId === familyId },
      },
      meta,
    );
  }
}
