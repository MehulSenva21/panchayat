import { HttpStatus, Injectable } from '@nestjs/common';
import { type RequestMeta } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { maskPhone, normalizePhone } from '../auth/phone';
import { PermissionService } from './permission.service';
import { ROLE_SCOPES } from './role-rules';
import { scopeColumns, scopeKey } from './scope';

/** Serialises bootstrap runs, so two at once cannot both see "no administrator yet". */
const BOOTSTRAP_LOCK = 'rbac:bootstrap-first-super-admin';

export interface BootstrapResult {
  /** created: the role was assigned now; unchanged: this person already is the SUPER_ADMIN. */
  outcome: 'created' | 'unchanged';
  userId: string;
  assignmentId: string;
  /** Last four digits only. */
  maskedPhone: string;
}

/**
 * Creates the first administrator of an empty system: the one case the role model cannot cover
 * through AccessService.assignRole, because every role must be granted by an administrator who
 * outranks it, and none exists yet.
 *
 * The existing rules decide what that first administrator is: only SUPER_ADMIN may exist without a
 * grantor (DB trigger role_assignments_require_grantor), and SUPER_ADMIN is held only at NATIONAL
 * scope (ROLE_SCOPES, DB CHECK). Panchayat roles, including PANCHAYAT_ADMIN, always need a grantor,
 * so after this the SUPER_ADMIN assigns them on the administration website through the normal,
 * permission-checked AccessService.assignRole.
 *
 * Safety:
 * - works only while no active SUPER_ADMIN exists (under an advisory lock); afterwards it refuses,
 *   so it can never add a second administrator or raise anyone's privileges;
 * - only an existing ACTIVE account is promoted (registered through the normal sign-in, with its
 *   consents); the number is validated like everywhere else;
 * - the role row is written by the same scope helpers as assignRole, the database audit trigger
 *   records it, and an application audit entry records how it was created (never the phone number);
 * - the permission cache version is bumped, so the running API sees the role at once.
 * Not reachable over HTTP: only the local-development command (src/cli/make-admin.ts) calls it.
 */
@Injectable()
export class BootstrapAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly permissions: PermissionService,
  ) {}

  async bootstrapSuperAdmin(
    phoneInput: string,
    meta: RequestMeta & { channel: string },
  ): Promise<BootstrapResult> {
    const phone = normalizePhone(phoneInput);
    if (!phone) {
      throw AppException.badRequest('Enter a valid Indian mobile number', undefined, ErrorCode.INVALID_PHONE);
    }
    if (!ROLE_SCOPES.SUPER_ADMIN.includes('NATIONAL')) {
      throw new Error('Role rules changed: SUPER_ADMIN is no longer held at NATIONAL scope');
    }
    const maskedPhone = maskPhone(phone);

    const result = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${BOOTSTRAP_LOCK}))`;
      await tx.$executeRaw`SELECT set_config('app.request_id', ${meta.requestId ?? ''}, true)`;

      const user = await tx.user.findUnique({ where: { phone }, select: { id: true, status: true } });
      if (!user) {
        throw new AppException(
          HttpStatus.NOT_FOUND,
          ErrorCode.NOT_FOUND,
          `No account uses ${maskedPhone}. Sign in once on the Public website or the app to create it, then run this again.`,
        );
      }
      if (user.status !== 'ACTIVE') {
        throw AppException.forbidden(`The account for ${maskedPhone} is ${user.status.toLowerCase()}`);
      }

      const admins = await tx.roleAssignment.findMany({
        where: { role: 'SUPER_ADMIN', revokedAt: null },
        select: { id: true, userId: true },
      });
      const own = admins.find((a) => a.userId === user.id);
      if (own) return { outcome: 'unchanged' as const, userId: user.id, assignmentId: own.id };
      if (admins.length > 0) {
        throw AppException.conflict(
          'A SUPER_ADMIN already exists, so this is not a first-administrator bootstrap. ' +
            'An existing administrator assigns roles on the administration website.',
        );
      }

      const assignment = await tx.roleAssignment.create({
        data: {
          userId: user.id,
          role: 'SUPER_ADMIN',
          ...scopeColumns('NATIONAL', null),
          scopeKey: scopeKey('NATIONAL', null),
          // No grantor: allowed for the bootstrap SUPER_ADMIN only (DB trigger).
          grantedById: null,
        },
        select: { id: true },
      });
      await this.audit.record(
        {
          actorId: null,
          action: 'access.bootstrap-super-admin',
          entityType: 'RoleAssignment',
          entityId: assignment.id,
          changes: {
            userId: user.id,
            role: 'SUPER_ADMIN',
            scopeKey: scopeKey('NATIONAL', null),
            channel: meta.channel,
          },
        },
        meta,
        tx,
      );
      return { outcome: 'created' as const, userId: user.id, assignmentId: assignment.id };
    });

    if (result.outcome === 'created') await this.permissions.invalidate();
    return { ...result, maskedPhone };
  }
}
