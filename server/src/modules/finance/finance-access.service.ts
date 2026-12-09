import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { type Role, type ScopeLevel } from '../../generated/prisma/enums';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { type EffectivePermissions } from '../access/effective-permissions';
import { PermissionService } from '../access/permission.service';
import { type Place, scopeCovers } from '../access/scope';

/** Fund accounts a caller may act on in one Panchayat: every account, or only the listed ones (D7). */
export type AccountLimit = { all: true } | { all: false; ids: Set<string> };

const NARROWEST_FIRST: ScopeLevel[] = ['PANCHAYAT', 'TALUKA', 'DISTRICT', 'STATE', 'NATIONAL'];

/**
 * Scope and fund-account checks shared by every finance service (DESIGN §6.1):
 *  * the caller's permission must cover the Panchayat (OUT_OF_SCOPE otherwise);
 *  * a Panchayat-scope role assignment with rows in role_assignment_fund_accounts is limited to those accounts
 *    (no rows = all accounts); a permission held at a wider scope, or through a direct grant, is not limited.
 */
@Injectable()
export class FinanceAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissionService: PermissionService,
  ) {}

  placeOfPanchayat(gramPanchayatId: string): Promise<Place> {
    return this.permissionService.placeOfPanchayat(gramPanchayatId);
  }

  /** Resolves the Panchayat and refuses when `permission` does not cover it. */
  async assertPanchayat(
    permissions: EffectivePermissions,
    permission: string,
    gramPanchayatId: string,
  ): Promise<Place> {
    const place = await this.placeOfPanchayat(gramPanchayatId);
    if (!permissions.covers(permission, place)) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.OUT_OF_SCOPE,
        `Your ${permission} permission does not cover this Panchayat`,
      );
    }
    return place;
  }

  async accountLimit(
    userId: string,
    permissions: EffectivePermissions,
    permission: string,
    place: Place,
  ): Promise<AccountLimit> {
    const gramPanchayatId = place.gramPanchayatId;
    if (!gramPanchayatId) return { all: true };
    const wider = permissions
      .scopes(permission)
      .some((scope) => scope.level !== 'PANCHAYAT' && scopeCovers(scope, place));
    if (wider) return { all: true };

    const now = new Date();
    const [grant, assignments] = await Promise.all([
      this.prisma.permissionGrant.findFirst({
        where: {
          userId,
          permission,
          revokedAt: null,
          gramPanchayatId,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        select: { id: true },
      }),
      this.prisma.roleAssignment.findMany({
        where: { userId, revokedAt: null, scopeLevel: 'PANCHAYAT', gramPanchayatId },
        select: { role: true, fundAccounts: { select: { fundAccountId: true } } },
      }),
    ]);
    if (grant) return { all: true };

    const roles = [...new Set(assignments.map((a) => a.role))];
    const rolePermissions = await this.prisma.rolePermission.findMany({
      where: {
        role: { in: roles },
        permissionKey: permission,
        OR: [{ stateId: null }, ...(place.stateId ? [{ stateId: place.stateId }] : [])],
      },
      select: { role: true, stateId: true, effect: true },
    });
    const roleHas = (role: Role) => {
      const override = rolePermissions.find((rp) => rp.role === role && rp.stateId !== null);
      if (override) return override.effect === 'GRANT';
      return rolePermissions.some((rp) => rp.role === role && rp.stateId === null && rp.effect === 'GRANT');
    };

    const ids = new Set<string>();
    let any = false;
    for (const assignment of assignments.filter((a) => roleHas(a.role))) {
      any = true;
      if (assignment.fundAccounts.length === 0) return { all: true };
      for (const row of assignment.fundAccounts) ids.add(row.fundAccountId);
    }
    // Covered through a role we could not attribute (should not happen): not limited, as before Stage 7.
    return any ? { all: false, ids } : { all: true };
  }

  /** Refuses (403 FUND_ACCOUNT_NOT_PERMITTED) when any account is outside the caller's D7 limit. */
  async assertAccounts(
    userId: string,
    permissions: EffectivePermissions,
    permission: string,
    place: Place,
    accountIds: (string | null | undefined)[],
  ): Promise<void> {
    const limit = await this.accountLimit(userId, permissions, permission, place);
    if (limit.all) return;
    const refused = accountIds.filter((id): id is string => !!id && !limit.ids.has(id));
    if (refused.length > 0) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.FUND_ACCOUNT_NOT_PERMITTED,
        'You are not authorised to work with this fund account',
        { fundAccountIds: refused },
      );
    }
  }

  /** Role and scope recorded on a verification record: the narrowest role assignment covering the place. */
  actorRole(
    permissions: EffectivePermissions,
    permission: string,
    place: Place,
  ): { role: Role; level: ScopeLevel } {
    const covering = permissions.data.roles
      .filter((r) => r.scope.level !== 'SELF' && scopeCovers(r.scope, place))
      .sort(
        (a, b) =>
          NARROWEST_FIRST.indexOf(a.scope.level as ScopeLevel) -
          NARROWEST_FIRST.indexOf(b.scope.level as ScopeLevel),
      );
    if (covering.length > 0) return { role: covering[0].role, level: covering[0].scope.level as ScopeLevel };
    // Permission held only through a direct grant.
    const scope = permissions.scopes(permission).find((s) => s.level !== 'SELF' && scopeCovers(s, place));
    return { role: 'VILLAGER', level: (scope?.level as ScopeLevel | undefined) ?? 'PANCHAYAT' };
  }
}
