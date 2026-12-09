import { ApiError, createApiClient, isApiError, type ApiClient } from '@gp/api-client';
import {
  type AccessSummary,
  type ApiResponse,
  type AppointmentResult,
  type AuthTokens,
  ErrorCode,
  type LanguageCode,
  type OtpRequestResult,
  type PersonLookup,
  type Profile,
  type SignInResult,
  type StaffSignInResult,
  SUPPORTED_LANGUAGES,
} from '@gp/types';
import {
  PROFILE_PHOTO,
  appointOfficialSchema,
  consentsSchema,
  findPersonSchema,
  otpCodeSchema,
  phoneSchema,
  requestOtpSchema,
  revokeRoleSchema,
  safeReturnTo,
  updateProfileSchema,
  verifyOtpSchema,
} from '@gp/validation';
import { z } from 'zod';
import { applySetCookies, type CookiePolicy, parseCookieHeader, serializeCookie } from './cookies';
import { checkSameOrigin } from './origin';
import { MAX_PLACE_PAGES, UUID, placeLookup } from './places';
import { createRefresher } from './refresher';
import { TokenCookies } from './token-cookies';

export interface SessionBffConfig {
  /** Server-to-server API root, e.g. http://api.internal:3000/api/v1 (API_INTERNAL_URL). */
  apiBaseUrl: string;
  /** This site's exact origin, e.g. https://admin.example.gov.in (APP_ORIGIN). */
  appOrigin: string;
  /** SESSION_COOKIE_SECRET: seals the token cookies. */
  cookieSecret: string;
  cookie: CookiePolicy;
  /** Admin site: only accounts holding a permission above SELF scope may sign in. */
  staffOnly: boolean;
  /** First-party cookie holding the visitor's language choice (sent as Accept-Language). */
  languageCookie?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

export type SessionStatus = 'active' | 'refreshed' | 'anonymous' | 'busy' | 'ended' | 'unavailable';

export interface SessionState {
  status: SessionStatus;
  /** A usable access token, or null. Never send it to the browser. */
  accessToken: string | null;
  /**
   * Set-Cookie values the response MUST carry (new tokens after a rotation, or deletions). Dropping
   * them after a refresh leaves the browser with the rotated token, whose next use ends the sign-in.
   */
  setCookies: string[];
}

export type ProxyDecision =
  /** Continue; when `requestCookie` is set, replace the request's Cookie header with it. */
  | { type: 'next'; setCookies: string[]; requestCookie: string | null }
  /** Another instance is refreshing: send the browser back to the same URL once. */
  | { type: 'retry'; setCookies: string[] };

/** True when the access summary holds any permission above the person's own records. */
export function isStaff(access: AccessSummary): boolean {
  return Object.values(access.permissions).some((scopes) => scopes.some((scope) => scope.level !== 'SELF'));
}

const MAX_BODY_BYTES = 8 * 1024;
/** A profile photo upload: the file plus room for the multipart framing. */
const MAX_PHOTO_BODY_BYTES = PROFILE_PHOTO.maxBytes + 64 * 1024;
const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

const returnToField = z.string().max(2048).optional();
/** Citizen sign-in: may carry consents (the retry after CONSENT_REQUIRED). */
const citizenVerifySchema = verifyOtpSchema.extend({ returnTo: returnToField });
/** Staff sign-in: never carries consents (the API's staff sign-in never registers). */
const staffVerifySchema = z
  .object({ phone: phoneSchema, code: otpCodeSchema, returnTo: returnToField })
  .strict();
/** Accepting outstanding documents as the signed-in person (withdrawals belong to the account area). */
const acceptConsentsSchema = z.object({
  consents: consentsSchema.min(1).refine((decisions) => decisions.every((d) => d.granted), {
    message: 'Only acceptances can be sent here',
  }),
});

/** Geographic Management levels and list filters passed on to /admin/geography. */
export const GEOGRAPHY_LEVELS = [
  'countries',
  'states',
  'districts',
  'talukas',
  'panchayats',
  'villages',
] as const;
const GEOGRAPHY_QUERY = [
  'search',
  'status',
  'page',
  'pageSize',
  'countryId',
  'stateId',
  'districtId',
  'talukaId',
  'gramPanchayatId',
] as const;
const jsonObjectSchema = z.record(z.string(), z.unknown());
/** Department Management list filters passed on to /admin/departments. */
const DEPARTMENT_QUERY = ['search', 'status', 'level', 'stateId', 'page', 'pageSize'] as const;
/** Officer list filters passed on to /admin/officers. */
const OFFICER_QUERY = [
  'search',
  'status',
  'departmentId',
  'officerTypeId',
  'stateId',
  'districtId',
  'talukaId',
  'gramPanchayatId',
  'page',
  'pageSize',
] as const;
/** Places the department options may be narrowed to. */
const DEPARTMENT_OPTIONS_QUERY = ['stateId', 'districtId', 'talukaId'] as const;

/** The known keys of a query string (each at most 100 characters). */
function pickQuery(url: string, keys: readonly string[]): Record<string, string> {
  const params = new URL(url).searchParams;
  const query: Record<string, string> = {};
  for (const key of keys) {
    const value = params.get(key);
    if (value !== null && value.length <= 100) query[key] = value;
  }
  return query;
}

type ErrorBody = { code: string; message: string; details?: unknown; requestId?: string };

function respond(
  status: number,
  body: unknown,
  setCookies: readonly string[] = [],
  headers: Record<string, string> = {},
): Response {
  const responseHeaders = new Headers({ 'Cache-Control': 'no-store', ...headers });
  for (const cookie of setCookies) responseHeaders.append('Set-Cookie', cookie);
  if (body === null) return new Response(null, { status, headers: responseHeaders });
  responseHeaders.set('Content-Type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
}

function errorResponse(
  status: number,
  error: ErrorBody,
  setCookies: readonly string[] = [],
  headers: Record<string, string> = {},
) {
  return respond(status, { error }, setCookies, headers);
}

/** The API's answer, passed on without tokens (error envelopes never contain any). */
function apiErrorResponse(error: unknown, setCookies: readonly string[] = []): Response {
  if (!(error instanceof ApiError)) {
    return errorResponse(
      503,
      { code: ErrorCode.SERVICE_UNAVAILABLE, message: 'The service is unavailable' },
      setCookies,
    );
  }
  const status = error.status === 0 ? 503 : error.status;
  const headers: Record<string, string> = {};
  if (error.retryAfterSeconds !== undefined) headers['Retry-After'] = String(error.retryAfterSeconds);
  return errorResponse(
    status,
    { code: error.code, message: error.message, details: error.details, requestId: error.requestId },
    setCookies,
    headers,
  );
}

async function readJson(request: Request): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) return { ok: false };
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** The request body, or null as soon as it exceeds `limit` bytes (the rest is not read). */
async function readCapped(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function validationError(issues?: z.ZodError['issues']): Response {
  return errorResponse(400, {
    code: ErrorCode.VALIDATION_FAILED,
    message: 'The request is not valid',
    details: issues?.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
  });
}

/** Read access to request headers (a Headers object, or Next's read-only `headers()`). */
export interface HeaderSource {
  get(name: string): string | null;
}

/** Headers of the incoming request that identify the browser to the API. */
export function forwardedHeadersOf(headers: HeaderSource): Record<string, string | undefined> {
  const requestId = headers.get('x-request-id') ?? undefined;
  return {
    'x-forwarded-for': headers.get('x-forwarded-for') ?? undefined,
    'user-agent': headers.get('user-agent') ?? undefined,
    'x-request-id': requestId !== undefined && REQUEST_ID.test(requestId) ? requestId : undefined,
  };
}

function isLanguage(value: string | undefined): value is LanguageCode {
  return value !== undefined && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);
}

/**
 * The server-side session layer of one Next.js app. Every method takes and returns standard
 * Request / Response objects (route handlers return them as they are). The browser only ever
 * receives sealed HttpOnly cookies; tokens are never put in a response body.
 */
export function createSessionBff(config: SessionBffConfig) {
  const now = config.now ?? Date.now;
  const tokens = new TokenCookies(config.cookie, config.cookieSecret, now);
  const names = tokens.names;

  function languageOf(headers: HeaderSource): LanguageCode | undefined {
    if (config.languageCookie) {
      const chosen = parseCookieHeader(headers.get('cookie')).get(config.languageCookie);
      if (isLanguage(chosen)) return chosen;
    }
    const first = headers.get('accept-language')?.split(',')[0]?.split(';')[0]?.trim().slice(0, 2);
    return isLanguage(first) ? first : undefined;
  }

  /** An API client acting for the browser that sent `headers`. */
  function apiFor(headers: HeaderSource, accessToken: string | null = null): ApiClient {
    return createApiClient({
      baseUrl: config.apiBaseUrl,
      fetch: config.fetch,
      timeoutMs: 10_000,
      getAccessToken: () => accessToken,
      getForwardedHeaders: () => forwardedHeadersOf(headers),
      getLanguage: () => languageOf(headers),
    });
  }

  const refresh = createRefresher(async (refreshToken: string, headers: HeaderSource) => {
    const result = await apiFor(headers).post<ApiResponse<AuthTokens>>(
      '/auth/refresh',
      { refreshToken },
      { anonymous: true },
    );
    return result.data;
  });

  /**
   * The session of the browser that sent `headers`, refreshing the access token if it has expired.
   * Only call this where cookies can be set (proxy, route handlers, Server Functions) and always
   * attach `setCookies` to the response.
   */
  async function ensureSession(headers: HeaderSource): Promise<SessionState> {
    const cookieHeader = headers.get('cookie');
    const stored = await tokens.read(cookieHeader);
    if (stored.access) return { status: 'active', accessToken: stored.access.token, setCookies: [] };
    if (!stored.refresh) {
      return { status: 'anonymous', accessToken: null, setCookies: stored.stale ? tokens.clear() : [] };
    }
    const outcome = await refresh(stored.refresh.token, headers);
    switch (outcome.kind) {
      case 'refreshed': {
        const setCookies = await tokens.issue(outcome.tokens);
        if (parseCookieHeader(cookieHeader).has(names.retry)) {
          setCookies.push(serializeCookie(config.cookie, names.retry, '', 0));
        }
        return { status: 'refreshed', accessToken: outcome.tokens.accessToken, setCookies };
      }
      case 'busy':
        return { status: 'busy', accessToken: null, setCookies: [] };
      case 'ended':
        return { status: 'ended', accessToken: null, setCookies: tokens.clear() };
      case 'unavailable':
        return { status: 'unavailable', accessToken: null, setCookies: [] };
    }
  }

  /** Reads the session without refreshing (Server Components, which cannot set cookies). */
  async function readSession(cookieHeader: string | null): Promise<{ accessToken: string | null }> {
    const stored = await tokens.read(cookieHeader);
    return { accessToken: stored.access?.token ?? null };
  }

  /** What the app's proxy.ts should do with this request. */
  async function proxyDecision(request: Request): Promise<ProxyDecision> {
    const cookieHeader = request.headers.get('cookie');
    const state = await ensureSession(request.headers);
    const navigation = request.method === 'GET' || request.method === 'HEAD';
    if (state.status === 'busy' && navigation && !parseCookieHeader(cookieHeader).has(names.retry)) {
      return { type: 'retry', setCookies: [tokens.retryMarker()] };
    }
    return {
      type: 'next',
      setCookies: state.setCookies,
      requestCookie: state.setCookies.length > 0 ? applySetCookies(cookieHeader, state.setCookies) : null,
    };
  }

  function refuseCrossSite(request: Request, body: boolean): Response | null {
    const check = checkSameOrigin(request, config.appOrigin, { body });
    if (check.ok) return null;
    return check.reason === 'origin'
      ? errorResponse(403, { code: ErrorCode.FORBIDDEN, message: 'Cross-site request refused' })
      : errorResponse(415, { code: ErrorCode.BAD_REQUEST, message: 'Send a JSON body' });
  }

  /** POST /session/otp/request  { phone } → 202 { data: { expiresIn, resendAfter } } */
  async function requestOtp(request: Request): Promise<Response> {
    const refused = refuseCrossSite(request, true);
    if (refused) return refused;
    const body = await readJson(request);
    if (!body.ok) return validationError();
    const parsed = requestOtpSchema.safeParse(body.value);
    if (!parsed.success) return validationError(parsed.error.issues);
    try {
      const result = await apiFor(request.headers).post<ApiResponse<OtpRequestResult>>(
        '/auth/otp/request',
        { phone: parsed.data.phone },
        { anonymous: true },
      );
      return respond(202, { data: result.data });
    } catch (error) {
      return apiErrorResponse(error);
    }
  }

  /**
   * POST /session/otp/verify
   * Public site: `{ phone, code, consents?, returnTo? }` → 200 `{ data: { isNewUser, user, returnTo } }`.
   * CONSENT_REQUIRED keeps the code valid: repeat with `consents`. This is the only way to register.
   * Admin site: `{ phone, code, returnTo? }` → 200 `{ data: { user, consentsRequired, returnTo } }`
   * through the API's staff sign-in, which never registers and refuses unknown, suspended and
   * non-staff numbers with 403 NO_ADMIN_ACCESS. Owed documents are then accepted as the signed-in
   * official with POST /session/consents.
   * Tokens go only into the sealed cookies, never into the body.
   */
  async function verifyOtp(request: Request): Promise<Response> {
    const refused = refuseCrossSite(request, true);
    if (refused) return refused;
    const body = await readJson(request);
    if (!body.ok) return validationError();

    if (config.staffOnly) {
      const parsed = staffVerifySchema.safeParse(body.value);
      if (!parsed.success) return validationError(parsed.error.issues);
      const { phone, code, returnTo } = parsed.data;
      let issued: StaffSignInResult;
      try {
        issued = (
          await apiFor(request.headers).post<ApiResponse<StaffSignInResult>>(
            '/auth/staff/otp/verify',
            { phone, code, device: { platform: 'WEB' } },
            { anonymous: true },
          )
        ).data;
      } catch (error) {
        return apiErrorResponse(error);
      }
      return respond(
        200,
        {
          data: {
            user: issued.user,
            consentsRequired: issued.consentsRequired,
            returnTo: safeReturnTo(returnTo),
          },
        },
        await tokens.issue(issued),
      );
    }

    const parsed = citizenVerifySchema.safeParse(body.value);
    if (!parsed.success) return validationError(parsed.error.issues);
    const { phone, code, consents, returnTo } = parsed.data;
    let issued: SignInResult;
    try {
      issued = (
        await apiFor(request.headers).post<ApiResponse<SignInResult>>(
          '/auth/otp/verify',
          { phone, code, consents, device: { platform: 'WEB' } },
          { anonymous: true },
        )
      ).data;
    } catch (error) {
      return apiErrorResponse(error);
    }
    return respond(
      200,
      { data: { isNewUser: issued.isNewUser, user: issued.user, returnTo: safeReturnTo(returnTo) } },
      await tokens.issue(issued),
    );
  }

  /**
   * Runs an API call as the signed-in browser: same-origin check, body validation, session
   * (refreshed if needed) and, on every answer, the cookies the session produced.
   */
  async function authenticated<T>(
    request: Request,
    schema: z.ZodType<T> | null,
    run: (api: ApiClient, input: T) => Promise<{ status: number; body: unknown }>,
  ): Promise<Response> {
    const refused = refuseCrossSite(request, schema !== null);
    if (refused) return refused;
    let input = undefined as T;
    if (schema) {
      const body = await readJson(request);
      if (!body.ok) return validationError();
      const parsed = schema.safeParse(body.value);
      if (!parsed.success) return validationError(parsed.error.issues);
      input = parsed.data;
    }
    return withSession(request, async (api, setCookies) => {
      const result = await run(api, input);
      return respond(result.status, result.body, setCookies);
    });
  }

  /**
   * Runs `run` as the signed-in browser (session refreshed if needed). An API error becomes the
   * matching response; every answer carries the cookies the session produced.
   */
  async function withSession(
    request: Request,
    run: (api: ApiClient, setCookies: readonly string[]) => Promise<Response>,
  ): Promise<Response> {
    const state = await ensureSession(request.headers);
    if (state.status === 'busy') {
      return errorResponse(409, { code: ErrorCode.REFRESH_IN_PROGRESS, message: 'Please try again' }, [], {
        'Retry-After': '1',
      });
    }
    if (!state.accessToken) {
      if (state.status === 'unavailable') return apiErrorResponse(null);
      return errorResponse(
        401,
        { code: ErrorCode.SESSION_INVALID, message: 'You are not signed in' },
        state.setCookies.length > 0 ? state.setCookies : tokens.clear(),
      );
    }
    try {
      return await run(apiFor(request.headers, state.accessToken), state.setCookies);
    } catch (error) {
      return apiErrorResponse(error, state.setCookies);
    }
  }

  /** POST /session/consents `{ consents }` → 204: accepts owed documents as the signed-in person. */
  function acceptConsents(request: Request): Promise<Response> {
    return authenticated(request, acceptConsentsSchema, async (api, { consents }) => {
      for (const decision of consents) await api.post('/citizen/me/consents', decision);
      return { status: 204, body: null };
    });
  }

  /** PATCH /session/profile (UpdateProfileDto) → 200 `{ data: Profile }`. */
  function updateProfile(request: Request): Promise<Response> {
    return authenticated(request, updateProfileSchema, async (api, input) => {
      const result = await api.patch<ApiResponse<Profile>>('/citizen/me', input);
      return { status: 200, body: { data: result.data } };
    });
  }

  /**
   * POST /session/people/find `{ phone }` → 200 `{ data: PersonLookup }` (GET /admin/users).
   * A POST so the number stays out of URLs, browser history and access logs on this side. 404 for
   * no account or anyone outside the official's scope (the API does not tell them apart).
   */
  function findPerson(request: Request): Promise<Response> {
    return authenticated(request, findPersonSchema, async (api, { phone }) => {
      const result = await api.get<ApiResponse<PersonLookup>>('/admin/users', { query: { phone } });
      return { status: 200, body: { data: result.data } };
    });
  }

  /**
   * POST /session/officials (AppointOfficialDto) → 201 `{ data: AppointmentResult }`.
   * The API decides everything: whether the caller may appoint this role at this place, whether
   * the account exists, and records the appointment in the audit log.
   */
  function appointOfficial(request: Request): Promise<Response> {
    return authenticated(request, appointOfficialSchema, async (api, input) => {
      const result = await api.post<ApiResponse<AppointmentResult>>('/admin/officials', input);
      return { status: 201, body: { data: result.data } };
    });
  }

  /** POST /session/role-assignments/:id/revoke `{ reason }` → 200 `{ data }`. */
  function revokeRole(request: Request, assignmentId: string): Promise<Response> {
    if (!UUID.test(assignmentId)) {
      return Promise.resolve(errorResponse(404, { code: ErrorCode.NOT_FOUND, message: 'Not found' }));
    }
    return authenticated(request, revokeRoleSchema, async (api, input) => {
      const result = await api.post<ApiResponse<unknown>>(
        `/admin/role-assignments/${assignmentId}/revoke`,
        input,
      );
      return { status: 200, body: { data: result.data } };
    });
  }

  /**
   * /session/geography/<level>[/<id>] → /admin/geography/<level>[/<id>] (Geographic Management).
   * Only the five levels, an optional record id, GET (list or details), POST (create, no id) and
   * PATCH (edit, with id); list queries keep only the known filters. Bodies must be JSON objects; the
   * API validates every field, the caller's scope and uniqueness, and audits each change.
   */
  function adminGeography(request: Request, segments: readonly string[]): Promise<Response> {
    const [level, id, ...rest] = segments;
    const method = request.method.toUpperCase();
    const known =
      rest.length === 0 &&
      level !== undefined &&
      (GEOGRAPHY_LEVELS as readonly string[]).includes(level) &&
      (id === undefined || UUID.test(id));
    const allowed =
      method === 'GET' || (method === 'POST' && id === undefined) || (method === 'PATCH' && id !== undefined);
    if (!known || !allowed) {
      return Promise.resolve(errorResponse(404, { code: ErrorCode.NOT_FOUND, message: 'Not found' }));
    }
    const path = `/admin/geography/${level}${id ? `/${id}` : ''}`;
    if (method === 'GET') {
      const query = pickQuery(request.url, GEOGRAPHY_QUERY);
      return authenticated(request, null, async (api) => ({
        status: 200,
        body: await api.get<unknown>(path, id ? undefined : { query }),
      }));
    }
    return authenticated(request, jsonObjectSchema, async (api, body) => {
      const result =
        method === 'POST'
          ? await api.post<ApiResponse<unknown>>(path, body)
          : await api.patch<ApiResponse<unknown>>(path, body);
      return { status: method === 'POST' ? 201 : 200, body: { data: result.data } };
    });
  }

  /**
   * /session/departments[...] → Department Management (/admin/departments):
   *   GET  /                 list (search, status, level, stateId, page, pageSize)
   *   POST /                 add
   *   GET  /options          active, confirmed departments for a place (/admin/department-options)
   *   GET  /<id>             details;  PATCH /<id> edit, move (with reason) or (de)activate
   *   GET  /<id>/history     changes, newest first
   *   GET | PUT | DELETE /<id>/logo   the logo (PUT: multipart, one `image` file)
   * Anything else is 404. The API checks departments.manage and its scope on every request.
   */
  async function adminDepartments(request: Request, segments: readonly string[]): Promise<Response> {
    const method = request.method.toUpperCase();
    const [first, sub, ...rest] = segments;
    const notFound = () => errorResponse(404, { code: ErrorCode.NOT_FOUND, message: 'Not found' });
    if (rest.length > 0) return notFound();

    if (first === undefined) {
      if (method === 'GET') {
        const query = pickQuery(request.url, DEPARTMENT_QUERY);
        return authenticated(request, null, async (api) => ({
          status: 200,
          body: await api.get<unknown>('/admin/departments', { query }),
        }));
      }
      if (method === 'POST') {
        return authenticated(request, jsonObjectSchema, async (api, body) => ({
          status: 201,
          body: { data: (await api.post<ApiResponse<unknown>>('/admin/departments', body)).data },
        }));
      }
      return notFound();
    }
    if (first === 'options' && sub === undefined && method === 'GET') {
      const query = pickQuery(request.url, DEPARTMENT_OPTIONS_QUERY);
      return authenticated(request, null, async (api) => ({
        status: 200,
        body: { data: (await api.get<ApiResponse<unknown>>('/admin/department-options', { query })).data },
      }));
    }
    if (!UUID.test(first)) return notFound();
    const path = `/admin/departments/${first}`;

    if (sub === undefined) {
      if (method === 'GET') {
        return authenticated(request, null, async (api) => ({
          status: 200,
          body: { data: (await api.get<ApiResponse<unknown>>(path)).data },
        }));
      }
      if (method === 'PATCH') {
        return authenticated(request, jsonObjectSchema, async (api, body) => ({
          status: 200,
          body: { data: (await api.patch<ApiResponse<unknown>>(path, body)).data },
        }));
      }
      return notFound();
    }
    if (sub === 'history' && method === 'GET') {
      return authenticated(request, null, async (api) => ({
        status: 200,
        body: { data: (await api.get<ApiResponse<unknown>>(`${path}/history`)).data },
      }));
    }
    if (sub === 'logo') {
      if (method === 'GET') return privateImage(request, `${path}/logo`, 'department-logo.webp');
      if (method === 'DELETE') {
        return authenticated(request, null, async (api) => ({
          status: 200,
          body: { data: (await api.delete<ApiResponse<unknown>>(`${path}/logo`)).data },
        }));
      }
      if (method === 'PUT') {
        const read = await readOneImage(request, 'image', 'image');
        if ('refused' in read) return read.refused;
        const outgoing = new FormData();
        outgoing.append('image', read.image, 'image');
        return withSession(request, async (api, setCookies) => {
          const result = await api.put<ApiResponse<unknown>>(`${path}/logo`, undefined, { form: outgoing });
          return respond(200, { data: result.data }, setCookies);
        });
      }
    }
    return notFound();
  }

  /**
   * /session/officer-types[/<id>] → /admin/officer-types: GET (list; `status`), POST (add), PATCH
   * /<id> (edit, (de)activate). Anything else is 404. The API checks the permission and scope.
   */
  function adminOfficerTypes(request: Request, segments: readonly string[]): Promise<Response> {
    const method = request.method.toUpperCase();
    const [id, ...rest] = segments;
    const notFound = () =>
      Promise.resolve(errorResponse(404, { code: ErrorCode.NOT_FOUND, message: 'Not found' }));
    if (rest.length > 0) return notFound();
    if (id === undefined && method === 'GET') {
      const query = pickQuery(request.url, ['status']);
      return authenticated(request, null, async (api) => ({
        status: 200,
        body: { data: (await api.get<ApiResponse<unknown>>('/admin/officer-types', { query })).data },
      }));
    }
    if (id === undefined && method === 'POST') {
      return authenticated(request, jsonObjectSchema, async (api, body) => ({
        status: 201,
        body: { data: (await api.post<ApiResponse<unknown>>('/admin/officer-types', body)).data },
      }));
    }
    if (id !== undefined && UUID.test(id) && method === 'PATCH') {
      return authenticated(request, jsonObjectSchema, async (api, body) => ({
        status: 200,
        body: { data: (await api.patch<ApiResponse<unknown>>(`/admin/officer-types/${id}`, body)).data },
      }));
    }
    return notFound();
  }

  /**
   * /session/officers[...] → Department officers (/admin/officers):
   *   GET  /                     list (search, status, department, type, place filters; paginated)
   *   POST /                     add a profile (never creates a sign-in account)
   *   GET  /<id>                 details;  PATCH /<id> edit profile, type, designation, status
   *   POST /<id>/transfer        transfer (with a reason);  GET /<id>/history
   *   GET | PUT | DELETE /<id>/photo   the photo (PUT: multipart, one `image` file)
   *   POST /<id>/account         give sign-in access;  POST /<id>/account/remove  remove it
   * Anything else is 404. The API checks departments.manage (and roles.assign for access).
   */
  async function adminOfficers(request: Request, segments: readonly string[]): Promise<Response> {
    const method = request.method.toUpperCase();
    const [id, sub, last, ...rest] = segments;
    const notFound = () => errorResponse(404, { code: ErrorCode.NOT_FOUND, message: 'Not found' });
    if (rest.length > 0) return notFound();
    const json = (status: number, apiMethod: 'post' | 'patch', path: string) =>
      authenticated(request, jsonObjectSchema, async (api, body) => ({
        status,
        body: { data: (await api[apiMethod]<ApiResponse<unknown>>(path, body)).data },
      }));
    const read = (path: string) =>
      authenticated(request, null, async (api) => ({
        status: 200,
        body: { data: (await api.get<ApiResponse<unknown>>(path)).data },
      }));

    if (id === undefined) {
      if (method === 'GET') {
        const query = pickQuery(request.url, OFFICER_QUERY);
        return authenticated(request, null, async (api) => ({
          status: 200,
          body: await api.get<unknown>('/admin/officers', { query }),
        }));
      }
      return method === 'POST' ? json(201, 'post', '/admin/officers') : notFound();
    }
    if (!UUID.test(id)) return notFound();
    const path = `/admin/officers/${id}`;
    if (sub === undefined) {
      if (method === 'GET') return read(path);
      return method === 'PATCH' ? json(200, 'patch', path) : notFound();
    }
    if (last === undefined) {
      if (sub === 'transfer' && method === 'POST') return json(200, 'post', `${path}/transfer`);
      if (sub === 'history' && method === 'GET') return read(`${path}/history`);
      if (sub === 'account' && method === 'POST') return json(201, 'post', `${path}/account`);
      if (sub === 'photo') {
        if (method === 'GET') return privateImage(request, `${path}/photo`, 'officer-photo.webp');
        if (method === 'DELETE') {
          return authenticated(request, null, async (api) => ({
            status: 200,
            body: { data: (await api.delete<ApiResponse<unknown>>(`${path}/photo`)).data },
          }));
        }
        if (method === 'PUT') {
          const image = await readOneImage(request, 'image', 'image');
          if ('refused' in image) return image.refused;
          const outgoing = new FormData();
          outgoing.append('image', image.image, 'image');
          return withSession(request, async (api, setCookies) => {
            const result = await api.put<ApiResponse<unknown>>(`${path}/photo`, undefined, {
              form: outgoing,
            });
            return respond(200, { data: result.data }, setCookies);
          });
        }
      }
      return notFound();
    }
    if (sub === 'account' && last === 'remove' && method === 'POST') {
      return json(200, 'post', `${path}/account/remove`);
    }
    return notFound();
  }

  /**
   * Reads a same-origin multipart body holding exactly one image file named `field` (capped while
   * it is read). Returns the bytes as a Blob, or the response refusing the request.
   */
  async function readOneImage(
    request: Request,
    field: string,
    label: string,
  ): Promise<{ image: Blob } | { refused: Response }> {
    const refused = refuseCrossSite(request, false);
    if (refused) return { refused };
    const type = request.headers.get('content-type') ?? '';
    if (type.split(';')[0]?.trim().toLowerCase() !== 'multipart/form-data') {
      return {
        refused: errorResponse(415, {
          code: ErrorCode.BAD_REQUEST,
          message: `Send the ${label} as multipart/form-data`,
        }),
      };
    }
    const tooLarge = () => ({
      refused: errorResponse(413, {
        code: ErrorCode.PAYLOAD_TOO_LARGE,
        message: `The ${label} is larger than 5 MB`,
      }),
    });
    if (Number(request.headers.get('content-length') ?? '0') > MAX_PHOTO_BODY_BYTES) return tooLarge();
    const body = await readCapped(request, MAX_PHOTO_BODY_BYTES);
    if (body === null) return tooLarge();
    let form: FormData;
    try {
      form = await new Response(body, { headers: { 'Content-Type': type } }).formData();
    } catch {
      return { refused: validationError() };
    }
    const entries = [...form.entries()];
    const file = entries[0]?.[1];
    if (entries.length !== 1 || entries[0]?.[0] !== field || typeof file === 'string' || !file) {
      return {
        refused: validationError([
          { code: 'custom', path: [field], message: `Attach exactly one ${label}`, input: undefined },
        ]),
      };
    }
    if (file.size > PROFILE_PHOTO.maxBytes) return tooLarge();
    if (file.size === 0) {
      return {
        refused: validationError([
          { code: 'custom', path: [field], message: 'The file is empty', input: undefined },
        ]),
      };
    }
    // The browser's file name and type are not passed on: the API reads the type from the content.
    return { image: new Blob([await file.arrayBuffer()]) };
  }

  /**
   * A private image from the API (image/webp), 304 for a matching If-None-Match. Never stored by
   * shared caches, never embeddable by other sites.
   */
  async function privateImage(request: Request, apiPath: string, fileName: string): Promise<Response> {
    const site = request.headers.get('sec-fetch-site');
    if (site === 'cross-site' || site === 'same-site') {
      return errorResponse(403, { code: ErrorCode.FORBIDDEN, message: 'Cross-site request refused' });
    }
    return withSession(request, async (api, setCookies) => {
      const etag = request.headers.get('if-none-match');
      const result = await api.getBinary(apiPath, {
        headers: etag && /^"[0-9a-f]{64}"$/.test(etag) ? { 'If-None-Match': etag } : {},
      });
      const headers = new Headers({
        'Cache-Control': 'private, no-cache',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
      });
      const tag = result.headers.get('etag');
      if (tag) headers.set('ETag', tag);
      for (const cookie of setCookies) headers.append('Set-Cookie', cookie);
      if (result.status === 304 || !result.bytes) return new Response(null, { status: 304, headers });
      headers.set('Content-Type', 'image/webp');
      headers.set('Content-Disposition', `inline; filename="${fileName}"`);
      return new Response(result.bytes, { status: 200, headers });
    });
  }

  /**
   * PUT /session/profile/photo (multipart, one `photo` file) → 200 `{ data: Profile }`.
   * Same-origin only, the body capped while it is read, then one file passed on to the API,
   * which reads the type from the content and re-encodes the image.
   */
  async function uploadProfilePhoto(request: Request): Promise<Response> {
    const read = await readOneImage(request, 'photo', 'photo');
    if ('refused' in read) return read.refused;
    const outgoing = new FormData();
    outgoing.append('photo', read.image, 'photo');
    return withSession(request, async (api, setCookies) => {
      const result = await api.put<ApiResponse<Profile>>('/citizen/me/photo', undefined, { form: outgoing });
      return respond(200, { data: result.data }, setCookies);
    });
  }

  /** DELETE /session/profile/photo → 200 `{ data: Profile }` (also when there was no photo). */
  function removeProfilePhoto(request: Request): Promise<Response> {
    return authenticated(request, null, async (api) => {
      const result = await api.delete<ApiResponse<Profile>>('/citizen/me/photo');
      return { status: 200, body: { data: result.data } };
    });
  }

  /**
   * GET /session/profile/photo → the signed-in person's photo (image/webp), 304 for a matching
   * If-None-Match, 404 when there is none. Private: never stored by shared caches, never
   * embeddable by other sites.
   */
  function profilePhoto(request: Request): Promise<Response> {
    return privateImage(request, '/citizen/me/photo', 'profile-photo.webp');
  }

  /**
   * GET /places?level=states|districts|talukas|panchayats|places&parent=<uuid>: public geography
   * for place pickers, read server-side without a session (no personal data). Only the lookups in
   * places.ts exist; this is not a pass-through to the API.
   */
  async function places(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const lookup = placeLookup(url.searchParams.get('level'), url.searchParams.get('parent'));
    if (!lookup) return errorResponse(400, { code: ErrorCode.BAD_REQUEST, message: 'Unknown place lookup' });
    const api = apiFor(request.headers, null);
    try {
      let data: unknown;
      if (lookup.paginated) {
        const items: unknown[] = [];
        for (let page = 1; page <= MAX_PLACE_PAGES; page++) {
          const result = await api.get<{ data: unknown[]; meta: { totalPages: number } }>(lookup.path, {
            anonymous: true,
            query: { page, pageSize: 100 },
          });
          items.push(...result.data);
          if (page >= result.meta.totalPages) break;
        }
        data = items;
      } else {
        data = (await api.get<ApiResponse<unknown>>(lookup.path, { anonymous: true })).data;
      }
      return respond(200, { data }, [], { 'Cache-Control': 'public, max-age=300' });
    } catch (error) {
      return isApiError(error) && error.status === 404
        ? errorResponse(404, { code: ErrorCode.NOT_FOUND, message: 'Place not found' })
        : errorResponse(503, {
            code: ErrorCode.SERVICE_UNAVAILABLE,
            message: 'Places are unavailable right now',
          });
    }
  }

  /**
   * GET /session/status → `{ data: { signedIn } }` for the page header (no token, no refresh, no
   * personal data). "Signed in" means a readable session cookie is present; the API still decides.
   */
  async function status(request: Request): Promise<Response> {
    const stored = await tokens.read(request.headers.get('cookie'));
    return respond(200, { data: { signedIn: Boolean(stored.access ?? stored.refresh) } });
  }

  /** POST /session/sign-out → 204; the cookies are cleared whatever the API answers. */
  async function signOut(request: Request): Promise<Response> {
    const refused = refuseCrossSite(request, false);
    if (refused) return refused;
    const stored = await tokens.read(request.headers.get('cookie'));
    let ended = false;
    if (stored.access) {
      try {
        await apiFor(request.headers, stored.access.token).post('/auth/sign-out');
        ended = true;
      } catch {
        // fall back to the refresh token below
      }
    }
    if (!ended && stored.refresh) {
      try {
        await apiFor(request.headers).post(
          '/auth/revoke',
          { refreshToken: stored.refresh.token },
          { anonymous: true },
        );
      } catch {
        // The cookies are removed anyway; the API session then expires on its own.
      }
    }
    return respond(204, null, tokens.clear());
  }

  /** POST /session/sign-out-everywhere → 204, or the error (cookies kept so the person can retry). */
  async function signOutEverywhere(request: Request): Promise<Response> {
    const refused = refuseCrossSite(request, false);
    if (refused) return refused;
    const state = await ensureSession(request.headers);
    if (state.status === 'busy') {
      return errorResponse(
        409,
        { code: ErrorCode.REFRESH_IN_PROGRESS, message: 'Please try again' },
        state.setCookies,
        { 'Retry-After': '1' },
      );
    }
    if (!state.accessToken) {
      if (state.status === 'unavailable') return apiErrorResponse(null);
      return errorResponse(
        401,
        { code: ErrorCode.SESSION_INVALID, message: 'You are not signed in' },
        tokens.clear(),
      );
    }
    try {
      await apiFor(request.headers, state.accessToken).post('/auth/sign-out-everywhere');
    } catch (error) {
      return apiErrorResponse(error, state.setCookies);
    }
    return respond(204, null, tokens.clear());
  }

  return {
    /** This site's configured origin (APP_ORIGIN); use it rather than the request's Host. */
    appOrigin: config.appOrigin,
    names,
    ensureSession,
    readSession,
    proxyDecision,
    apiFor,
    requestOtp,
    verifyOtp,
    acceptConsents,
    updateProfile,
    uploadProfilePhoto,
    removeProfilePhoto,
    profilePhoto,
    findPerson,
    appointOfficial,
    adminGeography,
    adminDepartments,
    adminOfficerTypes,
    adminOfficers,
    revokeRole,
    places,
    status,
    signOut,
    signOutEverywhere,
  };
}

export type SessionBff = ReturnType<typeof createSessionBff>;
