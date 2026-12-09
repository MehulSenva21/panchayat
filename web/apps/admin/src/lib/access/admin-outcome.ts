import { isApiError } from '@gp/api-client';
import { ErrorCode } from '@gp/types';
import { safeReturnTo } from '@gp/validation';

/**
 * What a page does with a failed API call made for the signed-in official:
 * - `sign-in`: no valid session (401) → the sign-in page, then back here;
 * - `consent`: new terms to accept (403 CONSENT_REQUIRED) → the consent page, then back here;
 * - `no-access`: the account is no longer an official (403 NO_ADMIN_ACCESS);
 * - `forbidden`: signed in, but not allowed this (other 403) → an access-denied message;
 * - `not-found`: 404 (also what the API answers for records outside the caller's scope);
 * - `unavailable`: anything else (network, 5xx, 409 while another request refreshes).
 */
export type AdminOutcome = 'sign-in' | 'consent' | 'no-access' | 'forbidden' | 'not-found' | 'unavailable';

export function classifyAdminError(error: unknown): AdminOutcome {
  if (!isApiError(error)) return 'unavailable';
  if (error.status === 401) return 'sign-in';
  if (error.status === 403) {
    if (error.code === ErrorCode.CONSENT_REQUIRED) return 'consent';
    if (error.code === ErrorCode.NO_ADMIN_ACCESS) return 'no-access';
    if (error.code === ErrorCode.ACCOUNT_SUSPENDED) return 'sign-in';
    // A session from the citizen sign-in (or from before sign-in methods were recorded): the API
    // accepts only the official sign-in for administration, so sign in again here.
    if (error.code === ErrorCode.STAFF_SESSION_REQUIRED) return 'sign-in';
    return 'forbidden';
  }
  if (error.status === 404) return 'not-found';
  return 'unavailable';
}

/** Request header carrying the requested path from proxy.ts to layouts (always set by the proxy). */
export const PATH_HEADER = 'x-gp-path';

/** A same-site path to come back to; never the sign-in or consent page itself (no loops). */
export function adminReturnTo(value: unknown): string {
  const target = safeReturnTo(value);
  return /^\/(sign-in|consent)(?:[/?#]|$)/.test(target) ? '/' : target;
}

export function signInPath(returnTo: string): string {
  const target = adminReturnTo(returnTo);
  return target === '/' ? '/sign-in' : `/sign-in?returnTo=${encodeURIComponent(target)}`;
}

export function consentPath(returnTo: string): string {
  const target = adminReturnTo(returnTo);
  return target === '/' ? '/consent' : `/consent?returnTo=${encodeURIComponent(target)}`;
}
