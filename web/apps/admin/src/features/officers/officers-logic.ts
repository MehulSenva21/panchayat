import { type PlaceLevel, type PlaceSelection, deepestPlace } from '@gp/ui/places';

/**
 * Department officers: rows from the API, list queries, form values ↔ API bodies, and the API's
 * answers in words. The API checks everything again (scope, department area, uniqueness, access).
 */

export const JURISDICTION_LEVELS = ['NATIONAL', 'STATE', 'DISTRICT', 'TALUKA', 'PANCHAYAT'] as const;
export type JurisdictionLevel = (typeof JURISDICTION_LEVELS)[number];
export const OFFICER_STATUSES = ['ACTIVE', 'ON_LEAVE', 'INACTIVE', 'RETIRED'] as const;
export type OfficerStatus = (typeof OFFICER_STATUSES)[number];
export const EMPLOYMENT_TYPES = ['PERMANENT', 'CONTRACT', 'DEPUTATION', 'OUTSOURCED'] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const LEVEL_LABELS: Record<JurisdictionLevel, string> = {
  NATIONAL: 'National',
  STATE: 'State',
  DISTRICT: 'District',
  TALUKA: 'Taluka',
  PANCHAYAT: 'Gram Panchayat',
};
export const STATUS_LABELS: Record<OfficerStatus, string> = {
  ACTIVE: 'Active',
  ON_LEAVE: 'On leave',
  INACTIVE: 'Inactive',
  RETIRED: 'Retired',
};
export const EMPLOYMENT_LABELS: Record<EmploymentType, string> = {
  PERMANENT: 'Permanent',
  CONTRACT: 'Contract',
  DEPUTATION: 'Deputation',
  OUTSOURCED: 'Outsourced',
};

type Localized = { en?: string; gu?: string };

export interface OfficerRow {
  id: string;
  employeeId: string;
  name: Localized;
  displayName: string | null;
  department: { id: string; code: string; name: string | null; isActive: boolean };
  officerType: { id: string; code: string; name: string | null };
  designation: Localized;
  displayDesignation: string | null;
  jurisdiction: { level: JurisdictionLevel; id: string | null; name: string | null };
  place: {
    stateId?: string | null;
    districtId?: string | null;
    talukaId?: string | null;
    gramPanchayatId?: string | null;
  };
  officePhone: string | null;
  officeEmail: string | null;
  officeAddress: Localized | null;
  responsibilities: Localized | null;
  joiningDate: string | null;
  employmentType: EmploymentType;
  status: OfficerStatus;
  hasPhoto: boolean;
  account: {
    id: string;
    fullName: string | null;
    phone: string;
    status: string;
    officerRoleActive: boolean;
  } | null;
  createdBy: { id: string; fullName: string | null } | null;
  createdAt: string;
  updatedAt: string;
  canManage: boolean;
  canManageAccess: boolean;
}

export interface OfficerTypeRow {
  id: string;
  code: string;
  name: Localized;
  displayName: string | null;
  description: Localized | null;
  isActive: boolean;
  counts: { officers: number };
  canManage: boolean;
}

export interface DepartmentOption {
  id: string;
  code: string;
  level: string;
  displayName: string | null;
}

type Snapshot = {
  department: string | null;
  officerType: string | null;
  designation: string | null;
  jurisdiction: { level: string | null; name: string | null };
  status: string | null;
};
export interface HistoryEntry {
  id: string;
  action: 'APPOINTED' | 'TRANSFERRED' | 'REDESIGNATED' | 'STATUS_CHANGED';
  at: string;
  effectiveFrom: string;
  by: { id: string; fullName: string | null } | null;
  reason: string | null;
  before: Snapshot | null;
  after: Snapshot;
}

// ----- list -------------------------------------------------------------------------------

export interface OfficerFilters {
  search: string;
  status: OfficerStatus | 'all';
  departmentId: string;
  places: PlaceSelection;
}

const PLACE_KEYS: Record<PlaceLevel, string> = {
  STATE: 'stateId',
  DISTRICT: 'districtId',
  TALUKA: 'talukaId',
  PANCHAYAT: 'gramPanchayatId',
  VILLAGE: 'villageId',
};

export function listQuery(filters: OfficerFilters, page: number, pageSize = 20): string {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
    status: filters.status,
  });
  const search = filters.search.trim();
  if (search) params.set('search', search.slice(0, 100));
  if (filters.departmentId) params.set('departmentId', filters.departmentId);
  const deepest = deepestPlace(filters.places);
  if (deepest && deepest.level !== 'VILLAGE') params.set(PLACE_KEYS[deepest.level], deepest.id);
  return params.toString();
}

/** Departments that may work at a place: national ones and those of its state, district or taluka. */
export function departmentOptionsQuery(places: PlaceSelection): string {
  const params = new URLSearchParams();
  if (places.STATE) params.set('stateId', places.STATE);
  if (places.DISTRICT) params.set('districtId', places.DISTRICT);
  if (places.TALUKA) params.set('talukaId', places.TALUKA);
  return params.toString();
}

/** The picker level of a posting (null for national). */
export function postingLevel(level: JurisdictionLevel): PlaceLevel | null {
  return level === 'NATIONAL' ? null : level;
}

export function placeOf(row: OfficerRow): PlaceSelection {
  const out: PlaceSelection = {};
  if (row.place.stateId) out.STATE = row.place.stateId;
  if (row.place.districtId) out.DISTRICT = row.place.districtId;
  if (row.place.talukaId) out.TALUKA = row.place.talukaId;
  if (row.place.gramPanchayatId) out.PANCHAYAT = row.place.gramPanchayatId;
  return out;
}

function scopeIdOf(level: JurisdictionLevel, places: PlaceSelection): string | null {
  const picker = postingLevel(level);
  return picker ? (places[picker] ?? null) : null;
}

// ----- profile form -----------------------------------------------------------------------

export interface OfficerFormValues {
  employeeId: string;
  nameEn: string;
  nameGu: string;
  officerTypeId: string;
  designationEn: string;
  designationGu: string;
  jurisdictionLevel: JurisdictionLevel;
  places: PlaceSelection;
  departmentId: string;
  officePhone: string;
  officeEmail: string;
  officeAddressEn: string;
  officeAddressGu: string;
  responsibilitiesEn: string;
  responsibilitiesGu: string;
  joiningDate: string;
  employmentType: EmploymentType;
  status: OfficerStatus;
}

export type OfficerFormErrors = Partial<
  Record<
    | 'employeeId'
    | 'name'
    | 'officerTypeId'
    | 'designation'
    | 'place'
    | 'departmentId'
    | 'officePhone'
    | 'officeEmail'
    | 'joiningDate'
    | 'form',
    string
  >
>;

export function formValues(row: OfficerRow | null): OfficerFormValues {
  return {
    employeeId: row?.employeeId ?? '',
    nameEn: row?.name.en ?? '',
    nameGu: row?.name.gu ?? '',
    officerTypeId: row?.officerType.id ?? '',
    designationEn: row?.designation.en ?? '',
    designationGu: row?.designation.gu ?? '',
    jurisdictionLevel: row?.jurisdiction.level ?? 'TALUKA',
    places: row ? placeOf(row) : {},
    departmentId: row?.department.id ?? '',
    officePhone: row?.officePhone ?? '',
    officeEmail: row?.officeEmail ?? '',
    officeAddressEn: row?.officeAddress?.en ?? '',
    officeAddressGu: row?.officeAddress?.gu ?? '',
    responsibilitiesEn: row?.responsibilities?.en ?? '',
    responsibilitiesGu: row?.responsibilities?.gu ?? '',
    joiningDate: row?.joiningDate ?? '',
    employmentType: row?.employmentType ?? 'PERMANENT',
    status: row?.status ?? 'ACTIVE',
  };
}

const EMPLOYEE_ID = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,63}$/;
const PHONE = /^\+?[0-9][0-9 -]{5,18}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function validateOfficerForm(
  values: OfficerFormValues,
  editing: OfficerRow | null,
): OfficerFormErrors {
  const errors: OfficerFormErrors = {};
  if (!editing && !EMPLOYEE_ID.test(values.employeeId.trim()))
    errors.employeeId = 'Use letters, digits, "/", "_", "." or "-" (up to 64).';
  if (!values.nameEn.trim() && !values.nameGu.trim()) errors.name = 'Enter the name in English or Gujarati.';
  if (!values.designationEn.trim() && !values.designationGu.trim())
    errors.designation = 'Enter the designation in English or Gujarati.';
  if (!values.officerTypeId) errors.officerTypeId = 'Choose the officer type.';
  if (!editing) {
    const level = postingLevel(values.jurisdictionLevel);
    if (level && !values.places[level])
      errors.place = `Choose the ${LEVEL_LABELS[values.jurisdictionLevel].toLowerCase()}.`;
    if (!values.departmentId) errors.departmentId = 'Choose the department.';
  }
  if (values.officePhone.trim() && !PHONE.test(values.officePhone.trim()))
    errors.officePhone = 'Use digits, spaces and dashes, optionally starting with +.';
  if (values.officeEmail.trim() && !EMAIL.test(values.officeEmail.trim()))
    errors.officeEmail = 'Enter an email address.';
  if (values.joiningDate && !DATE.test(values.joiningDate)) errors.joiningDate = 'Enter a date.';
  return errors;
}

function localized(en: string, gu: string): Localized {
  const out: Localized = {};
  if (en.trim()) out.en = en.trim();
  if (gu.trim()) out.gu = gu.trim();
  return out;
}

/**
 * POST body (adding: with department and posting) or PATCH body (editing: cleared fields as null;
 * the department and posting change only by transfer).
 */
export function officerBody(values: OfficerFormValues, editing: OfficerRow | null): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: localized(values.nameEn, values.nameGu),
    officerTypeId: values.officerTypeId,
    designation: localized(values.designationEn, values.designationGu),
    employmentType: values.employmentType,
  };
  const optional = (key: string, value: unknown, empty: boolean) => {
    if (!empty) body[key] = value;
    else if (editing) body[key] = null;
  };
  optional('officePhone', values.officePhone.trim(), !values.officePhone.trim());
  optional('officeEmail', values.officeEmail.trim().toLowerCase(), !values.officeEmail.trim());
  const address = localized(values.officeAddressEn, values.officeAddressGu);
  optional('officeAddress', address, Object.keys(address).length === 0);
  const duties = localized(values.responsibilitiesEn, values.responsibilitiesGu);
  optional('responsibilities', duties, Object.keys(duties).length === 0);
  optional('joiningDate', values.joiningDate, !values.joiningDate);
  if (editing) {
    if (values.status !== editing.status) body.status = values.status;
  } else {
    body.employeeId = values.employeeId.trim();
    body.departmentId = values.departmentId;
    body.jurisdictionLevel = values.jurisdictionLevel;
    const scopeId = scopeIdOf(values.jurisdictionLevel, values.places);
    if (scopeId) body.scopeId = scopeId;
  }
  return body;
}

// ----- transfer form ----------------------------------------------------------------------

export interface TransferValues {
  jurisdictionLevel: JurisdictionLevel;
  places: PlaceSelection;
  departmentId: string;
  designationEn: string;
  designationGu: string;
  reason: string;
  effectiveFrom: string;
}

export type TransferErrors = Partial<
  Record<'place' | 'departmentId' | 'reason' | 'effectiveFrom' | 'form', string>
>;

export function transferValues(row: OfficerRow): TransferValues {
  return {
    jurisdictionLevel: row.jurisdiction.level,
    places: placeOf(row),
    departmentId: row.department.id,
    designationEn: '',
    designationGu: '',
    reason: '',
    effectiveFrom: '',
  };
}

export function validateTransfer(values: TransferValues, row: OfficerRow): TransferErrors {
  const errors: TransferErrors = {};
  const level = postingLevel(values.jurisdictionLevel);
  if (level && !values.places[level])
    errors.place = `Choose the ${LEVEL_LABELS[values.jurisdictionLevel].toLowerCase()}.`;
  if (!values.departmentId) errors.departmentId = 'Choose the department.';
  const scopeId = scopeIdOf(values.jurisdictionLevel, values.places);
  if (
    !errors.place &&
    values.departmentId === row.department.id &&
    values.jurisdictionLevel === row.jurisdiction.level &&
    scopeId === row.jurisdiction.id
  )
    errors.form = 'Choose another department or posting.';
  if (values.reason.trim().length < 3)
    errors.reason = 'Say why the officer is transferred (kept in the history).';
  if (values.effectiveFrom && !DATE.test(values.effectiveFrom)) errors.effectiveFrom = 'Enter a date.';
  return errors;
}

export function transferBody(values: TransferValues): Record<string, unknown> {
  const body: Record<string, unknown> = {
    departmentId: values.departmentId,
    jurisdictionLevel: values.jurisdictionLevel,
    reason: values.reason.trim(),
  };
  const scopeId = scopeIdOf(values.jurisdictionLevel, values.places);
  if (scopeId) body.scopeId = scopeId;
  const designation = localized(values.designationEn, values.designationGu);
  if (Object.keys(designation).length > 0) body.designation = designation;
  if (values.effectiveFrom) body.effectiveFrom = values.effectiveFrom;
  return body;
}

// ----- errors and history -----------------------------------------------------------------

/** An API error from saving, next to the field it concerns. */
export function describeOfficerError(
  code: string | undefined,
  message?: string,
): {
  errors: OfficerFormErrors & TransferErrors;
  signIn?: boolean;
} {
  switch (code) {
    case 'CONFLICT':
      return { errors: { form: message ?? 'This employee ID is already used.' } };
    case 'OUT_OF_SCOPE':
      return { errors: { place: 'This posting is outside the area you administer.' } };
    case 'INVALID_REFERENCE':
      return {
        errors: { form: message ?? 'Something chosen no longer exists or is inactive. Choose it again.' },
      };
    case 'VALIDATION_FAILED':
    case 'BAD_REQUEST':
      return { errors: { form: message ?? 'Please check the form.' } };
    case 'ROLE_NOT_ASSIGNABLE':
      return {
        errors: { form: 'You cannot give or change officer sign-in access. Ask a higher administrator.' },
      };
    case 'INVALID_PHONE':
      return { errors: { form: 'Enter a valid Indian mobile number.' } };
    case 'FORBIDDEN':
      return { errors: { form: message ?? 'You are not allowed to do this.' } };
    case 'NOT_FOUND':
      return { errors: { form: 'This officer no longer exists. Reload the list.' } };
    case 'SESSION_INVALID':
    case 'UNAUTHENTICATED':
    case 'REFRESH_TOKEN_REUSED':
    case 'ACCOUNT_SUSPENDED':
      return { errors: { form: 'Your session has ended. Please sign in again.' }, signIn: true };
    case 'RATE_LIMITED':
      return { errors: { form: 'Too many requests. Please wait a moment and try again.' } };
    case 'SERVICE_UNAVAILABLE':
      return { errors: { form: 'This is not available right now. Please try again later.' } };
    default:
      return { errors: { form: 'The change could not be saved. Please try again.' } };
  }
}

export function describeHistory(entry: HistoryEntry): string {
  const posting = (s: Snapshot | null) =>
    s
      ? `${s.department ?? '—'}, ${s.jurisdiction.level && s.jurisdiction.level in LEVEL_LABELS ? LEVEL_LABELS[s.jurisdiction.level as JurisdictionLevel] : '—'}${s.jurisdiction.name ? `: ${s.jurisdiction.name}` : ''}`
      : '—';
  switch (entry.action) {
    case 'APPOINTED':
      return `Added: ${posting(entry.after)} as ${entry.after.designation ?? '—'}`;
    case 'TRANSFERRED':
      return `Transferred from ${posting(entry.before)} to ${posting(entry.after)}`;
    case 'REDESIGNATED':
      return `Designation: ${entry.before?.designation ?? '—'} → ${entry.after.designation ?? '—'}${
        entry.before?.officerType !== entry.after.officerType
          ? ` (type ${entry.after.officerType ?? '—'})`
          : ''
      }`;
    case 'STATUS_CHANGED': {
      const label = (s: string | null | undefined) =>
        s && s in STATUS_LABELS ? STATUS_LABELS[s as OfficerStatus] : '—';
      return `Status: ${label(entry.before?.status)} → ${label(entry.after.status)}`;
    }
  }
}

// ----- officer types ----------------------------------------------------------------------

export interface TypeFormValues {
  code: string;
  nameEn: string;
  nameGu: string;
  descriptionEn: string;
  descriptionGu: string;
}

export function typeValues(row: OfficerTypeRow | null): TypeFormValues {
  return {
    code: row?.code ?? '',
    nameEn: row?.name.en ?? '',
    nameGu: row?.name.gu ?? '',
    descriptionEn: row?.description?.en ?? '',
    descriptionGu: row?.description?.gu ?? '',
  };
}

export function validateType(
  values: TypeFormValues,
  editing: boolean,
): Partial<Record<'code' | 'name', string>> {
  const errors: Partial<Record<'code' | 'name', string>> = {};
  if (!editing && !/^[A-Z0-9][A-Z0-9_-]{0,63}$/.test(values.code.trim().toUpperCase()))
    errors.code = 'Use up to 64 capital letters, digits, "_" or "-".';
  if (!values.nameEn.trim() && !values.nameGu.trim()) errors.name = 'Enter the name in English or Gujarati.';
  return errors;
}

export function typeBody(values: TypeFormValues, editing: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = { name: localized(values.nameEn, values.nameGu) };
  const description = localized(values.descriptionEn, values.descriptionGu);
  if (Object.keys(description).length > 0) body.description = description;
  else if (editing) body.description = null;
  if (!editing) body.code = values.code.trim().toUpperCase();
  return body;
}
