import { CONSENT_PURPOSES, ErrorCode, type RequiredConsent, ClientErrorCode } from '@gp/types';
import { type SessionError } from '@gp/api-client';

/**
 * Steps of the citizen sign-in and sign-up (one flow at the API: verifying the code signs a person in,
 * or registers them once they accept the terms). `existing` only appears on the sign-up page, after the
 * code proved the number: that number already had an account, which is now signed in.
 */
export type SignInStep = 'phone' | 'code' | 'consent' | 'existing';

/** Which page the flow runs on: the same steps and endpoints, different wording. */
export type AuthMode = 'sign-in' | 'sign-up';

/** Link to the other page (sign-in ⇄ sign-up), keeping where the person was going. */
export function authPageHref(page: AuthMode, returnTo: string): string {
  return `/${page}?returnTo=${encodeURIComponent(returnTo)}`;
}

export interface FlowMessage {
  /** Where to show it: next to a field, or above the form. */
  field: 'phone' | 'code' | 'consent' | 'form';
  message: string;
  /** The code cannot be used any more: go back and request a new one. */
  restart?: boolean;
  /** Seconds before trying again is useful. */
  retryAfterSeconds?: number;
}

/** Human wording for a wait, e.g. "45 seconds", "2 minutes". */
export function formatWait(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`;
  const m = Math.ceil(s / 60);
  return `${m} minute${m === 1 ? '' : 's'}`;
}

/** "******3210": enough to recognise the number, nothing more. */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 4 ? `******${digits.slice(-4)}` : '******';
}

/**
 * What to tell the person about a failed session call, for the step they are on. Messages never
 * reveal whether a number is registered (the API does not either).
 */
export function describeError(error: SessionError, step: SignInStep): FlowMessage {
  const retry = error.retryAfterSeconds;
  switch (error.code) {
    case ErrorCode.VALIDATION_FAILED:
    case ErrorCode.INVALID_PHONE:
    case ErrorCode.BAD_REQUEST:
      return step === 'phone' || error.code === ErrorCode.INVALID_PHONE
        ? { field: 'phone', message: 'Enter a valid 10-digit Indian mobile number.' }
        : { field: 'code', message: 'Enter the 6-digit code from the SMS.' };
    case ErrorCode.OTP_INVALID: {
      const left = (error.details as { remainingAttempts?: unknown } | undefined)?.remainingAttempts;
      if (typeof left === 'number' && left <= 0) {
        return { field: 'code', message: 'Too many wrong codes. Request a new code.', restart: true };
      }
      const tail = typeof left === 'number' ? ` ${left} attempt${left === 1 ? '' : 's'} left.` : '';
      return { field: 'code', message: `That code is not correct.${tail}` };
    }
    case ErrorCode.OTP_EXPIRED:
      return {
        field: 'code',
        message: 'This code has expired or was already used. Request a new code.',
        restart: true,
      };
    case ErrorCode.OTP_TOO_MANY_ATTEMPTS:
      return { field: 'code', message: 'Too many wrong codes. Request a new code.', restart: true };
    case ErrorCode.OTP_DELIVERY_FAILED:
      return { field: 'form', message: 'We could not send the SMS. Please try again.' };
    case ErrorCode.RATE_LIMITED:
      return {
        field: 'form',
        message: retry
          ? `Too many attempts. Please try again in ${formatWait(retry)}.`
          : 'Too many attempts. Please try again later.',
        retryAfterSeconds: retry,
      };
    case ErrorCode.ACCOUNT_SUSPENDED:
      return {
        field: 'form',
        message: 'This account is suspended. Please contact your Gram Panchayat office.',
      };
    case ErrorCode.CONSENT_VERSION_OUTDATED:
      return {
        field: 'consent',
        message: 'These documents have just been updated. Please review and accept the current versions.',
      };
    case ErrorCode.FORBIDDEN:
      return {
        field: 'form',
        message: 'Your request could not be verified. Please reload the page and try again.',
      };
    case ClientErrorCode.NETWORK_ERROR:
    case ClientErrorCode.TIMEOUT:
    case ErrorCode.SERVICE_UNAVAILABLE:
      return { field: 'form', message: 'The service cannot be reached right now. Please try again shortly.' };
    default:
      return { field: 'form', message: 'Something went wrong. Please try again.' };
  }
}

function isRequiredConsentList(value: unknown): value is RequiredConsent[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (item) =>
        typeof item === 'object' &&
        item !== null &&
        (CONSENT_PURPOSES as readonly string[]).includes((item as RequiredConsent).purpose) &&
        typeof (item as RequiredConsent).version === 'string' &&
        (item as RequiredConsent).version.length > 0,
    )
  );
}

/**
 * The documents to show on the consent step, from CONSENT_REQUIRED (`details.required`) or
 * CONSENT_VERSION_OUTDATED (`details.current`); null for any other answer. Versions always come
 * from the API, never from the page.
 */
export function consentsFromError(error: SessionError): RequiredConsent[] | null {
  const details = error.details as { required?: unknown; current?: unknown } | undefined;
  if (error.code === ErrorCode.CONSENT_REQUIRED && isRequiredConsentList(details?.required))
    return details.required;
  if (error.code === ErrorCode.CONSENT_VERSION_OUTDATED && isRequiredConsentList(details?.current)) {
    return details.current;
  }
  return null;
}

export const DOCUMENTS: Record<string, { title: string; href: string }> = {
  TERMS_OF_SERVICE: { title: 'Terms of Service', href: '/legal/terms-of-service' },
  PRIVACY_POLICY: { title: 'Privacy Policy', href: '/legal/privacy-policy' },
  PUSH_NOTIFICATIONS: { title: 'Notifications', href: '/legal/privacy-policy' },
};

export interface VerifiedSignIn {
  isNewUser: boolean;
  user: { fullName: string | null };
  /** Already reduced to a same-site path by the server. */
  returnTo: string;
}

/**
 * What to do after a successful verification. On the sign-up page a number that already had an
 * account is not registered again (the API keeps one account per number); the person is told they
 * were signed in to their existing account instead. This is only known after the code proved the
 * number, so the pages never reveal whether a number is registered.
 */
export function afterVerification(
  mode: AuthMode,
  result: VerifiedSignIn,
): { step: 'existing'; next: string } | { step: 'done'; next: string } {
  const next = destinationAfterSignIn(result);
  return mode === 'sign-up' && !result.isNewUser ? { step: 'existing', next } : { step: 'done', next };
}

/** New people (and anyone without a name yet) complete their profile first, then continue. */
export function destinationAfterSignIn(result: VerifiedSignIn): string {
  if (result.isNewUser || !result.user.fullName) {
    const query = result.returnTo === '/' ? '' : `?returnTo=${encodeURIComponent(result.returnTo)}`;
    return `/account/complete-profile${query}`;
  }
  return result.returnTo;
}
