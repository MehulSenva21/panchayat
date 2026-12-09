import { ApiError } from '@gp/api-client';
import { type AuthTokens, ErrorCode } from '@gp/types';
import { sha256Hex } from './seal';

export type RefreshOutcome =
  | { kind: 'refreshed'; tokens: AuthTokens }
  /** 409 REFRESH_IN_PROGRESS: another request (another server instance) is rotating this token. */
  | { kind: 'busy' }
  /** The sign-in is over (reused token, revoked, expired, suspended): clear the cookies. */
  | { kind: 'ended'; code: string }
  /** The API could not be reached or refused for now (5xx, 429): keep the cookies, try later. */
  | { kind: 'unavailable' };

const ENDED_CODES = new Set<string>([
  ErrorCode.REFRESH_TOKEN_REUSED,
  ErrorCode.SESSION_INVALID,
  ErrorCode.ACCOUNT_SUSPENDED,
  ErrorCode.UNAUTHENTICATED,
  ErrorCode.VALIDATION_FAILED,
]);

export function classifyRefreshError(error: unknown): RefreshOutcome {
  if (!(error instanceof ApiError)) return { kind: 'unavailable' };
  if (error.isRefreshInProgress) return { kind: 'busy' };
  if (ENDED_CODES.has(error.code) || error.status === 401 || error.status === 403) {
    return { kind: 'ended', code: error.code };
  }
  return { kind: 'unavailable' };
}

/**
 * Single-flight refresh. Concurrent requests presenting the same refresh token in this server
 * process share one call to POST /auth/refresh, so parallel page and prefetch requests never
 * present it twice. The coordination key is the SHA-256 of the token: the raw token is never a key,
 * never stored and never logged (the call in progress holds it only in memory). An entry lives only
 * while its call runs, at most the API client's timeout, and is removed when it settles: nothing is
 * cached, so a later presentation of the same token reaches the API, whose replay detection ends
 * the sign-in. IP address and User-Agent play no part here (they are not authentication factors);
 * the first request's context is used for the call.
 */
export function createRefresher<Context>(
  call: (refreshToken: string, context: Context) => Promise<AuthTokens>,
) {
  const inflight = new Map<string, Promise<RefreshOutcome>>();

  async function refresh(refreshToken: string, context: Context): Promise<RefreshOutcome> {
    const key = await sha256Hex(refreshToken);
    const running = inflight.get(key);
    if (running) return running;
    const outcome = call(refreshToken, context).then(
      (tokens): RefreshOutcome => ({ kind: 'refreshed', tokens }),
      classifyRefreshError,
    );
    inflight.set(key, outcome);
    void outcome.finally(() => inflight.delete(key));
    return outcome;
  }

  /** Number of refreshes in progress (for tests and diagnostics; never exposes keys). */
  refresh.pending = () => inflight.size;
  return refresh;
}

export type Refresher<Context> = ReturnType<typeof createRefresher<Context>>;
