/**
 * Place pickers (the public profile form, the admin appointment form) read public geography
 * through their own site's server (GET /places?level=…&parent=…), so the browser never needs to
 * reach the API. Only these lookups exist, each with a validated parent id: this is not a
 * pass-through to the API.
 */
export const PLACE_LEVELS = [
  'countries',
  'states',
  'districts',
  'talukas',
  'villages',
  'panchayats',
  'places',
] as const;
export type PlaceLevel = (typeof PLACE_LEVELS)[number];

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PlaceLookup {
  path: string;
  /** Paginated endpoint: read every page. */
  paginated: boolean;
}

/** The API endpoint for a lookup, or null when the request is not one of the allowed lookups. */
export function placeLookup(level: string | null, parent: string | null): PlaceLookup | null {
  if (level === 'countries')
    return parent === null ? { path: '/public/geography/countries', paginated: false } : null;
  // States of every active country, or (with a parent) of one country.
  if (level === 'states' && parent === null) return { path: '/public/geography/states', paginated: false };
  if (parent === null || !UUID.test(parent)) return null;
  switch (level) {
    case 'states':
      return { path: `/public/geography/countries/${parent}/states`, paginated: false };
    case 'villages':
      return { path: `/public/geography/talukas/${parent}/villages`, paginated: false };
    case 'districts':
      return { path: `/public/geography/states/${parent}/districts`, paginated: false };
    case 'talukas':
      return { path: `/public/geography/districts/${parent}/talukas`, paginated: false };
    case 'panchayats':
      return { path: `/public/geography/talukas/${parent}/panchayats`, paginated: true };
    case 'places':
      return { path: `/public/geography/panchayats/${parent}/places`, paginated: false };
    default:
      return null;
  }
}

/** Upper bound on pages read for one taluka (100 Panchayats each). */
export const MAX_PLACE_PAGES = 20;
