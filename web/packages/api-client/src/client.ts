import { ClientErrorCode, ErrorCode, type LanguageCode } from '@gp/types';
import { ApiError, parseRetryAfter, readErrorBody } from './errors';

type Awaitable<T> = T | Promise<T>;

export type QueryValue = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryValue | readonly QueryValue[]>;

export interface ApiClientOptions {
  /** API root including prefix and version, e.g. http://localhost:3000/api/v1 */
  baseUrl: string;
  /** Returns the current access token, or null for public requests. */
  getAccessToken?: () => Awaitable<string | null | undefined>;
  /** Content language sent as Accept-Language (the API defaults to gu). */
  getLanguage?: () => Awaitable<LanguageCode | undefined>;
  /** Per-request timeout in milliseconds. Default 15000. */
  timeoutMs?: number;
  /**
   * Server-side (BFF) only: headers describing the browser the request is made for, so the API's
   * per-IP limits, audit log and session list see the real client. Only FORWARDED_HEADERS are
   * taken from the result; anything else is ignored. The API trusts X-Forwarded-For only from the
   * proxies it is configured to trust (TRUST_PROXY_HOPS / TRUST_PROXY_CIDRS).
   */
  getForwardedHeaders?: () => Awaitable<Record<string, string | undefined> | undefined>;
  /** Custom fetch, e.g. for tests or Next.js server-side caching options. */
  fetch?: typeof fetch;
}

/** The only headers getForwardedHeaders may set (lower case). */
export const FORWARDED_HEADERS = ['x-forwarded-for', 'user-agent', 'x-request-id'] as const;

function pickForwarded(headers: Record<string, string | undefined> | undefined): Record<string, string> {
  const picked: Record<string, string> = {};
  if (!headers) return picked;
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (typeof value !== 'string' || value === '' || /[\r\n]/.test(value)) continue;
    if ((FORWARDED_HEADERS as readonly string[]).includes(key)) picked[key] = value;
  }
  return picked;
}

export interface RequestOptions {
  query?: QueryParams;
  body?: unknown;
  /** A multipart body, sent as is (fetch sets the boundary). Not combined with `body`. */
  form?: FormData;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Skip the Authorization header even when a token is available. */
  anonymous?: boolean;
  /** Passed through to fetch (Next.js uses `next` and `cache`). */
  init?: Omit<RequestInit, 'method' | 'body' | 'headers' | 'signal'> & Record<string, unknown>;
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const STATUS_TO_CODE: Record<number, string> = {
  400: ErrorCode.BAD_REQUEST,
  401: ErrorCode.UNAUTHENTICATED,
  403: ErrorCode.FORBIDDEN,
  404: ErrorCode.NOT_FOUND,
  409: ErrorCode.CONFLICT,
  413: ErrorCode.PAYLOAD_TOO_LARGE,
  429: ErrorCode.RATE_LIMITED,
  503: ErrorCode.SERVICE_UNAVAILABLE,
};

export function buildUrl(baseUrl: string, path: string, query?: QueryParams): string {
  const url = `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      if (item !== undefined && item !== null) params.append(key, String(item));
    }
  }
  const search = params.toString();
  return search ? `${url}?${search}` : url;
}

/**
 * Creates a client for the API. Methods resolve to the parsed JSON body as the API sends it
 * (`{ data }` or `{ data, meta }`), or undefined for 204 responses, and throw ApiError otherwise.
 */
export function createApiClient(options: ApiClientOptions) {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = options.timeoutMs ?? 15_000;

  /** Sends the request; throws ApiError on network failure or timeout only. */
  async function send(
    method: HttpMethod,
    path: string,
    opts: RequestOptions,
    accept: string,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: accept,
      ...pickForwarded(await options.getForwardedHeaders?.()),
      ...opts.headers,
    };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

    const language = await options.getLanguage?.();
    if (language) headers['Accept-Language'] = language;

    if (!opts.anonymous) {
      const token = await options.getAccessToken?.();
      if (token) headers.Authorization = `Bearer ${token}`;
    }

    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;

    let response: Response;
    try {
      response = await fetchImpl(buildUrl(options.baseUrl, path, opts.query), {
        ...opts.init,
        method,
        headers,
        body: opts.form ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body)),
        signal,
      });
    } catch (cause) {
      if (opts.signal?.aborted) throw cause; // the caller cancelled: let them see their own AbortError
      const timedOut = timeout.aborted;
      throw new ApiError(
        0,
        {
          code: timedOut ? ClientErrorCode.TIMEOUT : ClientErrorCode.NETWORK_ERROR,
          message: timedOut ? `Request timed out after ${timeoutMs} ms` : 'Could not reach the server',
        },
        { cause },
      );
    }

    return response;
  }

  /** The API error carried by a non-2xx response. */
  async function errorOf(method: HttpMethod, path: string, response: Response): Promise<ApiError> {
    const requestId = response.headers.get('X-Request-Id') ?? undefined;
    let body: unknown;
    try {
      const text = await response.text();
      body = text ? (JSON.parse(text) as unknown) : undefined;
    } catch {
      // Not JSON: fall back to the status below.
    }
    const error = readErrorBody(body) ?? {
      code: STATUS_TO_CODE[response.status] ?? ErrorCode.INTERNAL_ERROR,
      message: `HTTP ${response.status} from ${method} ${path}`,
    };
    return new ApiError(
      response.status,
      { ...error, requestId: error.requestId ?? requestId },
      { retryAfterSeconds: parseRetryAfter(response.headers.get('Retry-After')) },
    );
  }

  async function request<T>(method: HttpMethod, path: string, opts: RequestOptions = {}): Promise<T> {
    const response = await send(method, path, opts, 'application/json');
    if (response.status === 204) return undefined as T;

    const requestId = response.headers.get('X-Request-Id') ?? undefined;
    const text = await response.text();
    let body: unknown = undefined;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch (cause) {
        throw new ApiError(
          response.status,
          {
            code: response.ok
              ? ClientErrorCode.INVALID_RESPONSE
              : (STATUS_TO_CODE[response.status] ?? ErrorCode.INTERNAL_ERROR),
            message: `Expected JSON from ${method} ${path} (HTTP ${response.status})`,
            requestId,
          },
          { cause },
        );
      }
    }

    if (!response.ok) {
      const error = readErrorBody(body) ?? {
        code: STATUS_TO_CODE[response.status] ?? ErrorCode.INTERNAL_ERROR,
        message: `HTTP ${response.status}`,
      };
      throw new ApiError(
        response.status,
        { ...error, requestId: error.requestId ?? requestId },
        { retryAfterSeconds: parseRetryAfter(response.headers.get('Retry-After')) },
      );
    }

    return body as T;
  }

  /**
   * GET of a binary resource (e.g. an image): 200 with its bytes, or 304 for a matching
   * If-None-Match. Any other status throws ApiError.
   */
  async function getBinary(
    path: string,
    opts: Omit<RequestOptions, 'body' | 'form'> = {},
  ): Promise<{ status: 200 | 304; bytes: Uint8Array<ArrayBuffer> | null; headers: Headers }> {
    const response = await send('GET', path, opts, '*/*');
    if (response.status === 304) return { status: 304, bytes: null, headers: response.headers };
    if (response.status !== 200) throw await errorOf('GET', path, response);
    return { status: 200, bytes: new Uint8Array(await response.arrayBuffer()), headers: response.headers };
  }

  return {
    request,
    getBinary,
    get: <T>(path: string, opts?: Omit<RequestOptions, 'body'>) => request<T>('GET', path, opts),
    post: <T>(path: string, body?: unknown, opts?: RequestOptions) =>
      request<T>('POST', path, { ...opts, body }),
    put: <T>(path: string, body?: unknown, opts?: RequestOptions) =>
      request<T>('PUT', path, { ...opts, body }),
    patch: <T>(path: string, body?: unknown, opts?: RequestOptions) =>
      request<T>('PATCH', path, { ...opts, body }),
    delete: <T = void>(path: string, opts?: RequestOptions) => request<T>('DELETE', path, opts),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
