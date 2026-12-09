import { type ApiErrorBody, ClientErrorCode, ErrorCode } from '@gp/types';

/** Thrown for every failed request: an API error envelope, or a network, timeout or parsing failure. */
export class ApiError extends Error {
  /** HTTP status; 0 when no response arrived. */
  readonly status: number;
  /** An API ErrorCode, or a ClientErrorCode when the failure happened in the client. */
  readonly code: string;
  readonly details?: unknown;
  readonly requestId?: string;
  /** Seconds to wait before retrying (429 / 503): `Retry-After`, else `details.retryAfterSeconds`. */
  readonly retryAfterSeconds?: number;

  constructor(status: number, body: ApiErrorBody, options?: { cause?: unknown; retryAfterSeconds?: number }) {
    super(body.message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ApiError';
    this.status = status;
    this.code = body.code;
    this.details = body.details;
    this.requestId = body.requestId;
    this.retryAfterSeconds = options?.retryAfterSeconds ?? detailsRetryAfter(body.details);
  }

  get isUnauthenticated(): boolean {
    return this.code === ErrorCode.UNAUTHENTICATED || this.code === ErrorCode.SESSION_INVALID;
  }

  /**
   * The sign-in is over and refreshing cannot save it: the refresh token was reused (the whole
   * sign-in was revoked) or the account is not active. Clear the session and sign in again.
   * (SESSION_INVALID from POST /auth/refresh means the same; from other requests it means
   * "refresh first", see isUnauthenticated.)
   */
  get isSessionTerminal(): boolean {
    return this.code === ErrorCode.REFRESH_TOKEN_REUSED || this.code === ErrorCode.ACCOUNT_SUSPENDED;
  }

  /**
   * 409 from POST /auth/refresh: this client already has a refresh of the same token running.
   * Wait for that request's tokens; never retry with the old token (after the rotation that
   * ends the sign-in).
   */
  get isRefreshInProgress(): boolean {
    return this.code === ErrorCode.REFRESH_IN_PROGRESS;
  }

  get isNetworkError(): boolean {
    return this.code === ClientErrorCode.NETWORK_ERROR || this.code === ClientErrorCode.TIMEOUT;
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

function detailsRetryAfter(details: unknown): number | undefined {
  if (typeof details !== 'object' || details === null) return undefined;
  const value = (details as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : undefined;
}

/** Parses a Retry-After header (seconds, or an HTTP date) into whole seconds from `now`. */
export function parseRetryAfter(header: string | null | undefined, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return seconds > 0 ? seconds : undefined;
  }
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  const seconds = Math.ceil((date - now) / 1000);
  return seconds > 0 ? seconds : undefined;
}

/** Reads `{ error: {...} }` from a parsed body, if it has that shape. */
export function readErrorBody(body: unknown): ApiErrorBody | null {
  if (typeof body !== 'object' || body === null || !('error' in body)) return null;
  const error = body.error;
  if (typeof error !== 'object' || error === null) return null;
  const { code, message, details, requestId } = error as Record<string, unknown>;
  if (typeof code !== 'string' || typeof message !== 'string') return null;
  return {
    code,
    message,
    details,
    requestId: typeof requestId === 'string' ? requestId : undefined,
  };
}
