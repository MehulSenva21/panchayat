import { type PermissionEffect, type Role } from '../../generated/prisma/enums';
import { type Place, type ScopeRef, scopeCovers } from './scope';

export interface AssignmentInput {
  role: Role;
  scope: ScopeRef;
  /** State the assignment's scope lies in (null for NATIONAL): selects the state overrides. */
  stateId: string | null;
}

export interface RolePermissionInput {
  role: Role;
  permissionKey: string;
  stateId: string | null;
  effect: PermissionEffect;
}

export interface GrantInput {
  permission: string;
  scope: ScopeRef;
}

export interface EffectivePermissionsData {
  roles: { role: Role; scope: ScopeRef }[];
  permissions: Record<string, ScopeRef[]>;
}

/**
 * Effective permissions of one user. For every active role assignment (plus the implicit VILLAGER
 * role): the platform defaults of that role, minus the REVOKEs and plus the GRANTs of the state the
 * assignment lies in, each limited to the assignment's scope. Explicit permission grants are added
 * with their own scope.
 */
export function computeEffectivePermissions(
  assignments: AssignmentInput[],
  villagerStateId: string | null,
  rolePermissions: RolePermissionInput[],
  grants: GrantInput[],
): EffectivePermissionsData {
  const permissions: Record<string, ScopeRef[]> = {};
  const add = (key: string, scope: ScopeRef) => {
    const list = (permissions[key] ??= []);
    if (
      !list.some((s) => s.level === scope.level && s.id === scope.id && s.departmentId === scope.departmentId)
    ) {
      list.push(scope);
    }
  };

  const all: AssignmentInput[] = [
    ...assignments,
    { role: 'VILLAGER', scope: { level: 'SELF', id: null }, stateId: villagerStateId },
  ];
  for (const assignment of all) {
    const forRole = rolePermissions.filter((rp) => rp.role === assignment.role);
    const keys = new Set(
      forRole.filter((rp) => rp.stateId === null && rp.effect === 'GRANT').map((rp) => rp.permissionKey),
    );
    if (assignment.stateId !== null) {
      for (const rp of forRole.filter((r) => r.stateId === assignment.stateId)) {
        if (rp.effect === 'REVOKE') keys.delete(rp.permissionKey);
        else keys.add(rp.permissionKey);
      }
    }
    for (const key of keys) add(key, assignment.scope);
  }
  for (const grant of grants) add(grant.permission, grant.scope);

  return { roles: assignments.map(({ role, scope }) => ({ role, scope })), permissions };
}

/** Read-side helper over the computed data. */
export class EffectivePermissions {
  constructor(readonly data: EffectivePermissionsData) {}

  has(permission: string): boolean {
    return (this.data.permissions[permission]?.length ?? 0) > 0;
  }

  scopes(permission: string): ScopeRef[] {
    return this.data.permissions[permission] ?? [];
  }

  /** True when any permission is held at an administrative scope (not only the citizen's SELF scope). */
  isStaff(): boolean {
    return Object.values(this.data.permissions).some((scopes) => scopes.some((s) => s.level !== 'SELF'));
  }

  /** True when the permission is held at a scope that covers the place. */
  covers(permission: string, place: Place): boolean {
    return this.scopes(permission).some((scope) => scopeCovers(scope, place));
  }
}
