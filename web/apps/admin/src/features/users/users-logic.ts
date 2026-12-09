import { type AssignableRole, type Role, type ScopeLevel } from '@gp/types';
import { type PlaceSelection } from '@gp/ui/places';

/**
 * Users & Roles: what the form checks before calling the API, and how the API's answers are
 * shown. Everything here is for the person using the form; the API decides who may appoint or
 * revoke what, and where.
 */

/** Roles the form offers (a department officer also needs the department; see departmentOptionsQuery). */
export function offeredRoles(assignable: AssignableRole[]): AssignableRole[] {
  return assignable.filter((r) => r.scopeLevels.length > 0);
}

/** Whether the role is tied to one department (chosen in the form). */
export const needsDepartment = (role: Role | '') => role === 'DEPARTMENT_OFFICER';

/**
 * The query of /session/departments/options for the chosen place: departments that may work there
 * (national ones, and those of its state, district or taluka).
 */
export function departmentOptionsQuery(places: PlaceSelection): string {
  const params = new URLSearchParams();
  if (places.STATE) params.set('stateId', places.STATE);
  if (places.DISTRICT) params.set('districtId', places.DISTRICT);
  if (places.TALUKA) params.set('talukaId', places.TALUKA);
  return params.toString();
}

export interface AppointValues {
  phone: string;
  fullName: string;
  role: Role | '';
  scopeLevel: ScopeLevel | '';
  /** The chosen place at each level, from state down to the role's level. */
  places: PlaceSelection;
  /** For a department officer: the department. */
  departmentId: string;
}

export const emptyAppointment = (phone = ''): AppointValues => ({
  phone,
  fullName: '',
  role: '',
  scopeLevel: '',
  places: {},
  departmentId: '',
});

export type AppointErrors = Partial<
  Record<'phone' | 'fullName' | 'role' | 'scopeLevel' | 'place' | 'department' | 'form', string>
>;

const PHONE = /^\+?[\d\s()-]{6,20}$/;

export function validateAppointment(values: AppointValues): AppointErrors {
  const errors: AppointErrors = {};
  if (!PHONE.test(values.phone.trim())) errors.phone = 'Enter a valid mobile number.';
  if (values.fullName.trim().length > 150) errors.fullName = 'The name can be at most 150 characters.';
  if (!values.role) errors.role = 'Choose a role.';
  if (!values.scopeLevel) errors.scopeLevel = 'Choose where the role applies.';
  else if (values.scopeLevel !== 'NATIONAL' && !values.places[values.scopeLevel])
    errors.place = 'Choose the place where the role applies.';
  if (needsDepartment(values.role) && !values.departmentId) errors.department = 'Choose the department.';
  return errors;
}

/** The body of POST /session/officials. Call only after validateAppointment found nothing. */
export function appointmentBody(values: AppointValues) {
  const level = values.scopeLevel as ScopeLevel;
  const name = values.fullName.normalize('NFC').trim();
  return {
    phone: values.phone.trim(),
    ...(name ? { fullName: name } : {}),
    role: values.role as Role,
    scopeLevel: level,
    ...(level === 'NATIONAL' ? {} : { scopeId: values.places[level] }),
    ...(needsDepartment(values.role) ? { departmentId: values.departmentId } : {}),
  };
}

export interface ErrorView {
  errors: AppointErrors;
  /** The session ended: offer sign-in. */
  signIn?: boolean;
}

/** An API or session error from appointing, in words for the form. */
export function describeAppointError(code: string | undefined): ErrorView {
  switch (code) {
    case 'INVALID_PHONE':
      return { errors: { phone: 'Enter a valid Indian mobile number.' } };
    case 'FULL_NAME_REQUIRED':
      return { errors: { fullName: 'This number has no account yet: enter the official’s full name.' } };
    case 'VALIDATION_FAILED':
    case 'BAD_REQUEST':
      // e.g. a role that cannot be held at that level.
      return { errors: { form: 'Please check the form: this role cannot be given like this.' } };
    case 'ROLE_NOT_ASSIGNABLE':
      return { errors: { role: 'You cannot appoint this role. Ask a higher administrator.' } };
    case 'OUT_OF_SCOPE':
      return { errors: { place: 'This place is outside the area you administer.' } };
    case 'FORBIDDEN':
      return { errors: { form: 'You are not allowed to appoint this person.' } };
    case 'CONFLICT':
      return {
        errors: {
          form: 'This person already holds that role there, or their account is not active.',
        },
      };
    case 'NOT_FOUND':
      return { errors: { place: 'That place was not found. Choose it again.' } };
    case 'INVALID_REFERENCE':
      return { errors: { department: 'This department is no longer active. Choose another one.' } };
    case 'SESSION_INVALID':
    case 'UNAUTHENTICATED':
    case 'REFRESH_TOKEN_REUSED':
    case 'ACCOUNT_SUSPENDED':
      return { errors: { form: 'Your session has ended. Please sign in again.' }, signIn: true };
    case 'RATE_LIMITED':
      return { errors: { form: 'Too many requests. Please wait a minute and try again.' } };
    default:
      return { errors: { form: 'The appointment could not be saved. Please try again.' } };
  }
}

/** An error from finding a person, in words. */
export function describeFindError(code: string | undefined): {
  message: string;
  signIn?: boolean;
  notFound?: boolean;
} {
  switch (code) {
    case 'NOT_FOUND':
      return {
        message: 'No one with this number was found in the area you administer.',
        notFound: true,
      };
    case 'INVALID_PHONE':
    case 'VALIDATION_FAILED':
      return { message: 'Enter a valid mobile number.' };
    case 'FORBIDDEN':
      return { message: 'You are not allowed to look people up.' };
    case 'RATE_LIMITED':
      return { message: 'Too many searches. Please wait a minute and try again.' };
    case 'SESSION_INVALID':
    case 'UNAUTHENTICATED':
    case 'REFRESH_TOKEN_REUSED':
    case 'ACCOUNT_SUSPENDED':
      return { message: 'Your session has ended. Please sign in again.', signIn: true };
    default:
      return { message: 'The search failed. Please try again.' };
  }
}

/** An error from revoking a role, in words. */
export function describeRevokeError(code: string | undefined): string {
  switch (code) {
    case 'VALIDATION_FAILED':
    case 'BAD_REQUEST':
      return 'Give a reason of at least 3 characters.';
    case 'ROLE_NOT_ASSIGNABLE':
    case 'OUT_OF_SCOPE':
    case 'FORBIDDEN':
      return 'You are not allowed to revoke this role.';
    case 'NOT_FOUND':
    case 'CONFLICT':
      return 'This role has already been revoked.';
    case 'SESSION_INVALID':
    case 'UNAUTHENTICATED':
    case 'REFRESH_TOKEN_REUSED':
    case 'ACCOUNT_SUSPENDED':
      return 'Your session has ended. Please sign in again.';
    default:
      return 'The role could not be revoked. Please try again.';
  }
}
