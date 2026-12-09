/** Tokens returned by POST /auth/otp/verify and POST /auth/refresh (server IssuedTokens, without sessionId). */
export interface AuthTokens {
  accessToken: string;
  tokenType: 'Bearer';
  /** Access token lifetime in seconds (never longer than the session itself). */
  expiresIn: number;
  refreshToken: string;
  /** ISO 8601 timestamp. */
  refreshExpiresAt: string;
}

/** `data` of POST /auth/otp/request (202) and POST /citizen/me/deletion-code (202). */
export interface OtpRequestResult {
  /** Seconds the code stays valid. */
  expiresIn: number;
  /** Seconds before another code can be requested for the same number. */
  resendAfter: number;
  /** The code that was sent; present only when the API runs with OTP_EXPOSE_IN_RESPONSE (testing, never production). */
  testCode?: string;
}

export type DevicePlatform = 'ANDROID' | 'IOS' | 'WEB';

/** Optional `device` of POST /auth/otp/verify. */
export interface DeviceInfo {
  deviceId?: string;
  platform?: DevicePlatform;
}

/** Mirrors the ConsentPurpose enum of the API. */
export const CONSENT_PURPOSES = ['TERMS_OF_SERVICE', 'PRIVACY_POLICY', 'PUSH_NOTIFICATIONS'] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

/** A legal document every account must accept, at its current version. */
export interface RequiredConsent {
  purpose: ConsentPurpose;
  version: string;
}

/** A consent decision as sent to the API (sign-in `consents`, POST /citizen/me/consents). */
export interface ConsentDecision {
  purpose: ConsentPurpose;
  version: string;
  granted: boolean;
}

/** `data` of GET /public/legal/consents. */
export interface LegalConsents {
  required: RequiredConsent[];
}

/** The person who signed in. */
export interface SignInUser {
  id: string;
  /** E.164, e.g. +919876543210. */
  phone: string;
  fullName: string | null;
  preferredLanguageCode: string;
}

/** `data` of POST /auth/otp/verify (200): citizen sign-in or registration. */
export interface SignInResult extends AuthTokens {
  isNewUser: boolean;
  user: SignInUser;
}

/**
 * `data` of POST /auth/staff/otp/verify (200): administration sign-in. Never registers. While
 * `consentsRequired` is not empty, /admin endpoints answer 403 CONSENT_REQUIRED until the official
 * accepts them (POST /citizen/me/consents).
 */
export interface StaffSignInResult extends AuthTokens {
  user: SignInUser;
  consentsRequired: RequiredConsent[];
}

// ----- `details` of authentication errors -------------------------------------------------

/** OTP_INVALID: the code was wrong; the code is cancelled when this reaches 0. */
export interface OtpInvalidDetails {
  remainingAttempts: number;
}

/** RATE_LIMITED from the OTP limits (the Retry-After header carries the same value). */
export interface RateLimitedDetails {
  retryAfterSeconds: number;
}

/**
 * CONSENT_REQUIRED from POST /auth/otp/verify: the code was correct and is still valid; repeat the
 * request with these documents accepted.
 */
export interface ConsentRequiredDetails {
  required: RequiredConsent[];
}

/** CONSENT_VERSION_OUTDATED: the current versions of the documents that were sent with an old one. */
export interface ConsentVersionOutdatedDetails {
  current: RequiredConsent[];
}
