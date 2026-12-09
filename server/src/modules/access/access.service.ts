import { HttpStatus, Injectable } from '@nestjs/common';
import { type Principal, type RequestMeta } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { type LanguageCode, resolveLocalized } from '../../common/i18n/localized-text';
import { type Role } from '../../generated/prisma/enums';
import { withActor } from '../../infrastructure/prisma/actor-transaction';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { maskPhone, normalizePhone } from '../auth/phone';
import { SessionService } from '../auth/session.service';
import {
  type AppointOfficialDto,
  type AssignRoleDto,
  type GrantPermissionDto,
  type SetRolePermissionDto,
} from './dto/access.dto';
import { type EffectivePermissions } from './effective-permissions';
import { PermissionService } from './permission.service';
import { canAssignRole, roleRank, ROLE_SCOPES } from './role-rules';
import { type Place, scopeColumns, scopeCovers, scopeKey, type ScopeLevel } from './scope';

const outOfScope = (what: string) =>
  new AppException(HttpStatus.FORBIDDEN, ErrorCode.OUT_OF_SCOPE, `You cannot ${what} at this scope`);

/**
 * Administration of roles, explicit permission grants and the role -> permission matrix. Every
 * write runs with app.actor_id set, so the database audit trigger records the administrator.
 */
@Injectable()
export class AccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissionService: PermissionService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  // ----- the caller -------------------------------------------------------------------

  /**
   * `session.authMethod` says how the *current* session was signed in: administration endpoints accept
   * only STAFF_OTP, so a client can tell an official whose session cannot be used there (signed in
   * through the citizen sign-in, or before the method was recorded) to sign in again.
   */
  myAccess(permissions: EffectivePermissions, principal: Principal) {
    return {
      roles: permissions.data.roles,
      permissions: permissions.data.permissions,
      session: { authMethod: principal.authMethod },
    };
  }

  // ----- role assignments -------------------------------------------------------------

  /** Checks a role, its scope level and department rule; returns the scope id (null for NATIONAL). */
  private roleInput(dto: { role: Role; scopeLevel: ScopeLevel; scopeId?: string; departmentId?: string }) {
    const scopeId = dto.scopeLevel === 'NATIONAL' ? null : (dto.scopeId ?? null);
    if (dto.role === 'VILLAGER') {
      throw AppException.badRequest('VILLAGER is held by every registered citizen and is never assigned');
    }
    if (!ROLE_SCOPES[dto.role].includes(dto.scopeLevel)) {
      throw AppException.badRequest(`${dto.role} can only be held at: ${ROLE_SCOPES[dto.role].join(', ')}`);
    }
    if ((dto.role === 'DEPARTMENT_OFFICER') !== (dto.departmentId !== undefined)) {
      throw AppException.badRequest(
        'departmentId is required for DEPARTMENT_OFFICER and not allowed for other roles',
      );
    }
    return scopeId;
  }

  async assignRole(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: AssignRoleDto,
    meta: RequestMeta,
  ) {
    const scopeId = this.roleInput(dto);
    if (dto.userId === actor.userId) throw AppException.forbidden('You cannot assign roles to yourself');
    await this.requireActiveUser(dto.userId);

    const place = await this.permissionService.placeOfScope(dto.scopeLevel, scopeId);
    this.requireAssignAuthority(permissions, place, dto.role);
    await this.requireDepartmentPosting(dto.departmentId, dto.scopeLevel, scopeId);

    const assignment = await withActor(
      this.prisma,
      { actorId: actor.userId, requestId: meta.requestId },
      (tx) =>
        tx.roleAssignment.create({
          data: {
            userId: dto.userId,
            role: dto.role,
            ...scopeColumns(dto.scopeLevel, scopeId),
            scopeKey: scopeKey(dto.scopeLevel, scopeId),
            departmentId: dto.departmentId,
            grantedById: actor.userId,
          },
        }),
    );
    await this.permissionService.invalidate();
    return assignment;
  }

  /**
   * Appoints an official by mobile number (POST /admin/officials). The same rules as assignRole
   * (role scope, department, authority over the place, never oneself) are checked before anything
   * is written. Then, in one transaction: the account of that number is used, or created when the
   * number has none (no consents are recorded for the person: they accept the terms themselves at
   * their first sign-in), and the role is assigned. Citizen sign-up never grants a role; this is
   * the only way, besides assignRole, that an account becomes an official.
   */
  async appointOfficial(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: AppointOfficialDto,
    meta: RequestMeta,
  ) {
    const phone = normalizePhone(dto.phone);
    if (!phone)
      throw AppException.badRequest('Enter a valid mobile number', undefined, ErrorCode.INVALID_PHONE);
    const scopeId = this.roleInput(dto);
    const place = await this.permissionService.placeOfScope(dto.scopeLevel, scopeId);
    this.requireAssignAuthority(permissions, place, dto.role);
    await this.requireDepartmentPosting(dto.departmentId, dto.scopeLevel, scopeId);
    const key = scopeKey(dto.scopeLevel, scopeId);

    const result = await withActor(
      this.prisma,
      { actorId: actor.userId, requestId: meta.requestId },
      async (tx) => {
        // One appointment per number at a time: two administrators cannot both create the account.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`appoint:${phone}`}))`;
        const existing = await tx.user.findUnique({
          where: { phone },
          select: { id: true, fullName: true, status: true },
        });
        if (existing?.id === actor.userId)
          throw AppException.forbidden('You cannot assign roles to yourself');
        if (existing && existing.status !== 'ACTIVE') {
          throw AppException.conflict('This account is not active. Reactivate it before appointing.');
        }
        if (!existing && !dto.fullName) {
          throw AppException.badRequest(
            'Enter the official’s name: this number has no account yet',
            undefined,
            ErrorCode.FULL_NAME_REQUIRED,
          );
        }
        const user =
          existing ??
          (await tx.user.create({
            data: { phone, fullName: dto.fullName ?? null },
            select: { id: true, fullName: true, status: true },
          }));
        const held = await tx.roleAssignment.count({
          where: { userId: user.id, role: dto.role, scopeKey: key, revokedAt: null },
        });
        if (held > 0) throw AppException.conflict(`This person already holds ${dto.role} for this area`);
        const assignment = await tx.roleAssignment.create({
          data: {
            userId: user.id,
            role: dto.role,
            ...scopeColumns(dto.scopeLevel, scopeId),
            scopeKey: key,
            departmentId: dto.departmentId,
            grantedById: actor.userId,
          },
        });
        await this.audit.record(
          {
            actorId: actor.userId,
            action: 'access.official-appoint',
            entityType: 'User',
            entityId: user.id,
            changes: {
              role: dto.role,
              scopeKey: key,
              assignmentId: assignment.id,
              accountCreated: !existing,
            },
          },
          meta,
          tx,
        );
        return { user, assignment, accountCreated: !existing };
      },
    );
    await this.permissionService.invalidate();
    return {
      user: { id: result.user.id, fullName: result.user.fullName, phone: maskPhone(phone) },
      accountCreated: result.accountCreated,
      assignment: result.assignment,
    };
  }

  /**
   * Roles this administrator may appoint, with the scope levels for each (for the appointment
   * form). Display only: POST /admin/officials checks the authority for the actual place.
   */
  assignableRoles(permissions: EffectivePermissions): { role: Role; scopeLevels: ScopeLevel[] }[] {
    const LEVELS: ScopeLevel[] = ['NATIONAL', 'STATE', 'DISTRICT', 'TALUKA', 'PANCHAYAT'];
    const depth = (level: string) => LEVELS.indexOf(level as ScopeLevel);
    const administrators = permissions.data.roles.filter(
      (held) => held.scope.level !== 'SELF' && canAssignRole(held.role, 'OPERATOR'),
    );
    if (!permissions.has('roles.assign')) return [];
    return (Object.keys(ROLE_SCOPES) as Exclude<Role, 'VILLAGER'>[])
      .map((role) => ({
        role,
        scopeLevels: ROLE_SCOPES[role].filter((level) =>
          administrators.some(
            (held) => canAssignRole(held.role, role) && depth(level) >= depth(held.scope.level),
          ),
        ) as ScopeLevel[],
      }))
      .filter((entry) => entry.scopeLevels.length > 0);
  }

  async revokeRole(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    reason: string,
    meta: RequestMeta,
  ) {
    const assignment = await this.prisma.roleAssignment.findFirst({ where: { id, revokedAt: null } });
    if (!assignment) throw AppException.notFound('Active role assignment');
    if (assignment.userId === actor.userId) throw AppException.forbidden('You cannot revoke your own roles');
    const place = await this.permissionService.placeOfScope(
      assignment.scopeLevel,
      assignment.stateId ?? assignment.districtId ?? assignment.talukaId ?? assignment.gramPanchayatId,
    );
    this.requireAssignAuthority(permissions, place, assignment.role);

    const revoked = await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, (tx) =>
      tx.roleAssignment.update({
        where: { id },
        data: { revokedAt: new Date(), revokedById: actor.userId, revokeReason: reason },
      }),
    );
    await this.permissionService.invalidate();
    return revoked;
  }

  /**
   * A DEPARTMENT_OFFICER role names an active, confirmed department whose area contains the
   * scope (the database checks the same; this gives a clear 400 first).
   */
  private async requireDepartmentPosting(
    departmentId: string | undefined,
    level: ScopeLevel,
    scopeId: string | null,
  ): Promise<void> {
    if (!departmentId) return;
    const cols = scopeColumns(level, scopeId);
    const rows = await this.prisma.$queryRaw<{ usable: boolean; covers: boolean }[]>`
      SELECT (d."isActive" AND d."reviewStatus" = 'CONFIRMED') AS usable,
             department_covers(d.id, ${level}::"ScopeLevel", ${cols.stateId}::uuid, ${cols.districtId}::uuid,
                               ${cols.talukaId}::uuid, ${cols.gramPanchayatId}::uuid) AS covers
        FROM departments d WHERE d.id = ${departmentId}::uuid`;
    const row = rows[0];
    if (!row?.usable) {
      throw AppException.badRequest('Choose an active department', undefined, ErrorCode.INVALID_REFERENCE);
    }
    if (!row.covers) {
      throw AppException.badRequest(
        "The officer's area must be within the department's area",
        undefined,
        ErrorCode.VALIDATION_FAILED,
      );
    }
  }

  /** The authority check of assignRole / revokeRole, for modules that change officer roles. */
  checkAssignAuthority(permissions: EffectivePermissions, place: Place, role: Role): void {
    this.requireAssignAuthority(permissions, place, role);
  }

  /** roles.assign at a covering scope AND an administrator role there that outranks the role. */
  private requireAssignAuthority(permissions: EffectivePermissions, place: Place, role: Role): void {
    if (!permissions.covers('roles.assign', place)) throw outOfScope('assign roles');
    const authority = permissions.data.roles.some(
      (held) => scopeCovers(held.scope, place) && canAssignRole(held.role, role),
    );
    if (!authority) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.ROLE_NOT_ASSIGNABLE,
        `Only an administrator above ${role} for this area can assign or revoke it`,
      );
    }
  }

  // ----- explicit permission grants ---------------------------------------------------

  async grantPermission(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: GrantPermissionDto,
    meta: RequestMeta,
  ) {
    const scopeId = dto.scopeLevel === 'NATIONAL' ? null : (dto.scopeId ?? null);
    if (dto.userId === actor.userId) throw AppException.forbidden('You cannot grant permissions to yourself');
    const permission = await this.prisma.permission.findUnique({ where: { key: dto.permission } });
    if (!permission) throw AppException.notFound('Permission');
    await this.requireActiveUser(dto.userId);

    const place = await this.permissionService.placeOfScope(dto.scopeLevel, scopeId);
    if (!permissions.covers('permissions.grant', place)) throw outOfScope('grant permissions');
    if (!permissions.covers(dto.permission, place)) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.PERMISSION_NOT_GRANTABLE,
        'You can only grant a permission you hold yourself for this area',
      );
    }
    if (dto.expiresAt && new Date(dto.expiresAt) <= new Date()) {
      throw AppException.badRequest('expiresAt must be in the future');
    }
    const grant = await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, (tx) =>
      tx.permissionGrant.create({
        data: {
          userId: dto.userId,
          permission: dto.permission,
          ...scopeColumns(dto.scopeLevel, scopeId),
          reason: dto.reason,
          grantedById: actor.userId,
          expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        },
      }),
    );
    await this.permissionService.invalidate();
    return grant;
  }

  async revokeGrant(actor: Principal, permissions: EffectivePermissions, id: string, meta: RequestMeta) {
    const grant = await this.prisma.permissionGrant.findFirst({ where: { id, revokedAt: null } });
    if (!grant) throw AppException.notFound('Active permission grant');
    const place = await this.permissionService.placeOfScope(
      grant.scopeLevel,
      grant.stateId ?? grant.districtId ?? grant.talukaId ?? grant.gramPanchayatId,
    );
    if (!permissions.covers('permissions.grant', place)) throw outOfScope('revoke permissions');
    const revoked = await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, (tx) =>
      tx.permissionGrant.update({
        where: { id },
        data: { revokedAt: new Date(), revokedById: actor.userId },
      }),
    );
    await this.permissionService.invalidate();
    return revoked;
  }

  // ----- role -> permission matrix ----------------------------------------------------

  async catalogue(lang: LanguageCode) {
    const rows = await this.prisma.permission.findMany({ orderBy: { key: 'asc' } });
    return rows.map((p) => ({
      key: p.key,
      description: resolveLocalized(p.description, lang),
      isAdministrative: p.isAdministrative,
      isReadOnly: p.isReadOnly,
    }));
  }

  async rolePermissions(role: Role | undefined, stateId: string | undefined) {
    return this.prisma.rolePermission.findMany({
      where: { ...(role ? { role } : {}), OR: [{ stateId: null }, ...(stateId ? [{ stateId }] : [])] },
      orderBy: [{ role: 'asc' }, { permissionKey: 'asc' }, { stateId: { sort: 'asc', nulls: 'first' } }],
    });
  }

  async setRolePermission(
    actor: Principal,
    permissions: EffectivePermissions,
    dto: SetRolePermissionDto,
    meta: RequestMeta,
  ) {
    const place: Place = dto.stateId ? await this.permissionService.placeOfScope('STATE', dto.stateId) : {};
    this.requireConfigureAuthority(permissions, place, dto.stateId);
    if (!dto.stateId && dto.effect === 'REVOKE') {
      throw AppException.badRequest(
        'Platform defaults only grant; delete the default or add a state REVOKE instead',
      );
    }
    if (dto.effect === 'GRANT' && !permissions.covers(dto.permissionKey, place)) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.PERMISSION_NOT_GRANTABLE,
        'You can only give roles a permission you hold yourself for this area',
      );
    }
    const stateId = dto.stateId ?? null;
    const row = await withActor(
      this.prisma,
      { actorId: actor.userId, requestId: meta.requestId },
      async (tx) => {
        const existing = await tx.rolePermission.findFirst({
          where: { role: dto.role, permissionKey: dto.permissionKey, stateId },
        });
        return existing
          ? tx.rolePermission.update({
              where: { id: existing.id },
              data: { effect: dto.effect, updatedById: actor.userId },
            })
          : tx.rolePermission.create({
              data: {
                role: dto.role,
                permissionKey: dto.permissionKey,
                stateId,
                effect: dto.effect,
                updatedById: actor.userId,
              },
            });
      },
    );
    await this.permissionService.invalidate();
    return row;
  }

  async deleteRolePermission(
    actor: Principal,
    permissions: EffectivePermissions,
    id: string,
    meta: RequestMeta,
  ) {
    const row = await this.prisma.rolePermission.findUnique({ where: { id } });
    if (!row) throw AppException.notFound('Role permission');
    const place: Place = row.stateId ? await this.permissionService.placeOfScope('STATE', row.stateId) : {};
    this.requireConfigureAuthority(permissions, place, row.stateId ?? undefined);
    await withActor(this.prisma, { actorId: actor.userId, requestId: meta.requestId }, (tx) =>
      tx.rolePermission.delete({ where: { id } }),
    );
    await this.permissionService.invalidate();
  }

  private requireConfigureAuthority(
    permissions: EffectivePermissions,
    place: Place,
    stateId: string | undefined | null,
  ): void {
    if (!permissions.covers('permissions.configure', place)) {
      throw outOfScope(stateId ? 'configure role permissions of this state' : 'change platform defaults');
    }
  }

  // ----- users ------------------------------------------------------------------------

  /**
   * Exact phone lookup, so an administrator can find the person to appoint. Only people the caller's
   * users.read scope covers are found: by home Panchayat, or by any active role assignment inside
   * the scope. Everyone else is "not found", so the lookup cannot be used to probe numbers or read
   * the details of people elsewhere. (A person with neither a home Panchayat nor a role is visible
   * only at national scope: they first set their home Panchayat in the app.)
   */
  async findUserByPhone(phoneInput: string, permissions: EffectivePermissions, lang: LanguageCode = 'gu') {
    const phone = normalizePhone(phoneInput);
    if (!phone)
      throw AppException.badRequest('Enter a valid mobile number', undefined, ErrorCode.INVALID_PHONE);
    const user = await this.prisma.user.findUnique({
      where: { phone },
      select: {
        id: true,
        phone: true,
        fullName: true,
        status: true,
        homePanchayatId: true,
        roleAssignments: {
          where: { revokedAt: null },
          select: {
            id: true,
            role: true,
            scopeLevel: true,
            scopeKey: true,
            departmentId: true,
            createdAt: true,
            stateId: true,
            districtId: true,
            talukaId: true,
            gramPanchayatId: true,
            state: { select: { name: true } },
            district: { select: { name: true } },
            taluka: { select: { name: true } },
            gramPanchayat: { select: { name: true } },
          },
        },
      },
    });
    if (!user || !(await this.coversPerson(permissions, 'users.read', user)))
      throw AppException.notFound('User');
    return {
      ...user,
      roleAssignments: user.roleAssignments.map((a) => ({
        id: a.id,
        role: a.role,
        scopeLevel: a.scopeLevel,
        scopeKey: a.scopeKey,
        departmentId: a.departmentId,
        createdAt: a.createdAt,
        /** The state / district / taluka / Panchayat in the request language; null for NATIONAL. */
        scopeName: (() => {
          const node = a.gramPanchayat ?? a.taluka ?? a.district ?? a.state;
          return node ? resolveLocalized(node.name, lang) : null;
        })(),
      })),
    };
  }

  /** The permission covers the person's home Panchayat or the scope of one of their active roles. */
  private async coversPerson(
    permissions: EffectivePermissions,
    permission: string,
    person: {
      homePanchayatId: string | null;
      roleAssignments: {
        scopeLevel: ScopeLevel;
        stateId: string | null;
        districtId: string | null;
        talukaId: string | null;
        gramPanchayatId: string | null;
      }[];
    },
  ): Promise<boolean> {
    if (permissions.covers(permission, {})) return true; // national
    if (person.homePanchayatId) {
      if (
        permissions.covers(permission, await this.permissionService.placeOfPanchayat(person.homePanchayatId))
      ) {
        return true;
      }
    }
    for (const a of person.roleAssignments) {
      if (a.scopeLevel === 'NATIONAL') continue; // only national scope (checked above) covers it
      const place = await this.permissionService.placeOfScope(
        a.scopeLevel,
        a.stateId ?? a.districtId ?? a.talukaId ?? a.gramPanchayatId,
      );
      if (permissions.covers(permission, place)) return true;
    }
    return false;
  }

  async setUserStatus(
    actor: Principal,
    permissions: EffectivePermissions,
    userId: string,
    status: 'ACTIVE' | 'SUSPENDED',
    reason: string,
    meta: RequestMeta,
  ) {
    if (userId === actor.userId) throw AppException.forbidden('You cannot change your own account status');
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        status: true,
        homePanchayatId: true,
        roleAssignments: { where: { revokedAt: null }, select: { role: true } },
      },
    });
    if (!user || user.status === 'DELETED') throw AppException.notFound('User');
    const place: Place = user.homePanchayatId
      ? await this.permissionService.placeOfPanchayat(user.homePanchayatId)
      : {};
    if (!permissions.covers('users.manage', place)) throw outOfScope('manage this user');
    const targetRank = Math.max(0, ...user.roleAssignments.map((a) => roleRank(a.role)));
    const myRank = Math.max(
      0,
      ...permissions.data.roles.filter((r) => scopeCovers(r.scope, place)).map((r) => roleRank(r.role)),
    );
    if (targetRank >= myRank)
      throw AppException.forbidden('You cannot change the status of an official at or above your level');

    await this.prisma.user.update({ where: { id: userId }, data: { status } });
    if (status === 'SUSPENDED') await this.sessions.revokeAllForUser(userId, 'account_suspended');
    await this.audit.record(
      {
        actorId: actor.userId,
        action: `users.${status === 'SUSPENDED' ? 'suspend' : 'reactivate'}`,
        entityType: 'User',
        entityId: userId,
        changes: { before: user.status, after: status, reason },
      },
      meta,
    );
    return { id: userId, status };
  }

  private async requireActiveUser(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { status: true } });
    if (!user || user.status !== 'ACTIVE') throw AppException.notFound('Active user');
  }
}
