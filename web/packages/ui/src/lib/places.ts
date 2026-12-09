/** Place hierarchy shared by the place pickers (no React: also used by form logic and tests). */

/** State → District → Taluka → Gram Panchayat → Village. */
export const PLACE_LEVELS = ['STATE', 'DISTRICT', 'TALUKA', 'PANCHAYAT', 'VILLAGE'] as const;
export type PlaceLevel = (typeof PLACE_LEVELS)[number];

export const PLACE_LEVEL_LABELS: Record<PlaceLevel, string> = {
  STATE: 'State',
  DISTRICT: 'District',
  TALUKA: 'Taluka',
  PANCHAYAT: 'Gram Panchayat',
  VILLAGE: 'Village',
};

export interface PlaceOption {
  id: string;
  name: string;
  /** Shown as "(inactive)" by pickers that list inactive places (administration). */
  inactive?: boolean;
}

/** The chosen place at each level, from the state down. */
export type PlaceSelection = Partial<Record<PlaceLevel, string>>;

/** Lists the places at `level` under `parentId` (null for states). Rejects on failure. */
export type PlaceLoader = (level: PlaceLevel, parentId: string | null) => Promise<PlaceOption[]>;

/** The selection with `level` set to `id` and every level below it cleared. */
export function selectPlace(value: PlaceSelection, level: PlaceLevel, id: string): PlaceSelection {
  const next: PlaceSelection = {};
  for (const l of PLACE_LEVELS) {
    if (l === level) {
      if (id) next[l] = id;
      break;
    }
    if (value[l]) next[l] = value[l];
  }
  return next;
}

/** The most specific place chosen, or null. */
export function deepestPlace(value: PlaceSelection): { level: PlaceLevel; id: string } | null {
  for (const level of [...PLACE_LEVELS].reverse()) {
    const id = value[level];
    if (id) return { level, id };
  }
  return null;
}
