import 'server-only';
import {
  type AccessSummary,
  type ApiResponse,
  type OutstandingConsents,
  type Profile,
  type RequiredConsent,
} from '@gp/types';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import {
  PATH_HEADER,
  adminReturnTo,
  classifyAdminError,
  consentPath,
  signInPath,
} from '../access/admin-outcome';
import { isStaffAccess } from '../access/section-access';
import { getAccessToken, serverApi } from './server';

export interface StaffUser {
  fullName: string | null;
  phone: string;
}

/**
 * The signed-in official as the API sees them right now, read once per request (React cache):
 * GET /me/access, GET /citizen/me/consents/outstanding and GET /citizen/me. For display and routing
 * only; every admin API call is still authorised by the API itself.
 */
export type StaffContext =
  | { state: 'signed-out' }
  | { state: 'unavailable' }
  /** Signed in, but no permission above SELF any more (e.g. the role was revoked). */
  | { state: 'no-access'; user: StaffUser }
  /** New terms to accept: the API refuses /admin/* until then. */
  | { state: 'consent'; user: StaffUser; required: RequiredConsent[] }
  | { state: 'ready'; user: StaffUser; access: AccessSummary };

export const getStaffContext = cache(async (): Promise<StaffContext> => {
  if (!(await getAccessToken())) return { state: 'signed-out' };
  const api = await serverApi();
  try {
    const [access, outstanding, me] = await Promise.all([
      api.get<ApiResponse<AccessSummary>>('/me/access'),
      api.get<ApiResponse<OutstandingConsents>>('/citizen/me/consents/outstanding'),
      api.get<ApiResponse<Profile>>('/citizen/me'),
    ]);
    // Only a session from the official sign-in may use administration (the API refuses any other
    // with STAFF_SESSION_REQUIRED); any other session signs in again here first.
    if (access.data.session?.authMethod !== 'STAFF_OTP') return { state: 'signed-out' };
    const user: StaffUser = { fullName: me.data.fullName, phone: me.data.phone };
    if (!isStaffAccess(access.data)) return { state: 'no-access', user };
    if (outstanding.data.outstanding.length > 0) {
      return { state: 'consent', user, required: outstanding.data.outstanding };
    }
    return { state: 'ready', user, access: access.data };
  } catch (error) {
    return classifyAdminError(error) === 'sign-in' ? { state: 'signed-out' } : { state: 'unavailable' };
  }
});

/** The path of this request (set by proxy.ts), as a safe return target. */
export async function requestPath(): Promise<string> {
  return adminReturnTo((await headers()).get(PATH_HEADER));
}

/**
 * For pages of the console: sends a signed-out official to sign in, and one who owes consent to
 * the consent page, each coming back here afterwards. Other states are rendered by the layout.
 */
export async function routeStaff(): Promise<StaffContext> {
  const context = await getStaffContext();
  if (context.state === 'signed-out') redirect(signInPath(await requestPath()));
  if (context.state === 'consent') redirect(consentPath(await requestPath()));
  return context;
}
