/** Mirrors the API's Role enum. VILLAGER is held implicitly by every registered citizen. */
export const ROLES = [
  'SUPER_ADMIN',
  'STATE_ADMIN',
  'DISTRICT_ADMIN',
  'TALUKA_ADMIN',
  'SARPANCH',
  'UP_SARPANCH',
  'TALATI',
  'WARD_MEMBER',
  'OPERATOR',
  'PANCHAYAT_ADMIN',
  'FINANCE_MANAGER',
  'CONTENT_MANAGER',
  'DEPARTMENT_OFFICER',
  'AUDITOR',
  'VILLAGER',
] as const;
export type Role = (typeof ROLES)[number];

export type ScopeLevel = 'NATIONAL' | 'STATE' | 'DISTRICT' | 'TALUKA' | 'PANCHAYAT';

/** Where a role or permission applies (server/src/modules/access/scope.ts). */
export interface ScopeRef {
  /** SELF: only the person's own records (citizen permissions). */
  level: ScopeLevel | 'SELF';
  /** Id of the state / district / taluka / Panchayat; null for NATIONAL and SELF. */
  id: string | null;
  /** DEPARTMENT_OFFICER: the department the permission is limited to. */
  departmentId?: string | null;
}

/**
 * `data` of GET /me/access. For display only (navigation, hiding actions): the API enforces every
 * permission and scope itself, and its answer (403 / 404) is what counts.
 */
/** How a session was signed in. Only `STAFF_OTP` (the official sign-in) may use administration endpoints. */
export type AuthMethod = 'STAFF_OTP' | 'OTP_SMS';

export interface AccessSummary {
  roles: { role: Role; scope: ScopeRef }[];
  /** Permission key (e.g. `finance.read`) → the scopes it is held at. */
  permissions: Record<string, ScopeRef[]>;
  /** The current session; `authMethod` is null for sessions signed in before it was recorded. */
  session: { authMethod: AuthMethod | null };
}

/** An item of GET /admin/permissions (officials only): the permission catalogue in the request language. */
export interface PermissionInfo {
  key: string;
  description: string;
  isAdministrative: boolean;
  isReadOnly: boolean;
}

/** An active role of a person, as GET /admin/users shows it. */
export interface RoleAssignmentSummary {
  id: string;
  role: Role;
  scopeLevel: ScopeLevel;
  /** `LEVEL:id`, or `NATIONAL:ALL`. */
  scopeKey: string;
  departmentId: string | null;
  createdAt: string;
  /** The state / district / taluka / Panchayat in the request language; null for NATIONAL. */
  scopeName: string | null;
}

/**
 * `data` of GET /admin/users?phone= (users.read): a person inside the caller's scope. Anyone
 * outside it is answered 404, the same as a number with no account.
 */
export interface PersonLookup {
  id: string;
  phone: string;
  fullName: string | null;
  status: 'ACTIVE' | 'SUSPENDED' | 'DELETED';
  homePanchayatId: string | null;
  roleAssignments: RoleAssignmentSummary[];
}

/** Items of GET /admin/officials/assignable-roles: what the caller may appoint, and at which levels. */
export interface AssignableRole {
  role: Role;
  scopeLevels: ScopeLevel[];
}

/** `data` of POST /admin/officials. The phone comes back masked. */
export interface AppointmentResult {
  user: { id: string; fullName: string | null; phone: string };
  /** True when the number had no account and one was created for the official. */
  accountCreated: boolean;
  assignment: { id: string; role: Role; scopeLevel: ScopeLevel; scopeKey: string };
}
