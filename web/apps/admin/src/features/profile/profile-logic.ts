import { type SessionError } from '@gp/api-client';
import { type Gender, type Profile, type Role, type ScopeRef } from '@gp/types';
import { type UpdateProfileInput, updateProfileSchema } from '@gp/validation';

/** The details an official edits on /profile. Roles, permissions and scope are not among them. */
export interface OfficialProfileValues {
  fullName: string;
  email: string;
  gender: '' | Gender;
}

export type OfficialProfileField = 'fullName' | 'email' | 'gender' | 'form';
export type OfficialProfileErrors = Partial<Record<OfficialProfileField, string>>;

export function officialValues(profile: Profile): OfficialProfileValues {
  return { fullName: profile.fullName ?? '', email: profile.email ?? '', gender: profile.gender ?? '' };
}

export function isOfficialDirty(values: OfficialProfileValues, profile: Profile): boolean {
  const saved = officialValues(profile);
  return (
    values.fullName.trim() !== saved.fullName.trim() ||
    values.email.trim() !== saved.email.trim() ||
    values.gender !== saved.gender
  );
}

/** PATCH /citizen/me body: only name, email and gender (cleared with null). */
export function officialPatch(values: OfficialProfileValues, profile: Profile): UpdateProfileInput {
  const patch: UpdateProfileInput = { fullName: values.fullName };
  const email = values.email.trim();
  if (email) patch.email = email;
  else if (profile.email) patch.email = null;
  if (values.gender) patch.gender = values.gender;
  else if (profile.gender) patch.gender = null;
  return patch;
}

export function validateOfficial(values: OfficialProfileValues, profile: Profile): OfficialProfileErrors {
  const errors: OfficialProfileErrors = {};
  if (!values.fullName.trim()) errors.fullName = 'Enter your full name.';
  const parsed = updateProfileSchema.safeParse(officialPatch(values, profile));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0] ?? 'form');
      if (field === 'fullName') errors.fullName ??= 'Enter your full name (up to 150 characters).';
      else if (field === 'email') errors.email ??= 'Enter a valid email address, or leave it empty.';
      else if (field === 'gender') errors.gender ??= 'Choose an option from the list.';
      else errors.form ??= 'Please check the form.';
    }
  }
  return errors;
}

export function describeOfficialError(error: SessionError): {
  errors: OfficialProfileErrors;
  signIn?: boolean;
} {
  switch (error.code) {
    case 'EMAIL_IN_USE':
      return { errors: { email: 'This email address is already used by another account.' } };
    case 'VALIDATION_FAILED':
      return { errors: { form: 'Please check the form.' } };
    case 'SESSION_INVALID':
    case 'UNAUTHENTICATED':
    case 'REFRESH_TOKEN_REUSED':
    case 'ACCOUNT_SUSPENDED':
      return { errors: { form: 'Your session has ended. Please sign in again.' }, signIn: true };
    case 'RATE_LIMITED':
      return { errors: { form: 'Too many attempts. Please wait a moment and try again.' } };
    default:
      return { errors: { form: 'Your profile could not be saved. Please try again.' } };
  }
}

export const ROLE_LABELS: Record<Role, string> = {
  SUPER_ADMIN: 'Super administrator',
  STATE_ADMIN: 'State administrator',
  DISTRICT_ADMIN: 'District administrator',
  TALUKA_ADMIN: 'Taluka administrator',
  SARPANCH: 'Sarpanch',
  UP_SARPANCH: 'Up-Sarpanch',
  TALATI: 'Talati-cum-Mantri',
  WARD_MEMBER: 'Ward member',
  OPERATOR: 'Operator',
  PANCHAYAT_ADMIN: 'Panchayat administrator',
  FINANCE_MANAGER: 'Finance manager',
  CONTENT_MANAGER: 'Content manager',
  DEPARTMENT_OFFICER: 'Department officer',
  AUDITOR: 'Auditor',
  VILLAGER: 'Citizen',
};

const LEVEL_LABELS: Record<ScopeRef['level'], string> = {
  NATIONAL: 'All of India',
  STATE: 'State',
  DISTRICT: 'District',
  TALUKA: 'Taluka',
  PANCHAYAT: 'Gram Panchayat',
  SELF: 'Own records',
};

/** "Gram Panchayat: Rampur", "All of India" or "Gram Panchayat" when the name is unknown. */
export function scopeLabel(level: ScopeRef['level'], name: string | null): string {
  if (level === 'NATIONAL' || level === 'SELF') return LEVEL_LABELS[level];
  return name ? `${LEVEL_LABELS[level]}: ${name}` : LEVEL_LABELS[level];
}

/**
 * Permissions above the person's own records, with their description and where they apply.
 * Scope ids that match one of the person's roles get that role's place name.
 */
export function describePermissions(
  permissions: Record<string, ScopeRef[]>,
  catalogue: { key: string; description: string }[],
  roles: Profile['roles'],
): { key: string; description: string; scopes: string[] }[] {
  const names = new Map(roles.map((r) => [r.scopeKey, r.scopeName]));
  const describe = new Map(catalogue.map((p) => [p.key, p.description]));
  return Object.entries(permissions)
    .map(([key, scopes]) => ({
      key,
      description: describe.get(key) ?? key,
      scopes: [
        ...new Set(
          scopes
            .filter((s) => s.level !== 'SELF')
            .map((s) =>
              scopeLabel(s.level, names.get(`${s.level}:${s.level === 'NATIONAL' ? 'ALL' : s.id}`) ?? null),
            ),
        ),
      ],
    }))
    .filter((p) => p.scopes.length > 0)
    .sort((a, b) => a.key.localeCompare(b.key));
}
