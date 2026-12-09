import { type ApiErrorBody, ClientErrorCode, ErrorCode, type PageMeta } from '@gp/types';

/**
 * Browser-side calls to this site's own session endpoints (/session/*). The browser never sees a
 * token: requests carry only the HttpOnly session cookies, which the browser adds by itself, and
 * the Origin header, which the endpoints check.
 */
export type SessionResult<T> =
  | {
      ok: true;
      status: number;
      data: T;
      /** Paging of a list answer (`{ data, meta }`); absent for single records. */
      meta?: PageMeta;
    }
  | { ok: false; status: number; error: SessionError };

export interface SessionError extends ApiErrorBody {
  retryAfterSeconds?: number;
}

const MAX_BUSY_WAIT_MS = 2_000;

function retryAfter(response: Response): number | undefined {
  const value = Number(response.headers.get('Retry-After'));
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function readError(body: unknown, response: Response): SessionError {
  const error = (body as { error?: Partial<ApiErrorBody> } | null)?.error;
  const code = typeof error?.code === 'string' ? error.code : ErrorCode.INTERNAL_ERROR;
  return {
    code,
    message: typeof error?.message === 'string' ? error.message : `HTTP ${response.status}`,
    details: error?.details,
    requestId: typeof error?.requestId === 'string' ? error.requestId : undefined,
    retryAfterSeconds:
      retryAfter(response) ??
      (typeof (error?.details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds === 'number'
        ? (error?.details as { retryAfterSeconds: number }).retryAfterSeconds
        : undefined),
  };
}

/**
 * Calls a session endpoint and never throws. A `409 REFRESH_IN_PROGRESS` (this browser's session
 * is being refreshed by a parallel request) is retried once after its Retry-After.
 */
export async function callSession<T = undefined>(
  path: string,
  options: { method?: 'GET' | 'POST' | 'PATCH'; body?: unknown } = {},
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): Promise<SessionResult<T>> {
  const method = options.method ?? 'POST';
  for (let attempt = 0; ; attempt++) {
    let response: Response;
    try {
      response = await fetchImpl(path, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch {
      return {
        ok: false,
        status: 0,
        error: { code: ClientErrorCode.NETWORK_ERROR, message: 'Could not reach the server' },
      };
    }
    if (response.status === 204) return { ok: true, status: 204, data: undefined as T };
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (response.ok) {
      const answer = body as { data: T; meta?: PageMeta } | null;
      return {
        ok: true,
        status: response.status,
        data: answer?.data as T,
        ...(answer?.meta ? { meta: answer.meta } : {}),
      };
    }
    const error = readError(body, response);
    if (error.code === ErrorCode.REFRESH_IN_PROGRESS && attempt === 0) {
      const waitMs = Math.min((error.retryAfterSeconds ?? 1) * 1000, MAX_BUSY_WAIT_MS);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      continue;
    }
    return { ok: false, status: response.status, error };
  }
}
