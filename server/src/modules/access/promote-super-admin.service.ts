import { userInfo } from 'node:os';
import { HttpStatus, Injectable } from '@nestjs/common';
import { type RequestMeta } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { maskPhone } from '../auth/phone';
import { PermissionService } from './permission.service';
import { ROLE_SCOPES } from './role-rules';
import { scopeColumns, scopeKey } from './scope';

/** Serialises promotions of one account (the active-role unique index would also refuse a duplicate). */
const PROMOTE_LOCK = 'rbac:promote-super-admin';

/** A mobile number (E.164) or a username, already normalized; see parseIdentifier. */
export type Identifier =
  { kind: 'phone'; phone: string } | { kind: 'username'; username: string } | { kind: 'invalid' };

/** What the operator is shown before confirming: never the full number, name or anything secret. */
export interface PromotionTarget {
  userId: string;
  /** Last four digits only. */
  maskedPhone: string;
  username: string | null;
  /** Active roles, e.g. ["PANCHAYAT_ADMIN @ PANCHAYAT:<id>"]. */
  activeRoles: string[];
  alreadySuperAdmin: boolean;
}

export interface PromotionResult {
  /** created: the role was assigned now; unchanged: the account already is SUPER_ADMIN. */
  outcome: 'created' | 'unchanged';
  userId: string;
  assignmentId: string;
  maskedPhone: string;
}

/**
 * Promotes one existing, active account to SUPER_ADMIN at national scope, for local development
 * (`npm run dev:make-admin` once a SUPER_ADMIN exists). Not reachable over HTTP.
 *
 * - Finds the account by mobile number or username, and refuses unless exactly one live account matches.
 *   It never creates an account and never changes the account row itself.
 * - SUPER_ADMIN at NATIONAL scope only (ROLE_SCOPES, DB CHECK); written with the same scope helpers
 *   as AccessService.assignRole. SUPER_ADMIN is the one role the database allows without a grantor
 *   (trigger role_assignments_require_grantor); the operator is recorded in the audit entry instead.
 * - Idempotent: an account that already holds an active SUPER_ADMIN is left as it is. Other roles are kept.
 * - One transaction: the role row, the database audit trigger's entry and the application audit
 *   entry (operator, target, role, scope; the audit row carries the time) commit together.
 * - The permission cache version is bumped, so the running API sees the role at once. The person
 *   then signs in through the official sign-in (STAFF_OTP); citizen sessions still cannot use /admin.
 * The first-administrator bootstrap (BootstrapAdminService) is separate and unchanged; dev:make-admin
 * uses it while no SUPER_ADMIN exists.
 */
@Injectable()
export class PromoteSuperAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly permissions: PermissionService,
  ) {}

  /** Whether any active SUPER_ADMIN exists (dev:make-admin: bootstrap or promotion). */
  async superAdminExists(): Promise<boolean> {
    return (await this.prisma.roleAssignment.count({ where: { role: 'SUPER_ADMIN', revokedAt: null } })) > 0;
  }

  /** Read-only: resolves the identifier to exactly one live account and describes it. */
  async find(identifier: Identifier): Promise<PromotionTarget> {
    if (identifier.kind === 'invalid') {
      throw AppException.badRequest(
        'Enter a valid Indian mobile number or a username (4–30 characters: a–z, 0–9, "." and "_", starting with a letter)',
      );
    }
    const where =
      identifier.kind === 'phone' ? { phone: identifier.phone } : { username: identifier.username };
    const shown =
      identifier.kind === 'phone' ? maskPhone(identifier.phone) : `username "${identifier.username}"`;
    const users = await this.prisma.user.findMany({
      where,
      take: 2,
      select: {
        id: true,
        phone: true,
        username: true,
        status: true,
        deletedAt: true,
        roleAssignments: {
          where: { revokedAt: null },
          select: { role: true, scopeKey: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (users.length === 0) {
      throw new AppException(
        HttpStatus.NOT_FOUND,
        ErrorCode.NOT_FOUND,
        `No account uses ${shown}. Nothing was changed.`,
      );
    }
    if (users.length > 1) {
      throw AppException.conflict(`${shown} matches more than one account. Nothing was changed.`);
    }
    const [user] = users;
    if (user.status !== 'ACTIVE' || user.deletedAt) {
      throw AppException.forbidden(
        `The account for ${shown} is ${user.deletedAt ? 'deleted' : user.status.toLowerCase()}. Nothing was changed.`,
      );
    }
    return {
      userId: user.id,
      maskedPhone: maskPhone(user.phone),
      username: user.username,
      activeRoles: user.roleAssignments.map((r) => `${r.role} @ ${r.scopeKey}`),
      alreadySuperAdmin: user.roleAssignments.some((r) => r.role === 'SUPER_ADMIN'),
    };
  }

  /** Assigns SUPER_ADMIN (national) to the confirmed account, unless it already holds it. */
  async promote(target: PromotionTarget, meta: RequestMeta & { channel: string }): Promise<PromotionResult> {
    if (!ROLE_SCOPES.SUPER_ADMIN.includes('NATIONAL')) {
      throw new Error('Role rules changed: SUPER_ADMIN is no longer held at NATIONAL scope');
    }
    const nationalKey = scopeKey('NATIONAL', null);

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${PROMOTE_LOCK}:${target.userId}`}))`;
      await tx.$executeRaw`SELECT set_config('app.request_id', ${meta.requestId ?? ''}, true)`;

      // Re-checked under a row lock: the account may have changed since it was shown.
      const [user] = await tx.$queryRaw<{ status: string; deletedAt: Date | null }[]>`
        SELECT status::text AS status, "deletedAt" FROM users WHERE id = ${target.userId}::uuid FOR UPDATE`;
      if (!user || user.status !== 'ACTIVE' || user.deletedAt) {
        throw AppException.conflict(
          'The account changed after it was shown (no longer active). Nothing was changed.',
        );
      }

      const existing = await tx.roleAssignment.findFirst({
        where: { userId: target.userId, role: 'SUPER_ADMIN', revokedAt: null },
        select: { id: true },
      });
      if (existing) return { outcome: 'unchanged' as const, assignmentId: existing.id };

      const assignment = await tx.roleAssignment.create({
        data: {
          userId: target.userId,
          role: 'SUPER_ADMIN',
          ...scopeColumns('NATIONAL', null),
          scopeKey: nationalKey,
          // Allowed for SUPER_ADMIN only (DB trigger); the operator is in the audit entry.
          grantedById: null,
        },
        select: { id: true },
      });
      await this.audit.record(
        {
          actorId: null,
          action: 'access.promote-super-admin',
          entityType: 'RoleAssignment',
          entityId: assignment.id,
          changes: {
            userId: target.userId,
            role: 'SUPER_ADMIN',
            scopeLevel: 'NATIONAL',
            scopeKey: nationalKey,
            channel: meta.channel,
            operator: operatorName(),
            keptRoles: target.activeRoles,
          },
        },
        meta,
        tx,
      );
      return { outcome: 'created' as const, assignmentId: assignment.id };
    });

    if (result.outcome === 'created') await this.permissions.invalidate();
    return { ...result, userId: target.userId, maskedPhone: target.maskedPhone };
  }
}

/** The local operating-system account that ran the command (there is no signed-in user in a CLI). */
function operatorName(): string {
  try {
    return `os-user:${userInfo().username}`;
  } catch {
    return 'os-user:unknown';
  }
}
