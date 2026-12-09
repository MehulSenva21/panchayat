import { type PlaceLevel, type PlaceSelection, deepestPlace } from '@gp/ui/places';

/**
 * Geographic Management: the five levels, what each form asks for, form values ↔ API bodies, and
 * the API's answers in words. The API checks everything again (scope, uniqueness, formats).
 */

export const GEO_LEVELS = ['countries', 'states', 'districts', 'talukas', 'panchayats', 'villages'] as const;
export type GeoLevel = (typeof GEO_LEVELS)[number];

export function isGeoLevel(value: string): value is GeoLevel {
  return (GEO_LEVELS as readonly string[]).includes(value);
}

interface LevelInfo {
  title: string;
  singular: string;
  /** The picker level of records of this level (null for countries, which are above the pickers). */
  self: PlaceLevel | null;
  /** The parent chosen when adding (and the deepest filter, unless `filter`); null for states. */
  parent: PlaceLevel | null;
  /** The deepest list filter, when deeper than the parent. */
  filter?: PlaceLevel;
  /** Villages: an optional Gram Panchayat in the taluka, which can be set once (on adding or later). */
  panchayat?: boolean;
  child: GeoLevel | null;
  /** States: chosen from the countries (not a picker level); fixed once created. */
  country?: boolean;
  /** iso: the two-letter ISO 3166-1 code of a country. */
  code: 'iso' | 'required' | 'optional' | 'none';
  description: boolean;
  pincode: boolean;
  slug: boolean;
  lgdCode: boolean;
  group: boolean;
}

export const LEVELS: Record<GeoLevel, LevelInfo> = {
  countries: {
    title: 'Countries',
    singular: 'country',
    self: null,
    parent: null,
    child: 'states',
    code: 'iso',
    description: true,
    pincode: false,
    slug: false,
    lgdCode: false,
    group: false,
  },
  states: {
    title: 'States',
    singular: 'state',
    self: 'STATE',
    parent: null,
    child: 'districts',
    country: true,
    code: 'required',
    description: true,
    pincode: false,
    slug: false,
    lgdCode: false,
    group: false,
  },
  districts: {
    title: 'Districts',
    singular: 'district',
    self: 'DISTRICT',
    parent: 'STATE',
    child: 'talukas',
    code: 'optional',
    description: true,
    pincode: false,
    slug: false,
    lgdCode: false,
    group: false,
  },
  talukas: {
    title: 'Talukas',
    singular: 'taluka',
    self: 'TALUKA',
    parent: 'DISTRICT',
    child: 'panchayats',
    code: 'optional',
    description: true,
    pincode: false,
    slug: false,
    lgdCode: false,
    group: false,
  },
  panchayats: {
    title: 'Gram Panchayats',
    singular: 'Gram Panchayat',
    self: 'PANCHAYAT',
    parent: 'TALUKA',
    child: 'villages',
    code: 'none',
    description: false,
    pincode: false,
    slug: true,
    lgdCode: true,
    group: true,
  },
  villages: {
    title: 'Villages',
    singular: 'village',
    self: 'VILLAGE',
    parent: 'TALUKA',
    filter: 'PANCHAYAT',
    panchayat: true,
    child: null,
    code: 'optional',
    description: true,
    pincode: true,
    slug: false,
    lgdCode: true,
    group: false,
  },
};

/** Picker level → admin list path and the filter / parent field that names it. */
export const PICKER: Record<PlaceLevel, { level: GeoLevel; key: string }> = {
  STATE: { level: 'states', key: 'stateId' },
  DISTRICT: { level: 'districts', key: 'districtId' },
  TALUKA: { level: 'talukas', key: 'talukaId' },
  PANCHAYAT: { level: 'panchayats', key: 'gramPanchayatId' },
  VILLAGE: { level: 'villages', key: 'villageId' },
};

type Localized = { en?: string; gu?: string };
type Ref = { id: string; name: string | null };

/** A row of the admin lists and details (/admin/geography/<level>). */
export interface GeoRow {
  id: string;
  name: Localized;
  displayName: string | null;
  description: Localized | null;
  isActive: boolean;
  code?: string | null;
  pincode?: string | null;
  slug?: string;
  lgdCode?: number | null;
  isGroupPanchayat?: boolean;
  defaultLanguageCode?: string;
  country?: Ref;
  state?: Ref;
  district?: Ref;
  taluka?: Ref;
  /** Villages: null while not linked to a Gram Panchayat. */
  gramPanchayat?: Ref | null;
  counts?: Record<string, number>;
  createdBy: { id: string; fullName: string | null } | null;
  createdAt: string;
  updatedAt: string;
  canManage: boolean;
}

export interface GeoFilters {
  search: string;
  status: 'all' | 'active' | 'inactive';
  places: PlaceSelection;
  /** States: only those of this country ('' for every country). */
  countryId: string;
}

/** The query string of a list request (only the most specific place filter is needed). */
export function listQuery(filters: GeoFilters, page: number, pageSize = 20): string {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
    status: filters.status,
  });
  const search = filters.search.trim();
  if (search) params.set('search', search.slice(0, 100));
  const deepest = deepestPlace(filters.places);
  if (deepest) params.set(PICKER[deepest.level].key, deepest.id);
  if (filters.countryId) params.set('countryId', filters.countryId);
  return params.toString();
}

/** Filters from a page URL (links such as "View districts" of a state). */
export function filtersFromParams(params: Record<string, string | string[] | undefined>): GeoFilters {
  const places: PlaceSelection = {};
  const one = (key: string) => {
    const value = params[key];
    return typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined;
  };
  for (const level of ['STATE', 'DISTRICT', 'TALUKA', 'PANCHAYAT'] as const) {
    const id = one(PICKER[level].key);
    if (!id) break;
    places[level] = id;
  }
  const status = params.status;
  return {
    search: typeof params.search === 'string' ? params.search.slice(0, 100) : '',
    status: status === 'active' || status === 'inactive' ? status : 'all',
    places,
    countryId: one('countryId') ?? '',
  };
}

/** The place chain of a row, as a picker selection that includes the row itself. */
export function chainOf(level: GeoLevel, row: GeoRow): PlaceSelection {
  const chain: PlaceSelection = {};
  if (row.state) chain.STATE = row.state.id;
  if (row.district) chain.DISTRICT = row.district.id;
  if (row.taluka) chain.TALUKA = row.taluka.id;
  if (row.gramPanchayat) chain.PANCHAYAT = row.gramPanchayat.id;
  const self = LEVELS[level].self;
  if (self) chain[self] = row.id;
  return chain;
}

/** Link to the child list filtered to this row (e.g. a state's districts). */
export function childHref(level: GeoLevel, row: GeoRow): string | null {
  const child = LEVELS[level].child;
  if (!child) return null;
  if (level === 'countries') return `/geography/${child}?countryId=${row.id}`;
  const params = new URLSearchParams();
  for (const [placeLevel, id] of Object.entries(chainOf(level, row))) {
    params.set(PICKER[placeLevel as PlaceLevel].key, id);
  }
  return `/geography/${child}?${params.toString()}`;
}

// ----- form -------------------------------------------------------------------------------

export interface GeoFormValues {
  nameEn: string;
  nameGu: string;
  code: string;
  descriptionEn: string;
  descriptionGu: string;
  pincode: string;
  slug: string;
  lgdCode: string;
  isGroupPanchayat: boolean;
  parent: PlaceSelection;
  /** States: the country ('' until chosen; never changed after creation). */
  countryId: string;
  /** Villages: the Gram Panchayat to link ('' for none, or when it is already linked). */
  gramPanchayatId: string;
}

export type GeoFormErrors = Partial<
  Record<'name' | 'code' | 'pincode' | 'slug' | 'lgdCode' | 'parent' | 'form', string>
>;

export function formValues(row: GeoRow | null, parent: PlaceSelection = {}, countryId = ''): GeoFormValues {
  return {
    nameEn: row?.name.en ?? '',
    nameGu: row?.name.gu ?? '',
    code: row?.code ?? '',
    descriptionEn: row?.description?.en ?? '',
    descriptionGu: row?.description?.gu ?? '',
    pincode: row?.pincode ?? '',
    slug: row?.slug ?? '',
    lgdCode: row?.lgdCode ? String(row.lgdCode) : '',
    isGroupPanchayat: row?.isGroupPanchayat ?? false,
    parent,
    countryId: row?.country?.id ?? countryId,
    // Adding from a Panchayat's village list: start with that Panchayat.
    gramPanchayatId: row ? '' : (parent.PANCHAYAT ?? ''),
  };
}

const CODE = /^[A-Z0-9][A-Z0-9-]{0,15}$/;
const ISO_CODE = /^[A-Z]{2}$/;
const STATE_CODE = /^[A-Z0-9]{1,8}$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export function validateGeoForm(level: GeoLevel, values: GeoFormValues, creating: boolean): GeoFormErrors {
  const info = LEVELS[level];
  const errors: GeoFormErrors = {};
  const en = values.nameEn.trim();
  const gu = values.nameGu.trim();
  if (!en && !gu) errors.name = 'Enter the name in English or Gujarati.';
  else if (en.length > 150 || gu.length > 150) errors.name = 'The name can be at most 150 characters.';
  const code = values.code.trim().toUpperCase();
  if (info.code === 'iso' && !ISO_CODE.test(code))
    errors.code = 'Enter the two-letter country code, e.g. IN.';
  if (info.code === 'required' && !STATE_CODE.test(code))
    errors.code = 'Enter a code of up to 8 letters or digits.';
  if (info.code === 'optional' && code && !CODE.test(code))
    errors.code = 'Use up to 16 letters, digits or dashes.';
  if (info.pincode && values.pincode.trim() && !/^[1-9][0-9]{5}$/.test(values.pincode.trim()))
    errors.pincode = 'Enter a six-digit PIN code.';
  if (info.slug && !SLUG.test(values.slug.trim()))
    errors.slug = 'Use lower-case words joined by dashes, e.g. daran.';
  if (info.lgdCode && creating && values.lgdCode.trim() && !/^[1-9][0-9]{0,7}$/.test(values.lgdCode.trim()))
    errors.lgdCode = 'Enter the LGD code as a number.';
  if (creating && info.parent && !values.parent[info.parent])
    errors.parent = `Choose the ${PLACE_NAMES[info.parent]} it belongs to.`;
  if (creating && info.country && !values.countryId) errors.parent = 'Choose the country it belongs to.';
  return errors;
}

const PLACE_NAMES: Record<PlaceLevel, string> = {
  STATE: 'state',
  DISTRICT: 'district',
  TALUKA: 'taluka',
  PANCHAYAT: 'Gram Panchayat',
  VILLAGE: 'village',
};

function localized(en: string, gu: string): Localized {
  const out: Localized = {};
  if (en.trim()) out.en = en.trim();
  if (gu.trim()) out.gu = gu.trim();
  return out;
}

/**
 * The body of POST (creating) or PATCH. Only the fields this level has; on edit, cleared optional
 * fields are sent as null and the parent is never sent (it cannot change). A village's Gram
 * Panchayat is sent only when one is chosen (the API links it once and refuses a change).
 */
export function geoBody(level: GeoLevel, values: GeoFormValues, creating: boolean): Record<string, unknown> {
  const info = LEVELS[level];
  const body: Record<string, unknown> = { name: localized(values.nameEn, values.nameGu) };
  const code = values.code.trim().toUpperCase();
  if (info.code === 'required' || info.code === 'iso') body.code = code;
  if (info.code === 'optional') {
    if (code) body.code = code;
    else if (!creating) body.code = null;
  }
  if (info.description) {
    const description = localized(values.descriptionEn, values.descriptionGu);
    if (Object.keys(description).length > 0) body.description = description;
    else if (!creating) body.description = null;
  }
  if (info.pincode) {
    const pin = values.pincode.trim();
    if (pin) body.pincode = pin;
    else if (!creating) body.pincode = null;
  }
  if (info.slug) body.slug = values.slug.trim();
  if (info.group) body.isGroupPanchayat = values.isGroupPanchayat;
  if (info.lgdCode && creating && values.lgdCode.trim()) body.lgdCode = Number(values.lgdCode.trim());
  if (creating && info.parent) body[PICKER[info.parent].key] = values.parent[info.parent];
  if (creating && info.country) body.countryId = values.countryId;
  if (info.panchayat && values.gramPanchayatId) body.gramPanchayatId = values.gramPanchayatId;
  return body;
}

/** An API error from saving, next to the field it concerns. */
export function describeGeoError(
  code: string | undefined,
  singular: string,
): { errors: GeoFormErrors; signIn?: boolean } {
  switch (code) {
    case 'CONFLICT':
      return {
        errors: {
          form: `A ${singular} with this name, code or URL name already exists there. Use another one.`,
        },
      };
    case 'OUT_OF_SCOPE':
      return { errors: { parent: 'This is outside the area you administer.' } };
    case 'INVALID_REFERENCE':
      return { errors: { parent: 'That place no longer exists. Choose it again.' } };
    case 'VALIDATION_FAILED':
    case 'BAD_REQUEST':
      return { errors: { form: 'Please check the form.' } };
    case 'FORBIDDEN':
      return { errors: { form: 'You are not allowed to change places.' } };
    case 'NOT_FOUND':
      return { errors: { form: `This ${singular} no longer exists. Reload the list.` } };
    case 'SESSION_INVALID':
    case 'UNAUTHENTICATED':
    case 'REFRESH_TOKEN_REUSED':
    case 'ACCOUNT_SUSPENDED':
      return { errors: { form: 'Your session has ended. Please sign in again.' }, signIn: true };
    case 'RATE_LIMITED':
      return { errors: { form: 'Too many requests. Please wait a moment and try again.' } };
    default:
      return { errors: { form: 'The change could not be saved. Please try again.' } };
  }
}
