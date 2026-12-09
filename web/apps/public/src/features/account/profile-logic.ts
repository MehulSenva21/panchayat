import { type Gender, type PanchayatPlaces, type Profile } from '@gp/types';
import { type UpdateProfileInput, updateProfileSchema } from '@gp/validation';
import { type SessionError } from '@gp/api-client';

export interface ProfileFormValues {
  fullName: string;
  email: string;
  gender: '' | Gender;
  gramPanchayatId: string;
  villageId: string;
  wardId: string;
  localityId: string;
  addressLine: string;
  pinCode: string;
}

export type ProfileField = 'fullName' | 'email' | 'gender' | 'home' | 'addressLine' | 'pinCode' | 'form';
export type ProfileErrors = Partial<Record<ProfileField, string>>;

export function initialProfileValues(profile: Profile): ProfileFormValues {
  return {
    fullName: profile.fullName ?? '',
    email: profile.email ?? '',
    gender: profile.gender ?? '',
    gramPanchayatId: profile.home.gramPanchayat?.id ?? '',
    villageId: profile.home.village?.id ?? '',
    wardId: profile.home.ward?.id ?? '',
    localityId: profile.home.locality?.id ?? '',
    addressLine: profile.addressLine ?? '',
    pinCode: profile.pinCode ?? '',
  };
}

/** True when the form differs from the saved profile (used to warn before leaving the page). */
export function isProfileDirty(values: ProfileFormValues, profile: Profile): boolean {
  const saved = initialProfileValues(profile);
  return (Object.keys(saved) as (keyof ProfileFormValues)[]).some((key) =>
    key === 'fullName' || key === 'email' || key === 'addressLine' || key === 'pinCode'
      ? values[key].trim() !== saved[key].trim()
      : values[key] !== saved[key],
  );
}

/**
 * The PATCH /citizen/me body for the form: the name always (the API trims and normalises it),
 * optional fields only when set or when clearing a stored value, and the home place only when it
 * changed. The home is chosen by village (Country → State → District → Taluka → Village): the API
 * makes the village's Gram Panchayat the home Panchayat, replacing ward and locality too.
 */
export function buildProfilePatch(values: ProfileFormValues, profile: Profile): UpdateProfileInput {
  const patch: UpdateProfileInput = { fullName: values.fullName };
  const email = values.email.trim();
  if (email) patch.email = email;
  else if (profile.email) patch.email = null;
  if (values.gender) patch.gender = values.gender;
  else if (profile.gender) patch.gender = null;
  const addressLine = values.addressLine.trim();
  if (addressLine) patch.addressLine = addressLine;
  else if (profile.addressLine) patch.addressLine = null;
  const pinCode = values.pinCode.trim();
  if (pinCode) patch.pinCode = pinCode;
  else if (profile.pinCode) patch.pinCode = null;

  const before = initialProfileValues(profile);
  const homeChanged =
    values.gramPanchayatId !== before.gramPanchayatId ||
    values.villageId !== before.villageId ||
    values.wardId !== before.wardId ||
    values.localityId !== before.localityId;
  if (homeChanged && (values.villageId || values.gramPanchayatId)) {
    patch.home = {
      ...(values.villageId ? { villageId: values.villageId } : { gramPanchayatId: values.gramPanchayatId }),
      ...(values.wardId ? { wardId: values.wardId } : {}),
      ...(values.localityId ? { localityId: values.localityId } : {}),
    };
  }
  return patch;
}

/** Checks the form as the API will; the name is required to complete the profile. */
export function validateProfileForm(values: ProfileFormValues, profile: Profile): ProfileErrors {
  const errors: ProfileErrors = {};
  if (!values.fullName.trim()) errors.fullName = 'Enter your full name.';
  const parsed = updateProfileSchema.safeParse(buildProfilePatch(values, profile));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0] ?? 'form');
      if (field === 'fullName') errors.fullName ??= 'Enter your full name (up to 150 characters).';
      else if (field === 'email') errors.email ??= 'Enter a valid email address, or leave it empty.';
      else if (field === 'gender') errors.gender ??= 'Choose an option from the list.';
      else if (field === 'home') errors.home ??= 'Choose your village again.';
      else if (field === 'addressLine') errors.addressLine ??= 'Enter your address in up to 300 characters.';
      else if (field === 'pinCode') errors.pinCode ??= 'Enter a six-digit PIN code, or leave it empty.';
      else errors.form ??= 'Please check the form.';
    }
  }
  return errors;
}

/** Wards of the chosen village (all wards when no village is chosen). */
export function wardsFor(places: PanchayatPlaces, villageId: string): PanchayatPlaces['wards'] {
  return villageId
    ? places.wards.filter((w) => w.villageId === null || w.villageId === villageId)
    : places.wards;
}

/** Localities matching the chosen village and ward. */
export function localitiesFor(
  places: PanchayatPlaces,
  villageId: string,
  wardId: string,
): PanchayatPlaces['localities'] {
  return places.localities.filter(
    (l) => (!villageId || l.villageId === villageId) && (!wardId || l.wardId === null || l.wardId === wardId),
  );
}

export interface ProfileSaveProblem {
  errors: ProfileErrors;
  /** The session has ended: send the person to sign in again. */
  signIn?: boolean;
}

function fieldOf(path: string): ProfileField {
  const head = path.split('.')[0];
  if (
    head === 'fullName' ||
    head === 'email' ||
    head === 'gender' ||
    head === 'addressLine' ||
    head === 'pinCode'
  ) {
    return head;
  }
  if (head === 'home') return 'home';
  return 'form';
}

/** Maps a failed save to form messages. Validation details come as `[{ field, errors | message }]`. */
export function describeProfileError(error: SessionError): ProfileSaveProblem {
  switch (error.code) {
    case 'VALIDATION_FAILED': {
      const errors: ProfileErrors = {};
      const details = Array.isArray(error.details) ? (error.details as { field?: unknown }[]) : [];
      for (const detail of details) {
        const field = fieldOf(typeof detail.field === 'string' ? detail.field : '');
        errors[field] ??= field === 'home' ? 'Choose your village again.' : 'Please check this field.';
      }
      if (Object.keys(errors).length === 0) errors.form = 'Please check the form.';
      return { errors };
    }
    case 'EMAIL_IN_USE':
      return { errors: { email: 'This email address is already used by another account.' } };
    case 'INVALID_REFERENCE':
    case 'BAD_REQUEST':
      return { errors: { home: 'That village is not available. Please choose your village again.' } };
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

/** The saved home as an address line, most specific first (village … country). */
export function homeAddress(home: Profile['home']): string {
  return [
    home.locality?.name,
    home.village?.name ?? home.gramPanchayat?.name,
    home.taluka?.name,
    home.district?.name,
    home.state?.name,
    home.country?.name,
  ]
    .filter(Boolean)
    .join(', ');
}

/** The place pickers of the address, top to bottom ("places": wards and localities of the village's Panchayat). */
export type PlaceLevel = 'states' | 'districts' | 'talukas' | 'villages' | 'places';

/** The pickers below `level`, whose lists are cleared (and pending loads dropped) when it changes. */
export function levelsBelow(level: 'country' | PlaceLevel): PlaceLevel[] {
  const order: PlaceLevel[] = ['states', 'districts', 'talukas', 'villages', 'places'];
  return level === 'country' ? order : order.slice(order.indexOf(level) + 1);
}

const PLACE_WORDS: Record<Exclude<PlaceLevel, 'places'>, { one: string; parent: string }> = {
  states: { one: 'state', parent: 'country' },
  districts: { one: 'district', parent: 'state' },
  talukas: { one: 'taluka', parent: 'district' },
  villages: { one: 'village', parent: 'taluka' },
};

/**
 * The line under a place picker: loading, "choose the level above first", or why the list is empty.
 * Places are offered only once they are open on the platform (an inactive state or Gram Panchayat is
 * hidden, with everything that depends on it), so an empty list says so instead of looking broken.
 * Undefined when there is a choice to make (the village picker then explains the home Panchayat).
 */
export function placeListHint(
  level: Exclude<PlaceLevel, 'places'>,
  list: { parentChosen: boolean; loading: boolean; count: number },
): string | undefined {
  const { one, parent } = PLACE_WORDS[level];
  if (list.loading) return `Loading ${one}s…`;
  if (!list.parentChosen) return `Choose a ${parent} first.`;
  if (list.count === 0) return `No ${one} of this ${parent} is open on the platform yet.`;
  return level === 'villages' ? 'Your Gram Panchayat is the one your village belongs to.' : undefined;
}

/**
 * Remembers the newest load of each list, so an older, slower answer (for a parent chosen before)
 * never replaces the list for the parent chosen since. `drop` forgets pending loads of a list.
 */
export function latestLoads<K extends string>() {
  let counter = 0;
  const newest = new Map<K, number>();
  return {
    start(key: K): number {
      counter += 1;
      newest.set(key, counter);
      return counter;
    },
    isNewest(key: K, ticket: number): boolean {
      return newest.get(key) === ticket;
    },
    drop(key: K): void {
      counter += 1;
      newest.set(key, counter);
    },
  };
}
