import { type PlaceLoader, type PlaceOption } from '@gp/ui';
import { PICKER } from './geography-logic';

const PARENT_KEY = {
  DISTRICT: 'stateId',
  TALUKA: 'districtId',
  PANCHAYAT: 'talukaId',
  VILLAGE: 'gramPanchayatId',
} as const;
const MAX_PAGES = 20;

/**
 * Places for administration pickers, from /session/geography: inactive places included (marked),
 * so an administrator can add a district to a state that is not switched on yet.
 */
export const adminPlaceLoader: PlaceLoader = async (level, parentId) => {
  const options: PlaceOption[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const params = new URLSearchParams({ status: 'all', pageSize: '100', page: String(page) });
    if (level !== 'STATE' && parentId) params.set(PARENT_KEY[level], parentId);
    const response = await fetch(`/session/geography/${PICKER[level].level}?${params.toString()}`, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`geography ${response.status}`);
    const body = (await response.json()) as {
      data: { id: string; displayName: string | null; isActive: boolean }[];
      meta: { totalPages: number };
    };
    options.push(...body.data.map((r) => ({ id: r.id, name: r.displayName ?? '—', inactive: !r.isActive })));
    if (page >= body.meta.totalPages) break;
  }
  return options.sort((a, b) => a.name.localeCompare(b.name));
};

/** Countries for administration forms and filters (inactive ones included, marked). */
export async function adminCountryLoader(): Promise<PlaceOption[]> {
  const response = await fetch('/session/geography/countries?status=all&pageSize=100', {
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`geography ${response.status}`);
  const body = (await response.json()) as {
    data: { id: string; displayName: string | null; isActive: boolean }[];
  };
  return body.data
    .map((r) => ({ id: r.id, name: r.displayName ?? '—', inactive: !r.isActive }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
