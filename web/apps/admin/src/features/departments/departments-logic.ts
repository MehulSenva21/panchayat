import { type PlaceLevel, type PlaceSelection } from '@gp/ui/places';

/**
 * Department Management: rows from the API, list queries, form values ↔ API bodies, and the API's
 * answers in words. The API checks everything again (scope, uniqueness, formats, reasons).
 */

export const DEPARTMENT_LEVELS = ['NATIONAL', 'STATE', 'DISTRICT', 'TALUKA'] as const;
export type DepartmentLevel = (typeof DEPARTMENT_LEVELS)[number];

export const LEVEL_LABELS: Record<DepartmentLevel, string> = {
  NATIONAL: 'National',
  STATE: 'State',
  DISTRICT: 'District',
  TALUKA: 'Taluka',
};

type Localized = { en?: string; gu?: string };

/** A row of the list and the details (/admin/departments). */
export interface DepartmentRow {
  id: string;
  code: string;
  level: DepartmentLevel;
  area: { id: string; name: string | null } | null;
  place: { stateId?: string | null; districtId?: string | null; talukaId?: string | null };
  name: Localized;
  displayName: string | null;
  description: Localized | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  hasLogo: boolean;
  isActive: boolean;
  reviewStatus: 'CONFIRMED' | 'PENDING_REVIEW' | 'MERGED';
  legacyName: string | null;
  mergedInto: { id: string; code: string; name: string | null } | null;
  counts: { officers: number };
  createdBy: { id: string; fullName: string | null } | null;
  createdAt: string;
  updatedAt: string;
  canManage: boolean;
}

export interface HistoryEntry {
  kind: 'created' | 'updated' | 'logo' | 'reclassification';
  action: string;
  at: string;
  by: { id: string; fullName: string | null } | null;
  reason: string | null;
  before: { level: string | null; scopeId: string | null } | null;
  after: { level: string | null; scopeId: string | null } | null;
  fields: string[];
}

export interface DepartmentFilters {
  search: string;
  status: 'all' | 'active' | 'inactive';
  level: DepartmentLevel | 'all';
}

export function listQuery(filters: DepartmentFilters, page: number, pageSize = 20): string {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
    status: filters.status,
  });
  const search = filters.search.trim();
  if (search) params.set('search', search.slice(0, 100));
  if (filters.level !== 'all') params.set('level', filters.level);
  return params.toString();
}

/** The picker level that names a department's area (null for national departments). */
export function areaLevel(level: DepartmentLevel): PlaceLevel | null {
  return level === 'NATIONAL' ? null : level;
}

/** The area of a row as a picker selection. */
export function placeOf(row: DepartmentRow): PlaceSelection {
  const selection: PlaceSelection = {};
  if (row.place.stateId) selection.STATE = row.place.stateId;
  if (row.place.districtId) selection.DISTRICT = row.place.districtId;
  if (row.place.talukaId) selection.TALUKA = row.place.talukaId;
  return selection;
}

// ----- form -------------------------------------------------------------------------------

export interface DepartmentFormValues {
  code: string;
  nameEn: string;
  nameGu: string;
  level: DepartmentLevel;
  area: PlaceSelection;
  descriptionEn: string;
  descriptionGu: string;
  phone: string;
  email: string;
  website: string;
  reason: string;
}

export type DepartmentFormErrors = Partial<
  Record<'code' | 'name' | 'area' | 'phone' | 'email' | 'website' | 'reason' | 'form', string>
>;

export function formValues(row: DepartmentRow | null): DepartmentFormValues {
  return {
    code: row?.code ?? '',
    nameEn: row?.name.en ?? '',
    nameGu: row?.name.gu ?? '',
    level: row?.level ?? 'STATE',
    area: row ? placeOf(row) : {},
    descriptionEn: row?.description?.en ?? '',
    descriptionGu: row?.description?.gu ?? '',
    phone: row?.phone ?? '',
    email: row?.email ?? '',
    website: row?.website ?? '',
    reason: '',
  };
}

const CODE = /^[A-Z0-9][A-Z0-9_-]{0,63}$/;
const PHONE = /^\+?[0-9][0-9 -]{5,18}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function scopeIdOf(values: Pick<DepartmentFormValues, 'level' | 'area'>): string | null {
  const level = areaLevel(values.level);
  return level ? (values.area[level] ?? null) : null;
}

/** Whether an edit moves the department to another level or area (which needs a reason). */
export function isMove(row: DepartmentRow, values: DepartmentFormValues): boolean {
  return (
    values.level !== row.level || scopeIdOf(values) !== scopeIdOf({ level: row.level, area: placeOf(row) })
  );
}

export function validateDepartmentForm(
  values: DepartmentFormValues,
  editing: DepartmentRow | null,
): DepartmentFormErrors {
  const errors: DepartmentFormErrors = {};
  const code = values.code.trim().toUpperCase();
  if (!editing && !CODE.test(code)) errors.code = 'Use up to 64 capital letters, digits, "_" or "-".';
  const en = values.nameEn.trim();
  const gu = values.nameGu.trim();
  if (!en && !gu) errors.name = 'Enter the name in English or Gujarati.';
  else if (en.length > 200 || gu.length > 200) errors.name = 'The name can be at most 200 characters.';
  const level = areaLevel(values.level);
  if (level && !values.area[level]) errors.area = `Choose the ${LEVEL_LABELS[values.level].toLowerCase()}.`;
  if (values.phone.trim() && !PHONE.test(values.phone.trim()))
    errors.phone = 'Use digits, spaces and dashes, optionally starting with +.';
  if (values.email.trim() && !EMAIL.test(values.email.trim())) errors.email = 'Enter an email address.';
  if (values.website.trim() && !/^https:\/\/[^\s]+\.[^\s]+$/.test(values.website.trim()))
    errors.website = 'Enter a web address starting with https://';
  if (editing && isMove(editing, values) && values.reason.trim().length < 3)
    errors.reason = 'Say why the level or area changes (kept in the history).';
  return errors;
}

function localized(en: string, gu: string): Localized {
  const out: Localized = {};
  if (en.trim()) out.en = en.trim();
  if (gu.trim()) out.gu = gu.trim();
  return out;
}

/** POST body (adding) or PATCH body (editing: cleared fields as null; level and area only when moved). */
export function departmentBody(
  values: DepartmentFormValues,
  editing: DepartmentRow | null,
): Record<string, unknown> {
  const body: Record<string, unknown> = { name: localized(values.nameEn, values.nameGu) };
  const optional = (key: string, value: string) => {
    const v = value.trim();
    if (v) body[key] = v;
    else if (editing) body[key] = null;
  };
  optional('phone', values.phone);
  optional('email', values.email);
  optional('website', values.website);
  const description = localized(values.descriptionEn, values.descriptionGu);
  if (Object.keys(description).length > 0) body.description = description;
  else if (editing) body.description = null;
  const scopeId = scopeIdOf(values);
  if (!editing) {
    body.code = values.code.trim().toUpperCase();
    body.level = values.level;
    if (scopeId) body.scopeId = scopeId;
  } else if (isMove(editing, values)) {
    body.level = values.level;
    if (scopeId) body.scopeId = scopeId;
    body.reason = values.reason.trim();
  }
  return body;
}

/** An API error from saving, next to the field it concerns. */
export function describeDepartmentError(code: string | undefined): {
  errors: DepartmentFormErrors;
  signIn?: boolean;
} {
  switch (code) {
    case 'CONFLICT':
      return {
        errors: {
          form: 'A department with this code, or with this name in the same area, already exists (or it was merged).',
        },
      };
    case 'OUT_OF_SCOPE':
      return { errors: { area: 'This is outside the area you administer.' } };
    case 'INVALID_REFERENCE':
      return { errors: { area: 'That place no longer exists. Choose it again.' } };
    case 'VALIDATION_FAILED':
    case 'BAD_REQUEST':
      return { errors: { form: 'Please check the form.' } };
    case 'FORBIDDEN':
      return { errors: { form: 'You are not allowed to change departments.' } };
    case 'NOT_FOUND':
      return { errors: { form: 'This department no longer exists. Reload the list.' } };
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

const FIELD_NAMES: Record<string, string> = {
  name: 'name',
  description: 'description',
  phone: 'phone',
  email: 'email',
  website: 'website',
  isActive: 'status',
  logo: 'logo',
};

/** One history entry in words. */
export function describeHistory(entry: HistoryEntry): string {
  switch (entry.kind) {
    case 'created':
      return 'Added';
    case 'logo':
      return entry.action.endsWith('remove')
        ? 'Logo removed'
        : entry.action.endsWith('add')
          ? 'Logo added'
          : 'Logo replaced';
    case 'reclassification': {
      const level = (l: string | null | undefined) =>
        l && l in LEVEL_LABELS ? LEVEL_LABELS[l as DepartmentLevel].toLowerCase() : '—';
      return `Moved from ${level(entry.before?.level)} to ${level(entry.after?.level)} level`;
    }
    default:
      return entry.fields.length > 0
        ? `Changed ${entry.fields.map((f) => FIELD_NAMES[f] ?? f).join(', ')}`
        : 'Changed';
  }
}
