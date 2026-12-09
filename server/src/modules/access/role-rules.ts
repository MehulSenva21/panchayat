import { type Role } from '../../generated/prisma/enums';

/**
 * Administrator roles and their rank. Only these may assign roles, and only roles of a lower rank
 * (SUPER_ADMIN may also appoint another SUPER_ADMIN). Designations (SARPANCH, UP_SARPANCH, TALATI,
 * ...) and staff roles rank below every administrator and can assign nothing, whatever
 * permissions they are given: administration is never implied by a designation.
 */
const ADMIN_RANK: Partial<Record<Role, number>> = {
  SUPER_ADMIN: 100,
  STATE_ADMIN: 80,
  DISTRICT_ADMIN: 60,
  TALUKA_ADMIN: 50,
  PANCHAYAT_ADMIN: 40,
};
const NON_ADMIN_RANK = 10;

export function roleRank(role: Role): number {
  return ADMIN_RANK[role] ?? NON_ADMIN_RANK;
}

export function isAdministratorRole(role: Role): boolean {
  return role in ADMIN_RANK;
}

export function canAssignRole(assignerRole: Role, role: Role): boolean {
  if (!isAdministratorRole(assignerRole) || role === 'VILLAGER') return false;
  if (assignerRole === 'SUPER_ADMIN') return true;
  return roleRank(assignerRole) > roleRank(role);
}

/** Scope levels each role may be held at (mirrors the role_assignments_role_scope_check CHECK). */
export const ROLE_SCOPES: Record<Exclude<Role, 'VILLAGER'>, readonly string[]> = {
  SUPER_ADMIN: ['NATIONAL'],
  STATE_ADMIN: ['STATE'],
  DISTRICT_ADMIN: ['DISTRICT'],
  TALUKA_ADMIN: ['TALUKA'],
  PANCHAYAT_ADMIN: ['PANCHAYAT'],
  SARPANCH: ['PANCHAYAT'],
  UP_SARPANCH: ['PANCHAYAT'],
  TALATI: ['PANCHAYAT'],
  WARD_MEMBER: ['PANCHAYAT'],
  OPERATOR: ['PANCHAYAT'],
  FINANCE_MANAGER: ['STATE', 'PANCHAYAT'],
  CONTENT_MANAGER: ['STATE', 'PANCHAYAT'],
  DEPARTMENT_OFFICER: ['STATE', 'DISTRICT', 'TALUKA', 'PANCHAYAT'],
  AUDITOR: ['STATE', 'DISTRICT', 'TALUKA', 'PANCHAYAT'],
};
