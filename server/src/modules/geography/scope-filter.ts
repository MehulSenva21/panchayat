import { type ScopeRef } from '../access/scope';

export type PanchayatWhere =
  | Record<string, never>
  | { stateId: string }
  | { districtId: string }
  | { talukaId: string }
  | { id: string };

/**
 * The Panchayats a set of scopes covers, as Prisma filters on gram_panchayats (OR-ed). SELF scopes
 * (citizen's own data) cover no Panchayat. Returns null when nothing is covered, and [{}] for
 * national scope.
 */
export function panchayatFilters(scopes: ScopeRef[]): PanchayatWhere[] | null {
  const filters: PanchayatWhere[] = [];
  for (const scope of scopes) {
    if (scope.level === 'NATIONAL') return [{}];
    if (scope.id === null) continue;
    switch (scope.level) {
      case 'STATE':
        filters.push({ stateId: scope.id });
        break;
      case 'DISTRICT':
        filters.push({ districtId: scope.id });
        break;
      case 'TALUKA':
        filters.push({ talukaId: scope.id });
        break;
      case 'PANCHAYAT':
        filters.push({ id: scope.id });
        break;
      default:
        break; // SELF
    }
  }
  return filters.length > 0 ? filters : null;
}
