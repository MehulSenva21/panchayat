/// <reference types="node" />
import { ErrorCode, type AccessSummary } from '@gp/types';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isStaff } from './bff';
import {
  APP_ORIGIN,
  apiError,
  cookieHeaderFrom,
  FakeApi,
  json,
  makeBff,
  post,
  setCookiesOf,
  signInResult,
  T0,
  tokens,
} from './test-support';

const STAFF: AccessSummary = {
  roles: [{ role: 'TALATI', scope: { level: 'PANCHAYAT', id: 'gp-1' } }],
  permissions: {
    'citizen.profile': [{ level: 'SELF', id: null }],
    'finance.read': [{ level: 'PANCHAYAT', id: 'gp-1' }],
  },
  session: { authMethod: 'STAFF_OTP' },
};
const CITIZEN: AccessSummary = {
  roles: [],
  permissions: { 'citizen.profile': [{ level: 'SELF', id: null }] },
  session: { authMethod: 'OTP_SMS' },
};

/** Signs in through the BFF and returns the Cookie header the browser would then send. */
async function signedInCookies(api: FakeApi, bff: ReturnType<typeof makeBff>): Promise<string> {
  api.on('POST /auth/otp/verify', () => json(200, { data: signInResult() }));
  const res = await bff.verifyOtp(post('/session/otp/verify', { phone: '+919876543210', code: '123456' }));
  assert.equal(res.status, 200);
  return cookieHeaderFrom(setCookiesOf(res));
}

function browserHeaders(cookie: string, extra: Record<string, string> = {}): Headers {
  return new Headers({ cookie, 'user-agent': 'TestBrowser/1.0', 'x-forwarded-for': '203.0.113.9', ...extra });
}

describe('OTP sign-in', () => {
  it('forwards the request with the browser identity and language, returning no tokens', async () => {
    const api = new FakeApi().on('POST /auth/otp/request', () =>
      json(202, { data: { expiresIn: 300, resendAfter: 30 } }),
    );
    const bff = makeBff(api, { languageCookie: 'gp_lang' });
    const res = await bff.requestOtp(
      post(
        '/session/otp/request',
        { phone: '98765 43210' },
        { Cookie: 'gp_lang=en', 'Accept-Language': 'gu' },
      ),
    );
    assert.equal(res.status, 202);
    assert.deepEqual(await res.json(), { data: { expiresIn: 300, resendAfter: 30 } });
    const [call] = api.calls;
    assert.equal(call?.headers.get('x-forwarded-for'), '203.0.113.9');
    assert.equal(call?.headers.get('user-agent'), 'TestBrowser/1.0');
    assert.equal(call?.headers.get('accept-language'), 'en');
    assert.equal(call?.headers.get('authorization'), null);
    assert.equal(call?.headers.get('cookie'), null);
  });

  it('keeps tokens in sealed HttpOnly cookies and out of the body', async () => {
    const issued = signInResult({ isNewUser: true });
    const api = new FakeApi().on('POST /auth/otp/verify', () => json(200, { data: issued }));
    const res = await makeBff(api).verifyOtp(
      post('/session/otp/verify', { phone: '+919876543210', code: '123456', returnTo: '/finance?y=1' }),
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const text = await res.text();
    assert.ok(!text.includes(issued.accessToken) && !text.includes(issued.refreshToken));
    assert.deepEqual(JSON.parse(text), {
      data: { isNewUser: true, user: issued.user, returnTo: '/finance?y=1' },
    });
    const cookies = setCookiesOf(res);
    assert.equal(cookies.length, 2);
    for (const cookie of cookies) {
      assert.match(cookie, /HttpOnly; SameSite=Strict; Secure$/);
      assert.ok(!cookie.includes(issued.accessToken) && !cookie.includes(issued.refreshToken));
    }
    assert.deepEqual((api.calls[0]?.body as { device: unknown }).device, { platform: 'WEB' });
  });

  it('never redirects off-site after sign-in', async () => {
    const api = new FakeApi().on('POST /auth/otp/verify', () => json(200, { data: signInResult() }));
    const res = await makeBff(api).verifyOtp(
      post('/session/otp/verify', { phone: '+919876543210', code: '123456', returnTo: '//evil.test/x' }),
    );
    assert.equal(((await res.json()) as { data: { returnTo: string } }).data.returnTo, '/');
  });

  it('passes CONSENT_REQUIRED on with its details and sets no cookies', async () => {
    const required = [{ purpose: 'TERMS_OF_SERVICE', version: '2.0' }];
    const api = new FakeApi().on('POST /auth/otp/verify', () =>
      apiError(400, ErrorCode.CONSENT_REQUIRED, { required }),
    );
    const res = await makeBff(api).verifyOtp(
      post('/session/otp/verify', { phone: '+919876543210', code: '123456' }),
    );
    assert.equal(res.status, 400);
    assert.deepEqual(((await res.json()) as { error: { details: unknown } }).error.details, { required });
    assert.deepEqual(setCookiesOf(res), []);
  });

  it('passes rate limits on with Retry-After', async () => {
    const api = new FakeApi().on('POST /auth/otp/request', () =>
      apiError(429, ErrorCode.RATE_LIMITED, { retryAfterSeconds: 30 }, { 'Retry-After': '30' }),
    );
    const res = await makeBff(api).requestOtp(post('/session/otp/request', { phone: '+919876543210' }));
    assert.equal(res.status, 429);
    assert.equal(res.headers.get('retry-after'), '30');
  });

  it('validates the body before calling the API', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    for (const body of [{ phone: '+91', code: '123456' }, { phone: '+919876543210', code: '12ab56' }, 'x']) {
      const res = await bff.verifyOtp(post('/session/otp/verify', body));
      assert.equal(res.status, 400);
    }
    const huge = await bff.requestOtp(post('/session/otp/request', { phone: '1'.repeat(10_000) }));
    assert.equal(huge.status, 400);
    assert.equal(api.calls.length, 0);
  });

  it('answers 503 when the API cannot be reached', async () => {
    const api = new FakeApi();
    const bff = makeBff(api, { fetch: () => Promise.reject(new TypeError('fetch failed')) });
    const res = await bff.requestOtp(post('/session/otp/request', { phone: '+919876543210' }));
    assert.equal(res.status, 503);
  });
});

describe('admin sign-in (staff only, never registers)', () => {
  const staffResult = (consentsRequired: unknown[] = []) => {
    const { isNewUser: _new, ...rest } = signInResult();
    return { ...rest, consentsRequired };
  };

  it('signs officials in through the staff endpoint, without consents', async () => {
    const api = new FakeApi().on('POST /auth/staff/otp/verify', () => json(200, { data: staffResult() }));
    const res = await makeBff(api, { staffOnly: true }).verifyOtp(
      post('/session/otp/verify', { phone: '+919876543210', code: '123456' }),
    );
    assert.equal(res.status, 200);
    assert.equal(setCookiesOf(res).length, 2);
    assert.equal(api.called('POST /auth/otp/verify').length, 0, 'the registering endpoint is never used');
    assert.deepEqual(api.calls[0]?.body, {
      phone: '+919876543210',
      code: '123456',
      device: { platform: 'WEB' },
    });
    const data = ((await res.json()) as { data: Record<string, unknown> }).data;
    assert.deepEqual(data.consentsRequired, []);
    assert.equal('isNewUser' in data, false);
  });

  it('passes on the documents an official still has to accept', async () => {
    const owed = [{ purpose: 'TERMS_OF_SERVICE', version: '2.0' }];
    const api = new FakeApi().on('POST /auth/staff/otp/verify', () => json(200, { data: staffResult(owed) }));
    const res = await makeBff(api, { staffOnly: true }).verifyOtp(
      post('/session/otp/verify', { phone: '+919876543210', code: '123456' }),
    );
    assert.deepEqual(
      ((await res.json()) as { data: { consentsRequired: unknown } }).data.consentsRequired,
      owed,
    );
  });

  it('passes NO_ADMIN_ACCESS on and sets no cookies', async () => {
    const api = new FakeApi().on('POST /auth/staff/otp/verify', () =>
      apiError(403, ErrorCode.NO_ADMIN_ACCESS),
    );
    const res = await makeBff(api, { staffOnly: true }).verifyOtp(
      post('/session/otp/verify', { phone: '+919876543210', code: '123456' }),
    );
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'NO_ADMIN_ACCESS');
    assert.deepEqual(setCookiesOf(res), []);
  });

  it('refuses consents in an admin sign-in before calling the API', async () => {
    const api = new FakeApi();
    const res = await makeBff(api, { staffOnly: true }).verifyOtp(
      post('/session/otp/verify', {
        phone: '+919876543210',
        code: '123456',
        consents: [{ purpose: 'TERMS_OF_SERVICE', version: '1.0', granted: true }],
      }),
    );
    assert.equal(res.status, 400);
    assert.equal(api.calls.length, 0);
  });

  it('accepts owed documents as the signed-in official', async () => {
    const api = new FakeApi()
      .on('POST /auth/staff/otp/verify', () => json(200, { data: staffResult() }))
      .on('POST /citizen/me/consents', () => json(201, { data: {} }));
    const bff = makeBff(api, { staffOnly: true });
    const signedIn = await bff.verifyOtp(
      post('/session/otp/verify', { phone: '+919876543210', code: '123456' }),
    );
    const cookie = cookieHeaderFrom(setCookiesOf(signedIn));
    const consents = [{ purpose: 'TERMS_OF_SERVICE', version: '2.0', granted: true }];
    const res = await bff.acceptConsents(post('/session/consents', { consents }, { Cookie: cookie }));
    assert.equal(res.status, 204);
    const [call] = api.called('POST /citizen/me/consents');
    assert.deepEqual(call?.body, consents[0]);
    assert.match(call?.headers.get('authorization') ?? '', /^Bearer access-/);
  });

  it('refuses withdrawals, empty lists and anonymous callers', async () => {
    const api = new FakeApi();
    const bff = makeBff(api, { staffOnly: true });
    const withdraw = await bff.acceptConsents(
      post('/session/consents', {
        consents: [{ purpose: 'PRIVACY_POLICY', version: '1.0', granted: false }],
      }),
    );
    assert.equal(withdraw.status, 400);
    assert.equal((await bff.acceptConsents(post('/session/consents', { consents: [] }))).status, 400);
    const anonymous = await bff.acceptConsents(
      post('/session/consents', { consents: [{ purpose: 'PRIVACY_POLICY', version: '1.0', granted: true }] }),
    );
    assert.equal(anonymous.status, 401);
    assert.equal(api.calls.length, 0);
  });
});

describe('profile update', () => {
  it('updates the profile as the signed-in person and carries refreshed cookies', async () => {
    const api = new FakeApi();
    const clock = { now: T0 };
    const bff = makeBff(api, { cookie: { prefix: 'gpp', sameSite: 'Lax', secure: true } }, clock);
    const cookie = await signedInCookies(api, bff);
    clock.now = T0 + 900_000;
    api
      .on('POST /auth/refresh', () => json(200, { data: tokens() }))
      .on('PATCH /citizen/me', (call) => json(200, { data: { id: 'user-1', ...(call.body as object) } }));
    const res = await bff.updateProfile(
      new Request(`${APP_ORIGIN}/session/profile`, {
        method: 'PATCH',
        headers: { Origin: APP_ORIGIN, 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ fullName: '  Asha Patel ' }),
      }),
    );
    assert.equal(res.status, 200);
    assert.deepEqual(api.called('PATCH /citizen/me')[0]?.body, { fullName: 'Asha Patel' });
    assert.equal(setCookiesOf(res).length, 2, 'the rotated tokens reach the browser');
  });

  it('validates before calling the API and passes API errors on', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    const patch = (body: unknown) =>
      new Request(`${APP_ORIGIN}/session/profile`, {
        method: 'PATCH',
        headers: { Origin: APP_ORIGIN, 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify(body),
      });
    assert.equal((await bff.updateProfile(patch({ email: 'not-an-email' }))).status, 400);
    assert.equal(api.called('PATCH /citizen/me').length, 0);
    api.on('PATCH /citizen/me', () =>
      apiError(400, ErrorCode.BAD_REQUEST, { field: 'home.gramPanchayatId' }),
    );
    const res = await bff.updateProfile(
      patch({ home: { gramPanchayatId: '0190a6d0-0000-7000-8000-000000000001' } }),
    );
    assert.equal(res.status, 400);
  });
});

describe('profile photo', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

  function uploadRequest(cookie: string, form: FormData, headers: Record<string, string> = {}): Request {
    return new Request(`${APP_ORIGIN}/session/profile/photo`, {
      method: 'PUT',
      headers: { Origin: APP_ORIGIN, Cookie: cookie, ...headers },
      body: form,
    });
  }
  const photoForm = (name = 'photo', bytes: Uint8Array = PNG) => {
    const form = new FormData();
    form.append(
      name,
      new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }),
      '../../secret name.png',
    );
    return form;
  };

  it('passes one photo on as the signed-in person, without the browser file name', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    api.on('PUT /citizen/me/photo', () => json(200, { data: { id: 'user-1', photo: { updatedAt: 'now' } } }));
    const res = await bff.uploadProfilePhoto(uploadRequest(cookie, photoForm()));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { data: { id: 'user-1', photo: { updatedAt: 'now' } } });
    const [call] = api.called('PUT /citizen/me/photo');
    assert.match(call?.headers.get('authorization') ?? '', /^Bearer /);
    assert.ok(call?.raw instanceof FormData);
    const sent = call.raw.get('photo') as File;
    assert.equal(sent.name, 'photo');
    assert.deepEqual(new Uint8Array(await sent.arrayBuffer()), PNG);
  });

  it('refuses cross-site uploads, other bodies, extra fields and oversized files before calling the API', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    const before = api.calls.length;

    const crossSite = await bff.uploadProfilePhoto(
      uploadRequest(cookie, photoForm(), { Origin: 'https://evil.example' }),
    );
    assert.equal(crossSite.status, 403);

    const asJson = await bff.uploadProfilePhoto(
      new Request(`${APP_ORIGIN}/session/profile/photo`, {
        method: 'PUT',
        headers: { Origin: APP_ORIGIN, Cookie: cookie, 'Content-Type': 'application/json' },
        body: '{"photo":"x"}',
      }),
    );
    assert.equal(asJson.status, 415);

    assert.equal((await bff.uploadProfilePhoto(uploadRequest(cookie, photoForm('avatar')))).status, 400);
    const two = photoForm();
    two.append('photo', new Blob([PNG]), 'b.png');
    assert.equal((await bff.uploadProfilePhoto(uploadRequest(cookie, two))).status, 400);
    assert.equal(
      (await bff.uploadProfilePhoto(uploadRequest(cookie, photoForm('photo', new Uint8Array())))).status,
      400,
    );

    const big = await bff.uploadProfilePhoto(
      uploadRequest(cookie, photoForm('photo', new Uint8Array(5 * 1024 * 1024 + 1))),
    );
    assert.equal(big.status, 413);
    assert.equal(((await big.json()) as { error: { code: string } }).error.code, ErrorCode.PAYLOAD_TOO_LARGE);
    const declared = await bff.uploadProfilePhoto(
      new Request(`${APP_ORIGIN}/session/profile/photo`, {
        method: 'PUT',
        headers: {
          Origin: APP_ORIGIN,
          Cookie: cookie,
          'Content-Type': 'multipart/form-data; boundary=x',
          'Content-Length': String(50 * 1024 * 1024),
        },
        body: '--x--',
      }),
    );
    assert.equal(declared.status, 413);
    assert.equal(api.calls.length, before, 'nothing reached the API');
  });

  it('needs a session', async () => {
    const api = new FakeApi();
    const res = await makeBff(api).uploadProfilePhoto(uploadRequest('', photoForm()));
    assert.equal(res.status, 401);
    assert.equal(api.calls.length, 0);
  });

  it('passes API refusals on (type, size, unavailable)', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    api.on('PUT /citizen/me/photo', () => apiError(415, 'FILE_TYPE_NOT_ALLOWED'));
    const res = await bff.uploadProfilePhoto(uploadRequest(cookie, photoForm()));
    assert.equal(res.status, 415);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'FILE_TYPE_NOT_ALLOWED');
  });

  it('serves the photo privately, with its ETag and 304, and never to other sites', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    const etag = `"${'a'.repeat(64)}"`;
    api.on('GET /citizen/me/photo', (call) =>
      call.headers.get('if-none-match') === etag
        ? new Response(null, { status: 304, headers: { ETag: etag } })
        : new Response(PNG, { status: 200, headers: { 'Content-Type': 'image/webp', ETag: etag } }),
    );
    const get = (headers: Record<string, string> = {}) =>
      bff.profilePhoto(
        new Request(`${APP_ORIGIN}/session/profile/photo`, { headers: { Cookie: cookie, ...headers } }),
      );

    const res = await get({ 'Sec-Fetch-Site': 'same-origin' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/webp');
    assert.equal(res.headers.get('cache-control'), 'private, no-cache');
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(res.headers.get('etag'), etag);
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), PNG);

    assert.equal((await get({ 'If-None-Match': etag })).status, 304);
    // A malformed validator is not passed on.
    assert.equal((await get({ 'If-None-Match': '"x", *' })).status, 200);
    const calls = api.called('GET /citizen/me/photo').length;
    assert.equal((await get({ 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal(api.called('GET /citizen/me/photo').length, calls);
  });

  it('passes 404 on when there is no photo, and removes the photo as the signed-in person', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    api
      .on('GET /citizen/me/photo', () => apiError(404, 'NOT_FOUND'))
      .on('DELETE /citizen/me/photo', () => json(200, { data: { id: 'user-1', photo: null } }));
    const missing = await bff.profilePhoto(
      new Request(`${APP_ORIGIN}/session/profile/photo`, { headers: { Cookie: cookie } }),
    );
    assert.equal(missing.status, 404);
    const removed = await bff.removeProfilePhoto(
      new Request(`${APP_ORIGIN}/session/profile/photo`, {
        method: 'DELETE',
        headers: { Origin: APP_ORIGIN, Cookie: cookie },
      }),
    );
    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), { data: { id: 'user-1', photo: null } });
    const crossSite = await bff.removeProfilePhoto(
      new Request(`${APP_ORIGIN}/session/profile/photo`, {
        method: 'DELETE',
        headers: { Origin: 'https://evil.example', Cookie: cookie },
      }),
    );
    assert.equal(crossSite.status, 403);
  });
});

describe('session refresh', () => {
  it('uses a live access token without calling the API', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    const state = await bff.ensureSession(browserHeaders(cookie));
    assert.equal(state.status, 'active');
    assert.match(state.accessToken ?? '', /^access-/);
    assert.deepEqual(state.setCookies, []);
    assert.equal(api.called('POST /auth/refresh').length, 0);
  });

  it('refreshes an expired access token and returns cookies the response must carry', async () => {
    const api = new FakeApi();
    const clock = { now: T0 };
    const bff = makeBff(api, {}, clock);
    const cookie = await signedInCookies(api, bff);
    clock.now = T0 + 900_000;
    const next = tokens();
    api.on('POST /auth/refresh', () => json(200, { data: next }));
    const state = await bff.ensureSession(browserHeaders(cookie));
    assert.equal(state.status, 'refreshed');
    assert.equal(state.accessToken, next.accessToken);
    assert.equal(state.setCookies.length, 2);
    const [call] = api.called('POST /auth/refresh');
    assert.equal(call?.headers.get('x-forwarded-for'), '203.0.113.9');
    assert.equal(call?.headers.get('user-agent'), 'TestBrowser/1.0');
  });

  it('parallel requests of one browser share one refresh', async () => {
    const api = new FakeApi();
    const clock = { now: T0 };
    const bff = makeBff(api, {}, clock);
    const cookie = await signedInCookies(api, bff);
    clock.now = T0 + 900_000;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const next = tokens();
    api.on('POST /auth/refresh', async () => {
      await gate;
      return json(200, { data: next });
    });
    const pending = Promise.all([1, 2, 3, 4].map(() => bff.ensureSession(browserHeaders(cookie))));
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    const states = await pending;
    assert.equal(api.called('POST /auth/refresh').length, 1);
    assert.ok(states.every((s) => s.accessToken === next.accessToken && s.setCookies.length === 2));
  });

  it('coordinates by the token alone: the same cookie from another network still shares one call', async () => {
    const api = new FakeApi();
    const clock = { now: T0 };
    const bff = makeBff(api, {}, clock);
    const cookie = await signedInCookies(api, bff);
    clock.now = T0 + 900_000;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    api.on('POST /auth/refresh', async () => {
      await gate;
      return json(200, { data: tokens() });
    });
    const pending = Promise.all([
      bff.ensureSession(browserHeaders(cookie)),
      bff.ensureSession(
        browserHeaders(cookie, { 'x-forwarded-for': '198.51.100.7', 'user-agent': 'Other/2' }),
      ),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    const [a, b] = await pending;
    assert.equal(api.called('POST /auth/refresh').length, 1);
    assert.equal(a.accessToken, b.accessToken);
  });

  it('never joins different tokens', async () => {
    const api = new FakeApi();
    const clock = { now: T0 };
    const bff = makeBff(api, {}, clock);
    const first = await signedInCookies(api, bff);
    const second = await signedInCookies(api, bff);
    clock.now = T0 + 900_000;
    api.on('POST /auth/refresh', async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return json(200, { data: tokens() });
    });
    await Promise.all([bff.ensureSession(browserHeaders(first)), bff.ensureSession(browserHeaders(second))]);
    assert.equal(api.called('POST /auth/refresh').length, 2);
  });

  it('keeps nothing after a refresh settles: a later identical request reaches the API', async () => {
    const api = new FakeApi();
    const clock = { now: T0 };
    const bff = makeBff(api, {}, clock);
    const cookie = await signedInCookies(api, bff);
    clock.now = T0 + 900_000;
    api.on('POST /auth/refresh', () => json(200, { data: tokens() }));
    await bff.ensureSession(browserHeaders(cookie));
    api.on('POST /auth/refresh', () => apiError(401, ErrorCode.REFRESH_TOKEN_REUSED));
    const replay = await bff.ensureSession(browserHeaders(cookie));
    assert.equal(replay.status, 'ended');
    assert.equal(api.called('POST /auth/refresh').length, 2);
  });

  it('maps API answers: 409 busy (cookies kept), 503 unavailable (cookies kept), suspended ended', async () => {
    const cases = [
      { answer: () => apiError(409, ErrorCode.REFRESH_IN_PROGRESS), status: 'busy', cleared: false },
      { answer: () => apiError(503, ErrorCode.SERVICE_UNAVAILABLE), status: 'unavailable', cleared: false },
      { answer: () => apiError(403, ErrorCode.ACCOUNT_SUSPENDED), status: 'ended', cleared: true },
      { answer: () => apiError(401, ErrorCode.SESSION_INVALID), status: 'ended', cleared: true },
    ];
    for (const c of cases) {
      const api = new FakeApi();
      const clock = { now: T0 };
      const bff = makeBff(api, {}, clock);
      const cookie = await signedInCookies(api, bff);
      clock.now = T0 + 900_000;
      api.on('POST /auth/refresh', c.answer);
      const state = await bff.ensureSession(browserHeaders(cookie));
      assert.equal(state.status, c.status);
      assert.equal(state.setCookies.length > 0, c.cleared, c.status);
    }
  });

  it('treats forged cookies as signed out and clears them, without calling the API', async () => {
    const api = new FakeApi();
    const state = await makeBff(api).ensureSession(
      browserHeaders('__Host-gpa_rt=v1.AAAAAAAAAAAAAAAAAAAAAAAAAAAA'),
    );
    assert.equal(state.status, 'anonymous');
    assert.ok(state.setCookies.length > 0);
    assert.equal(api.calls.length, 0);
  });
});

describe('proxy decision', () => {
  it('passes the refreshed access cookie to the page rendered in the same request', async () => {
    const api = new FakeApi();
    const clock = { now: T0 };
    const bff = makeBff(api, {}, clock);
    const cookie = await signedInCookies(api, bff);
    clock.now = T0 + 900_000;
    api.on('POST /auth/refresh', () => json(200, { data: tokens() }));
    const decision = await bff.proxyDecision(
      new Request(`${APP_ORIGIN}/finance`, { headers: browserHeaders(`${cookie}; gp_lang=gu`) }),
    );
    assert.equal(decision.type, 'next');
    if (decision.type !== 'next') return;
    assert.equal(decision.setCookies.length, 2);
    assert.ok(decision.requestCookie?.includes('gp_lang=gu'));
    const session = await bff.readSession(decision.requestCookie);
    assert.match(session.accessToken ?? '', /^access-/);
  });

  it('sends a navigation back once while another instance refreshes, then lets it through', async () => {
    const api = new FakeApi();
    const clock = { now: T0 };
    const bff = makeBff(api, {}, clock);
    const cookie = await signedInCookies(api, bff);
    clock.now = T0 + 900_000;
    api.on('POST /auth/refresh', () => apiError(409, ErrorCode.REFRESH_IN_PROGRESS));
    const first = await bff.proxyDecision(
      new Request(`${APP_ORIGIN}/x`, { headers: browserHeaders(cookie) }),
    );
    assert.equal(first.type, 'retry');
    const marker = cookieHeaderFrom(first.setCookies);
    const second = await bff.proxyDecision(
      new Request(`${APP_ORIGIN}/x`, { headers: browserHeaders(`${cookie}; ${marker}`) }),
    );
    assert.equal(second.type, 'next');
  });
});

describe('sign-out', () => {
  it('signs out at the API and clears the cookies', async () => {
    const api = new FakeApi().on('POST /auth/sign-out', () => new Response(null, { status: 204 }));
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    const res = await bff.signOut(post('/session/sign-out', undefined, { Cookie: cookie }));
    assert.equal(res.status, 204);
    assert.ok(setCookiesOf(res).every((c) => c.includes('Max-Age=0')));
    assert.match(api.called('POST /auth/sign-out')[0]?.headers.get('authorization') ?? '', /^Bearer /);
  });

  it('revokes with the refresh token when the access token has expired', async () => {
    const api = new FakeApi().on('POST /auth/revoke', () => new Response(null, { status: 204 }));
    const clock = { now: T0 };
    const bff = makeBff(api, {}, clock);
    const cookie = await signedInCookies(api, bff);
    clock.now = T0 + 900_000;
    const res = await bff.signOut(post('/session/sign-out', undefined, { Cookie: cookie }));
    assert.equal(res.status, 204);
    assert.match(
      (api.called('POST /auth/revoke')[0]?.body as { refreshToken: string }).refreshToken,
      /^refresh-/,
    );
    assert.equal(api.called('POST /auth/refresh').length, 0);
  });

  it('clears the cookies even when the API is down', async () => {
    const api = new FakeApi()
      .on('POST /auth/sign-out', () => apiError(503, ErrorCode.SERVICE_UNAVAILABLE))
      .on('POST /auth/revoke', () => apiError(503, ErrorCode.SERVICE_UNAVAILABLE));
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    const res = await bff.signOut(post('/session/sign-out', undefined, { Cookie: cookie }));
    assert.equal(res.status, 204);
    assert.equal(setCookiesOf(res).length, 3);
  });

  it('signs out everywhere, refreshing first if needed and keeping new cookies on failure', async () => {
    const api = new FakeApi();
    const clock = { now: T0 };
    const bff = makeBff(api, {}, clock);
    const cookie = await signedInCookies(api, bff);
    clock.now = T0 + 900_000;
    api
      .on('POST /auth/refresh', () => json(200, { data: tokens() }))
      .on('POST /auth/sign-out-everywhere', () => apiError(503, ErrorCode.SERVICE_UNAVAILABLE));
    const failed = await bff.signOutEverywhere(
      post('/session/sign-out-everywhere', undefined, { Cookie: cookie }),
    );
    assert.equal(failed.status, 503);
    const kept = setCookiesOf(failed);
    assert.equal(kept.length, 2, 'the rotated tokens must reach the browser');
    assert.ok(kept.every((c) => !c.includes('Max-Age=0')));

    api.on('POST /auth/sign-out-everywhere', () => new Response(null, { status: 204 }));
    const done = await bff.signOutEverywhere(
      post('/session/sign-out-everywhere', undefined, { Cookie: cookieHeaderFrom(kept) }),
    );
    assert.equal(done.status, 204);
    assert.ok(setCookiesOf(done).every((c) => c.includes('Max-Age=0')));
  });
});

describe('cross-site requests', () => {
  it('refuses session endpoints from another origin, before any API call', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const evil = { Origin: 'https://evil.test' };
    const responses = await Promise.all([
      bff.requestOtp(post('/session/otp/request', { phone: '+919876543210' }, evil)),
      bff.verifyOtp(post('/session/otp/verify', { phone: '+919876543210', code: '123456' }, evil)),
      bff.signOut(post('/session/sign-out', undefined, evil)),
      bff.signOutEverywhere(post('/session/sign-out-everywhere', undefined, evil)),
    ]);
    assert.deepEqual(
      responses.map((r) => r.status),
      [403, 403, 403, 403],
    );
    assert.equal(api.calls.length, 0);
  });

  it('refuses a form post (non-JSON body)', async () => {
    const api = new FakeApi();
    const res = await makeBff(api).requestOtp(
      post('/session/otp/request', undefined, { 'Content-Type': 'application/x-www-form-urlencoded' }),
    );
    assert.equal(res.status, 415);
    assert.equal(api.calls.length, 0);
  });
});

describe('session status', () => {
  it('reports whether a readable session cookie is present, and nothing else', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const anonymous = await bff.status(new Request(`${APP_ORIGIN}/session/status`));
    assert.deepEqual(await anonymous.json(), { data: { signedIn: false } });
    const cookie = await signedInCookies(api, bff);
    const signedIn = await bff.status(new Request(`${APP_ORIGIN}/session/status`, { headers: { cookie } }));
    const text = await signedIn.text();
    assert.deepEqual(JSON.parse(text), { data: { signedIn: true } });
    assert.ok(!text.includes('access-') && !text.includes('refresh-'));
    assert.equal(signedIn.headers.get('cache-control'), 'no-store');
    const forged = await bff.status(
      new Request(`${APP_ORIGIN}/session/status`, { headers: { cookie: '__Host-gpa_rt=v1.AAAA' } }),
    );
    assert.deepEqual(await forged.json(), { data: { signedIn: false } });
  });
});

describe('isStaff', () => {
  it('is true only with a permission above SELF scope', () => {
    assert.equal(isStaff(STAFF), true);
    assert.equal(isStaff(CITIZEN), false);
    assert.equal(isStaff({ roles: [], permissions: {}, session: { authMethod: 'STAFF_OTP' } }), false);
  });
});

describe('users & roles', () => {
  const PERSON = '0190a6d0-0000-7000-8000-0000000000aa';
  const ASSIGNMENT = '0190a6d0-0000-7000-8000-0000000000bb';
  const postJson = (path: string, cookie: string, body: unknown, origin = APP_ORIGIN) =>
    new Request(`${APP_ORIGIN}${path}`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify(body),
    });

  it("finds a person with the number in the API query, never in this site's URL", async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    api.on('GET /admin/users', () => json(200, { data: { id: PERSON, roleAssignments: [] } }));
    const res = await bff.findPerson(postJson('/session/people/find', cookie, { phone: ' 98765 43210 ' }));
    assert.equal(res.status, 200);
    assert.equal(api.called('GET /admin/users')[0]?.query.get('phone'), '98765 43210');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');

    api.on('GET /admin/users', () => apiError(404, ErrorCode.NOT_FOUND));
    assert.equal(
      (await bff.findPerson(postJson('/session/people/find', cookie, { phone: '9876543211' }))).status,
      404,
    );
    assert.equal(
      (await bff.findPerson(postJson('/session/people/find', cookie, { phone: 'nobody' }))).status,
      400,
    );
    const crossSite = postJson(
      '/session/people/find',
      cookie,
      { phone: '9876543210' },
      'https://evil.example',
    );
    assert.equal((await bff.findPerson(crossSite)).status, 403);
    assert.equal(api.called('GET /admin/users').length, 2);
  });

  it('appoints with only the known fields, and passes refusals on', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    api.on('POST /admin/officials', (call) => json(201, { data: { echoed: call.body } }));
    const body = {
      phone: '9876543210',
      fullName: ' Meena ',
      role: 'OPERATOR',
      scopeLevel: 'PANCHAYAT',
      scopeId: PERSON,
    };
    const res = await bff.appointOfficial(postJson('/session/officials', cookie, body));
    assert.equal(res.status, 201);
    assert.deepEqual(api.called('POST /admin/officials')[0]?.body, { ...body, fullName: 'Meena' });

    const refused = [
      { ...body, role: 'VILLAGER' },
      { ...body, scopeId: undefined },
      { ...body, scopeLevel: 'NATIONAL' },
      { ...body, scopeId: 'not-a-uuid' },
    ];
    for (const b of refused) {
      const answer = await bff.appointOfficial(postJson('/session/officials', cookie, b));
      assert.equal(answer.status, 400, JSON.stringify(b));
    }
    // Unknown fields are dropped here; the API refuses them too.
    await bff.appointOfficial(
      postJson('/session/officials', cookie, { ...body, status: 'ACTIVE', userId: PERSON }),
    );
    const sent = api.called('POST /admin/officials');
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1]?.body, sent[0]?.body);

    api.on('POST /admin/officials', () => apiError(403, ErrorCode.ROLE_NOT_ASSIGNABLE));
    const no = await bff.appointOfficial(postJson('/session/officials', cookie, body));
    assert.equal(no.status, 403);
    assert.equal(
      ((await no.json()) as { error: { code: string } }).error.code,
      ErrorCode.ROLE_NOT_ASSIGNABLE,
    );
  });

  it('revokes only a well-formed assignment id, with a reason', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    api.on(`POST /admin/role-assignments/${ASSIGNMENT}/revoke`, () =>
      json(200, { data: { id: ASSIGNMENT } }),
    );
    const path = `/session/role-assignments/${ASSIGNMENT}/revoke`;
    assert.equal(
      (await bff.revokeRole(postJson(path, cookie, { reason: 'Transferred' }), ASSIGNMENT)).status,
      200,
    );
    assert.equal((await bff.revokeRole(postJson(path, cookie, { reason: 'no' }), ASSIGNMENT)).status, 400);
    assert.equal(
      (await bff.revokeRole(postJson(path, cookie, { reason: 'Transferred' }), '../users')).status,
      404,
    );
    assert.equal(api.calls.filter((c) => c.path.includes('/revoke')).length, 1);
  });

  it('needs a session', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const res = await bff.appointOfficial(
      postJson('/session/officials', '', { phone: '9876543210', role: 'OPERATOR', scopeLevel: 'NATIONAL' }),
    );
    assert.equal(res.status, 401);
    assert.equal(api.called('POST /admin/officials').length, 0);
  });
});

describe('geographic management', () => {
  const STATE = '0190a6d0-0000-7000-8000-0000000000cc';
  const call = (cookie: string, method: string, path: string, body?: unknown) =>
    new Request(`${APP_ORIGIN}/session/geography/${path}`, {
      method,
      headers: {
        Origin: APP_ORIGIN,
        Cookie: cookie,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const segments = (path: string) => path.split('?')[0]!.split('/');

  it('lists with only the known filters, and creates and edits through the admin API', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    api
      .on('GET /admin/geography/districts', () => json(200, { data: [], meta: { total: 0 } }))
      .on('POST /admin/geography/districts', (c) => json(201, { data: c.body }))
      .on(`PATCH /admin/geography/states/${STATE}`, (c) => json(200, { data: c.body }));
    const path = `districts?stateId=${STATE}&search=Mehsana&role=SUPER_ADMIN`;
    const listed = await bff.adminGeography(call(cookie, 'GET', path), segments(path));
    assert.equal(listed.status, 200);
    const query = api.called('GET /admin/geography/districts')[0]?.query;
    assert.equal(query?.get('stateId'), STATE);
    assert.equal(query?.get('search'), 'Mehsana');
    assert.equal(query?.get('role'), null);

    const created = await bff.adminGeography(
      call(cookie, 'POST', 'districts', { stateId: STATE, name: { en: 'Mehsana' } }),
      ['districts'],
    );
    assert.equal(created.status, 201);
    const edited = await bff.adminGeography(call(cookie, 'PATCH', `states/${STATE}`, { isActive: false }), [
      'states',
      STATE,
    ]);
    assert.equal(edited.status, 200);
  });

  it('refuses unknown levels, bad ids, extra segments, wrong methods, non-objects and other sites', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    for (const [method, path] of [
      ['GET', 'users'],
      ['GET', 'states/not-a-uuid'],
      ['GET', `states/${STATE}/districts`],
      ['POST', `states/${STATE}`],
      ['PATCH', 'states'],
      ['DELETE', `states/${STATE}`],
    ] as const) {
      const res = await bff.adminGeography(call(cookie, method, path), path.split('/'));
      assert.equal(res.status, 404, `${method} ${path}`);
    }
    const list = await bff.adminGeography(call(cookie, 'POST', 'states', ['x']), ['states']);
    assert.equal(list.status, 400);
    const crossSite = new Request(`${APP_ORIGIN}/session/geography/states`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', Cookie: cookie, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal((await bff.adminGeography(crossSite, ['states'])).status, 403);
    assert.equal(api.calls.filter((c) => c.path.startsWith('/admin/geography')).length, 0);
  });
});

describe('department management', () => {
  const DEPT = '0190a6d0-0000-7000-8000-0000000000dd';
  const STATE = '0190a6d0-0000-7000-8000-0000000000cc';
  const LOGO = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const call = (cookie: string, method: string, path: string, body?: unknown) =>
    new Request(`${APP_ORIGIN}/session/departments${path ? `/${path}` : ''}`, {
      method,
      headers: {
        Origin: APP_ORIGIN,
        Cookie: cookie,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const segments = (path: string) => (path ? path.split('?')[0]!.split('/') : []);

  it('lists with only the known filters, offers options, and adds, edits and reads history', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    api
      .on('GET /admin/departments', () => json(200, { data: [], meta: { total: 0 } }))
      .on('POST /admin/departments', (c) => json(201, { data: c.body }))
      .on('GET /admin/department-options', () => json(200, { data: [{ id: DEPT }] }))
      .on(`PATCH /admin/departments/${DEPT}`, (c) => json(200, { data: c.body }))
      .on(`GET /admin/departments/${DEPT}/history`, () => json(200, { data: [] }));

    const listed = await bff.adminDepartments(call(cookie, 'GET', '?search=Water&level=STATE&role=X'), []);
    assert.equal(listed.status, 200);
    const query = api.called('GET /admin/departments')[0]?.query;
    assert.equal(query?.get('search'), 'Water');
    assert.equal(query?.get('level'), 'STATE');
    assert.equal(query?.get('role'), null);

    const options = await bff.adminDepartments(call(cookie, 'GET', `options?stateId=${STATE}&x=1`), [
      'options',
    ]);
    assert.deepEqual(await options.json(), { data: [{ id: DEPT }] });
    assert.equal(api.called('GET /admin/department-options')[0]?.query.get('stateId'), STATE);
    assert.equal(api.called('GET /admin/department-options')[0]?.query.get('x'), null);

    assert.equal((await bff.adminDepartments(call(cookie, 'POST', '', { code: 'W' }), [])).status, 201);
    assert.equal(
      (await bff.adminDepartments(call(cookie, 'PATCH', DEPT, { isActive: false }), [DEPT])).status,
      200,
    );
    assert.equal(
      (await bff.adminDepartments(call(cookie, 'GET', `${DEPT}/history`), [DEPT, 'history'])).status,
      200,
    );
  });

  it('passes one logo on without the browser file name, and serves it privately', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    api
      .on(`PUT /admin/departments/${DEPT}/logo`, () => json(200, { data: { hasLogo: true } }))
      .on(
        `GET /admin/departments/${DEPT}/logo`,
        () =>
          new Response(LOGO, {
            status: 200,
            headers: { 'Content-Type': 'image/webp', ETag: `"${'a'.repeat(64)}"` },
          }),
      )
      .on(`DELETE /admin/departments/${DEPT}/logo`, () => json(200, { data: { hasLogo: false } }));
    const form = new FormData();
    form.append('image', new Blob([LOGO], { type: 'image/png' }), '../secret.png');
    const up = await bff.adminDepartments(
      new Request(`${APP_ORIGIN}/session/departments/${DEPT}/logo`, {
        method: 'PUT',
        headers: { Origin: APP_ORIGIN, Cookie: cookie },
        body: form,
      }),
      [DEPT, 'logo'],
    );
    assert.equal(up.status, 200);
    const sent = api.called(`PUT /admin/departments/${DEPT}/logo`)[0]?.raw;
    assert.ok(sent instanceof FormData);
    assert.equal((sent.get('image') as File).name, 'image');

    const wrongField = new FormData();
    wrongField.append('photo', new Blob([LOGO]), 'x.png');
    const refused = await bff.adminDepartments(
      new Request(`${APP_ORIGIN}/session/departments/${DEPT}/logo`, {
        method: 'PUT',
        headers: { Origin: APP_ORIGIN, Cookie: cookie },
        body: wrongField,
      }),
      [DEPT, 'logo'],
    );
    assert.equal(refused.status, 400);

    const got = await bff.adminDepartments(call(cookie, 'GET', `${DEPT}/logo`), [DEPT, 'logo']);
    assert.equal(got.status, 200);
    assert.equal(got.headers.get('cache-control'), 'private, no-cache');
    assert.equal(got.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.deepEqual(new Uint8Array(await got.arrayBuffer()), LOGO);
    assert.equal(
      (await bff.adminDepartments(call(cookie, 'DELETE', `${DEPT}/logo`), [DEPT, 'logo'])).status,
      200,
    );
  });

  it('refuses unknown paths, bad ids, wrong methods, non-objects and other sites', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    for (const [method, path] of [
      ['GET', 'not-a-uuid'],
      ['DELETE', ''],
      ['DELETE', DEPT],
      ['POST', DEPT],
      ['POST', 'options'],
      ['GET', `${DEPT}/officers`],
      ['POST', `${DEPT}/history`],
      ['GET', `${DEPT}/logo/extra`],
    ] as const) {
      const res = await bff.adminDepartments(call(cookie, method, path), segments(path));
      assert.equal(res.status, 404, `${method} ${path}`);
    }
    assert.equal((await bff.adminDepartments(call(cookie, 'POST', '', ['x']), [])).status, 400);
    const crossSite = new Request(`${APP_ORIGIN}/session/departments`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', Cookie: cookie, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal((await bff.adminDepartments(crossSite, [])).status, 403);
    assert.equal(api.calls.filter((c) => c.path.startsWith('/admin/depart')).length, 0);
  });
});

describe('department officers', () => {
  const OFFICER = '0190a6d0-0000-7000-8000-0000000000ee';
  const TYPE = '0190a6d0-0000-7000-8000-0000000000ef';
  const call = (cookie: string, method: string, path: string, body?: unknown, base = 'officers') =>
    new Request(`${APP_ORIGIN}/session/${base}${path ? `/${path}` : ''}`, {
      method,
      headers: {
        Origin: APP_ORIGIN,
        Cookie: cookie,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const segments = (path: string) => (path ? path.split('?')[0]!.split('/') : []);

  it('passes the officer routes on to the admin API, with only the known filters', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    api
      .on('GET /admin/officers', () => json(200, { data: [], meta: { total: 0 } }))
      .on('POST /admin/officers', (c) => json(201, { data: c.body }))
      .on(`GET /admin/officers/${OFFICER}`, () => json(200, { data: { id: OFFICER } }))
      .on(`PATCH /admin/officers/${OFFICER}`, (c) => json(200, { data: c.body }))
      .on(`POST /admin/officers/${OFFICER}/transfer`, (c) => json(200, { data: c.body }))
      .on(`GET /admin/officers/${OFFICER}/history`, () => json(200, { data: [] }))
      .on(`POST /admin/officers/${OFFICER}/account`, () => json(201, { data: { account: {} } }))
      .on(`POST /admin/officers/${OFFICER}/account/remove`, () => json(200, { data: { account: null } }))
      .on('GET /admin/officer-types', () => json(200, { data: [] }))
      .on('POST /admin/officer-types', (c) => json(201, { data: c.body }))
      .on(`PATCH /admin/officer-types/${TYPE}`, (c) => json(200, { data: c.body }));

    const listed = await bff.adminOfficers(call(cookie, 'GET', '?search=EMP&talukaId=x&userId=y'), []);
    assert.equal(listed.status, 200);
    const query = api.called('GET /admin/officers')[0]?.query;
    assert.equal(query?.get('search'), 'EMP');
    assert.equal(query?.get('talukaId'), 'x');
    assert.equal(query?.get('userId'), null);

    const steps: [string, string, unknown, number][] = [
      ['POST', '', { employeeId: 'E1' }, 201],
      ['GET', OFFICER, undefined, 200],
      ['PATCH', OFFICER, { status: 'ON_LEAVE' }, 200],
      ['POST', `${OFFICER}/transfer`, { reason: 'x' }, 200],
      ['GET', `${OFFICER}/history`, undefined, 200],
      ['POST', `${OFFICER}/account`, { phone: '+919800000000' }, 201],
      ['POST', `${OFFICER}/account/remove`, { reason: 'Left' }, 200],
    ];
    for (const [method, path, body, status] of steps) {
      const res = await bff.adminOfficers(call(cookie, method, path, body), segments(path));
      assert.equal(res.status, status, `${method} ${path}`);
    }
    assert.equal(
      (await bff.adminOfficerTypes(call(cookie, 'GET', '?status=all', undefined, 'officer-types'), []))
        .status,
      200,
    );
    assert.equal(api.called('GET /admin/officer-types')[0]?.query.get('status'), 'all');
    assert.equal(
      (await bff.adminOfficerTypes(call(cookie, 'POST', '', { code: 'ENG' }, 'officer-types'), [])).status,
      201,
    );
    assert.equal(
      (await bff.adminOfficerTypes(call(cookie, 'PATCH', TYPE, { isActive: false }, 'officer-types'), [TYPE]))
        .status,
      200,
    );
  });

  it('refuses unknown paths, bad ids, wrong methods, non-objects and other sites', async () => {
    const api = new FakeApi();
    const bff = makeBff(api);
    const cookie = await signedInCookies(api, bff);
    for (const [method, path] of [
      ['GET', 'not-a-uuid'],
      ['DELETE', OFFICER],
      ['GET', `${OFFICER}/transfer`],
      ['GET', `${OFFICER}/account`],
      ['DELETE', `${OFFICER}/account`],
      ['POST', `${OFFICER}/account/delete`],
      ['GET', `${OFFICER}/account/remove/x`],
      ['PATCH', ''],
    ] as const) {
      const res = await bff.adminOfficers(call(cookie, method, path), segments(path));
      assert.equal(res.status, 404, `${method} ${path}`);
    }
    for (const [method, path] of [
      ['PATCH', ''],
      ['DELETE', TYPE],
      ['PATCH', 'nope'],
      ['GET', `${TYPE}/x`],
    ] as const) {
      const res = await bff.adminOfficerTypes(
        call(cookie, method, path, undefined, 'officer-types'),
        segments(path),
      );
      assert.equal(res.status, 404, `types ${method} ${path}`);
    }
    assert.equal((await bff.adminOfficers(call(cookie, 'POST', '', ['x']), [])).status, 400);
    const crossSite = new Request(`${APP_ORIGIN}/session/officers/${OFFICER}/account`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', Cookie: cookie, 'Content-Type': 'application/json' },
      body: '{"phone":"+919800000000"}',
    });
    assert.equal((await bff.adminOfficers(crossSite, [OFFICER, 'account'])).status, 403);
    assert.equal(api.calls.filter((c) => c.path.startsWith('/admin/officer')).length, 0);
  });
});
