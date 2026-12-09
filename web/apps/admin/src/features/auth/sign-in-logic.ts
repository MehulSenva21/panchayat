import { type SessionError } from '@gp/api-client';
import { ClientErrorCode, ErrorCode, type RequiredConsent, type SignInUser } from '@gp/types';

/** Steps of the administration sign-in. There is no registration: accounts are created by administrators. */
export type StaffSignInStep = 'phone' | 'code';

export interface FlowMessage {
  field: 'phone' | 'code' | 'form';
  message: string;
  /** The code cannot be used any more: go back to the number. */
  restart?: boolean;
  retryAfterSeconds?: number;
}

/** `data` of POST /session/otp/verify on this site. */
export interface StaffVerified {
  user: SignInUser;
  consentsRequired: RequiredConsent[];
  returnTo: string;
}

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

/** Where to go after signing in: the consent page while terms are owed, otherwise back. */
export function destinationAfterStaffSignIn(result: StaffVerified): string {
  if (result.consentsRequired.length === 0) return result.returnTo;
  return result.returnTo === '/' ? '/consent' : `/consent?returnTo=${encodeURIComponent(result.returnTo)}`;
}

/**
 * What to tell the official about a failed sign-in call. "No access" is worded the same for an
 * unknown, a citizen and a suspended number: the API does not say which, and neither do we.
 */
export function describeStaffSignInError(error: SessionError, step: StaffSignInStep): FlowMessage {
  const retry = error.retryAfterSeconds;
  switch (error.code) {
    case ErrorCode.VALIDATION_FAILED:
    case ErrorCode.INVALID_PHONE:
    case ErrorCode.BAD_REQUEST:
      return step === 'phone' || error.code === ErrorCode.INVALID_PHONE
        ? { field: 'phone', message: 'Enter a valid 10-digit Indian mobile number.' }
        : { field: 'code', message: 'Enter the 6-digit code from the SMS.' };
    case ErrorCode.NO_ADMIN_ACCESS:
      return {
        field: 'form',
        message:
          'This number cannot sign in to the administration website. If you should have access, ask your administrator.',
        restart: true,
      };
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

/** Outcome of accepting the terms on the consent page. */
export type ConsentFailure =
  { kind: 'sign-in' } | { kind: 'reload'; message: string } | { kind: 'message'; message: string };

export function describeConsentError(error: SessionError): ConsentFailure {
  switch (error.code) {
    case ErrorCode.UNAUTHENTICATED:
    case ErrorCode.SESSION_INVALID:
    case ErrorCode.REFRESH_TOKEN_REUSED:
    case ErrorCode.ACCOUNT_SUSPENDED:
      return { kind: 'sign-in' };
    case ErrorCode.CONSENT_VERSION_OUTDATED:
    case ErrorCode.VALIDATION_FAILED:
      return {
        kind: 'reload',
        message: 'These documents have just been updated. Please review the current versions.',
      };
    case ClientErrorCode.NETWORK_ERROR:
    case ClientErrorCode.TIMEOUT:
    case ErrorCode.SERVICE_UNAVAILABLE:
      return {
        kind: 'message',
        message: 'The service cannot be reached right now. Please try again shortly.',
      };
    default:
      return { kind: 'message', message: 'Something went wrong. Please try again.' };
  }
}

export const DOCUMENTS: Record<string, { title: string; href: string }> = {
  TERMS_OF_SERVICE: { title: 'Terms of Service', href: '/legal/terms-of-service' },
  PRIVACY_POLICY: { title: 'Privacy Policy', href: '/legal/privacy-policy' },
  PUSH_NOTIFICATIONS: { title: 'Notifications', href: '/legal/privacy-policy' },
};
