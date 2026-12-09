/**
 * Stable, machine-readable error codes. Copy of server/src/common/errors/error-codes.ts:
 * the apps translate these into the user's language; the English `message` is for developers.
 * When the API adds a code, add it here too. Never rename an existing one.
 */
export const ErrorCode = {
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  BAD_REQUEST: 'BAD_REQUEST',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  RATE_LIMITED: 'RATE_LIMITED',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  INVALID_REFERENCE: 'INVALID_REFERENCE',
  CONSTRAINT_VIOLATION: 'CONSTRAINT_VIOLATION',
  // --- authentication ---
  INVALID_PHONE: 'INVALID_PHONE',
  OTP_INVALID: 'OTP_INVALID',
  OTP_EXPIRED: 'OTP_EXPIRED',
  OTP_TOO_MANY_ATTEMPTS: 'OTP_TOO_MANY_ATTEMPTS',
  OTP_DELIVERY_FAILED: 'OTP_DELIVERY_FAILED',
  CONSENT_REQUIRED: 'CONSENT_REQUIRED',
  /** Staff sign-in (POST /auth/staff/otp/verify): unknown, suspended or not an official. */
  NO_ADMIN_ACCESS: 'NO_ADMIN_ACCESS',
  STAFF_SESSION_REQUIRED: 'STAFF_SESSION_REQUIRED',
  /** A legal document was accepted at a version that is not the current one (details: ConsentVersionOutdatedDetails). */
  CONSENT_VERSION_OUTDATED: 'CONSENT_VERSION_OUTDATED',
  SESSION_INVALID: 'SESSION_INVALID',
  REFRESH_TOKEN_REUSED: 'REFRESH_TOKEN_REUSED',
  /** HTTP 409: the same client is already refreshing this sign-in; keep the tokens of that request. */
  REFRESH_IN_PROGRESS: 'REFRESH_IN_PROGRESS',
  /** A fresh one-time code for this action is required. */
  REAUTHENTICATION_REQUIRED: 'REAUTHENTICATION_REQUIRED',
  ACCOUNT_SUSPENDED: 'ACCOUNT_SUSPENDED',
  // --- access control ---
  ROLE_NOT_ASSIGNABLE: 'ROLE_NOT_ASSIGNABLE',
  /** POST /admin/officials: the number has no account, so a name is needed to create one. */
  FULL_NAME_REQUIRED: 'FULL_NAME_REQUIRED',
  PERMISSION_NOT_GRANTABLE: 'PERMISSION_NOT_GRANTABLE',
  OUT_OF_SCOPE: 'OUT_OF_SCOPE',
  // --- profile and files ---
  /** The email address belongs to another account. */
  EMAIL_IN_USE: 'EMAIL_IN_USE',
  /** The file's content (not its name or declared type) is not one of the accepted types. */
  FILE_TYPE_NOT_ALLOWED: 'FILE_TYPE_NOT_ALLOWED',
  /** The image could not be decoded, or its dimensions are outside the limits. */
  IMAGE_INVALID: 'IMAGE_INVALID',
  // --- finance ---
  ENTRY_POSTED_IMMUTABLE: 'ENTRY_POSTED_IMMUTABLE',
  ENTRY_ALREADY_POSTED: 'ENTRY_ALREADY_POSTED',
  SCHEME_FUNDS_EXCEEDED: 'SCHEME_FUNDS_EXCEEDED',
  ACCOUNT_BALANCE_INSUFFICIENT: 'ACCOUNT_BALANCE_INSUFFICIENT',
  RELEASE_EXCEEDS_SANCTION: 'RELEASE_EXCEEDS_SANCTION',
  ALLOCATION_NOT_POSTED: 'ALLOCATION_NOT_POSTED',
  FINANCIAL_YEAR_CLOSED: 'FINANCIAL_YEAR_CLOSED',
  FINANCIAL_YEAR_MISMATCH: 'FINANCIAL_YEAR_MISMATCH',
  YEAR_CLOSING_BLOCKED: 'YEAR_CLOSING_BLOCKED',
  YEAR_CLOSING_MISMATCH: 'YEAR_CLOSING_MISMATCH',
  FUND_ACCOUNT_NOT_USABLE: 'FUND_ACCOUNT_NOT_USABLE',
  FUND_ACCOUNT_DEDICATED: 'FUND_ACCOUNT_DEDICATED',
  FUND_ACCOUNT_NOT_EMPTY: 'FUND_ACCOUNT_NOT_EMPTY',
  FUND_ACCOUNT_IN_USE: 'FUND_ACCOUNT_IN_USE',
  FUND_ACCOUNT_NOT_PERMITTED: 'FUND_ACCOUNT_NOT_PERMITTED',
  OPENING_BALANCE_REQUIRED: 'OPENING_BALANCE_REQUIRED',
  SCHEME_NOT_APPLICABLE: 'SCHEME_NOT_APPLICABLE',
  SCHEME_MISMATCH: 'SCHEME_MISMATCH',
  CATEGORY_INACTIVE: 'CATEGORY_INACTIVE',
  CATEGORY_IN_USE: 'CATEGORY_IN_USE',
  REVERSAL_MISMATCH: 'REVERSAL_MISMATCH',
  REVERSAL_INVALID: 'REVERSAL_INVALID',
  WORKFLOW_TRANSITION_INVALID: 'WORKFLOW_TRANSITION_INVALID',
  SELF_APPROVAL_NOT_ALLOWED: 'SELF_APPROVAL_NOT_ALLOWED',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** Codes produced by the web apps themselves (client or their server-side session layer), never by the API. */
export const ClientErrorCode = {
  NETWORK_ERROR: 'NETWORK_ERROR',
  TIMEOUT: 'TIMEOUT',
  INVALID_RESPONSE: 'INVALID_RESPONSE',
} as const;

export type ClientErrorCode = (typeof ClientErrorCode)[keyof typeof ClientErrorCode];
