/**
 * Scopes of role assignments and permission grants, and whether a scope covers a place.
 * Pure functions: unit-tested without a database.
 */
export const SCOPE_LEVELS = ['NATIONAL', 'STATE', 'DISTRICT', 'TALUKA', 'PANCHAYAT'] as const;
export type ScopeLevel = (typeof SCOPE_LEVELS)[number];

/** Where a permission applies. SELF = only the caller's own data (citizen permissions). */
export interface ScopeRef {
  level: ScopeLevel | 'SELF';
  /** Id of the state / district / taluka / Panchayat; null for NATIONAL and SELF. */
  id: string | null;
  /** DEPARTMENT_OFFICER assignments: the department the permission is limited to. */
  departmentId?: string | null;
}

/** A place in the hierarchy with all its ancestors (a Panchayat knows its taluka, district, state). */
export interface Place {
  stateId?: string | null;
  districtId?: string | null;
  talukaId?: string | null;
  gramPanchayatId?: string | null;
}

export function scopeCovers(scope: ScopeRef, place: Place): boolean {
  switch (scope.level) {
    case 'NATIONAL':
      return true;
    case 'STATE':
      return scope.id !== null && scope.id === place.stateId;
    case 'DISTRICT':
      return scope.id !== null && scope.id === place.districtId;
    case 'TALUKA':
      return scope.id !== null && scope.id === place.talukaId;
    case 'PANCHAYAT':
      return scope.id !== null && scope.id === place.gramPanchayatId;
    default:
      return false;
  }
}

/** The place a scope node itself stands for (used when one scope must contain another). */
export function placeOfScopeNode(level: ScopeLevel, id: string | null, ancestors: Place): Place {
  switch (level) {
    case 'NATIONAL':
      return {};
    case 'STATE':
      return { stateId: id };
    case 'DISTRICT':
      return { stateId: ancestors.stateId, districtId: id };
    case 'TALUKA':
      return { stateId: ancestors.stateId, districtId: ancestors.districtId, talukaId: id };
    case 'PANCHAYAT':
      return { ...ancestors, gramPanchayatId: id };
  }
}

/** "<level>:<id>" or "NATIONAL:ALL", the form stored in role_assignments.scopeKey. */
export function scopeKey(level: ScopeLevel, id: string | null): string {
  return `${level}:${level === 'NATIONAL' ? 'ALL' : id}`;
}

/** Scope columns of role_assignments / permission_grants for a scope node. */
export function scopeColumns(level: ScopeLevel, id: string | null) {
  return {
    scopeLevel: level,
    stateId: level === 'STATE' ? id : null,
    districtId: level === 'DISTRICT' ? id : null,
    talukaId: level === 'TALUKA' ? id : null,
    gramPanchayatId: level === 'PANCHAYAT' ? id : null,
  };
}
