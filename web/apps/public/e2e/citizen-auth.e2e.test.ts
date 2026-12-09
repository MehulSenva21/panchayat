/// <reference types="node" />
/**
 * Citizen sign-in, registration, consent and profile completion through the production build of
 * the public site against the REAL API, PostgreSQL and Redis (see web/scripts/e2e-local.mjs).
 * Not covered here: a real browser (clicks, rendering, cookie handling by the browser itself).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  afterVerification,
  authPageHref,
  consentsFromError,
  destinationAfterSignIn,
} from '../src/features/auth/sign-in-logic';
import {
  ACCESS_COOKIE,
  GEOGRAPHY,
  REFRESH_COOKIE,
  type Jar,
  api,
  errorOf,
  newPhone,
  requestCode,
  site,
  store,
  tokensOf,
} from './support';

interface VerifyData {
  isNewUser: boolean;
  user: { id: string; phone: string; fullName: string | null; preferredLanguageCode: string };
  returnTo: string;
}

/** Registers a new citizen the way the sign-in page does: verify, accept the consents asked for, retry. */
async function register(phone = newPhone(), returnTo = '/'): Promise<{ jar: Jar; data: VerifyData }> {
  const code = await requestCode(phone);
  const first = await site('/session/otp/verify', { body: { phone, code, returnTo } });
  assert.equal(first.status, 400);
  const required = consentsFromError(errorOf(first));
  assert.ok(required, 'CONSENT_REQUIRED lists the consents');
  const consents = required.map((c) => ({ purpose: c.purpose, version: c.version, granted: true }));
  const second = await site('/session/otp/verify', { body: { phone, code, consents, returnTo } });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  return { jar: store(new Map(), second.setCookies), data: (second.body as { data: VerifyData }).data };
}

describe('citizen registration (real API)', () => {
  it('asks for consent, then registers with it and starts a cookie session', async () => {
    const phone = newPhone();
    const code = await requestCode(phone);

    const first = await site('/session/otp/verify', { body: { phone, code } });
    assert.equal(first.status, 400);
    assert.equal(errorOf(first).code, 'CONSENT_REQUIRED');
    assert.deepEqual(first.setCookies, [], 'no session before consent');
    const required = consentsFromError(errorOf(first));
    assert.deepEqual(required?.map((c) => c.purpose).sort(), ['PRIVACY_POLICY', 'TERMS_OF_SERVICE']);

    // The same code is used for the retry with the consents.
    const consents = required.map((c) => ({ purpose: c.purpose, version: c.version, granted: true }));
    const res = await site('/session/otp/verify', {
      body: { phone, code, consents, returnTo: '/notices' },
      headers: { 'X-Forwarded-For': '203.0.113.7' },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const data = (res.body as { data: VerifyData }).data;
    assert.equal(data.isNewUser, true);
    assert.equal(data.user.phone, phone);
    assert.equal(data.returnTo, '/notices');
    assert.equal(destinationAfterSignIn(data), '/account/complete-profile?returnTo=%2Fnotices');

    // Tokens only in sealed, HttpOnly, Secure, host-only Lax cookies; never in the body.
    const text = JSON.stringify(res.body);
    assert.doesNotMatch(text, /accessToken|refreshToken/);
    for (const name of [ACCESS_COOKIE, REFRESH_COOKIE]) {
      const cookie = res.setCookies.find((c) => c.startsWith(`${name}=`));
      assert.ok(cookie, `${name} set`);
      assert.match(cookie, /; HttpOnly/);
      assert.match(cookie, /; Secure/);
      assert.match(cookie, /; SameSite=Lax/);
      assert.match(cookie, /; Path=\//);
      assert.doesNotMatch(cookie, /Domain=/i);
    }
    const jar = store(new Map(), res.setCookies);
    const tokens = await tokensOf(jar);
    assert.ok(tokens.access && tokens.refresh);
    assert.ok(!res.setCookies.some((c) => c.includes(tokens.access!) || c.includes(tokens.refresh!)));

    // The API has the account, both consents, and the session with the client's network (coarse).
    const me = await api('/citizen/me', { token: tokens.access });
    assert.equal(me.status, 200);
    assert.equal((me.body.data as { id: string }).id, data.user.id);
    const recorded = await api('/citizen/me/consents', { token: tokens.access });
    const purposes = (recorded.body.data as { purpose: string; granted: boolean }[])
      .filter((c) => c.granted)
      .map((c) => c.purpose)
      .sort();
    assert.deepEqual(purposes, ['PRIVACY_POLICY', 'TERMS_OF_SERVICE']);
    const sessions = await api('/citizen/me/sessions', { token: tokens.access });
    const rows = sessions.body.data as { current: boolean; network: string | null }[];
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.ok(row);
    assert.equal(row.current, true);
    assert.ok(row.network?.startsWith('203.0.113.'), `network ${String(row.network)}`);
    assert.ok(!String(row.network).includes('203.0.113.7'), 'never the full address');
  });

  it('refuses consent to an outdated version and starts no session', async () => {
    const phone = newPhone();
    const code = await requestCode(phone);
    const res = await site('/session/otp/verify', {
      body: {
        phone,
        code,
        consents: [
          { purpose: 'TERMS_OF_SERVICE', version: '0.1', granted: true },
          { purpose: 'PRIVACY_POLICY', version: '0.1', granted: true },
        ],
      },
    });
    assert.ok([400, 403, 409, 422].includes(res.status), `status ${res.status}`);
    assert.ok(
      ['CONSENT_VERSION_OUTDATED', 'CONSENT_REQUIRED'].includes(errorOf(res).code),
      errorOf(res).code,
    );
    assert.ok(consentsFromError(errorOf(res)), 'tells the page which versions are current');
    assert.deepEqual(res.setCookies, []);
  });

  it('reports a wrong code with the attempts left, and the right code still works', async () => {
    const phone = newPhone();
    const code = await requestCode(phone);
    const wrong = code === '000000' ? '111111' : '000000';
    const res = await site('/session/otp/verify', { body: { phone, code: wrong } });
    assert.equal(res.status, 400);
    assert.equal(errorOf(res).code, 'OTP_INVALID');
    assert.deepEqual(res.setCookies, []);
    const details = errorOf(res).details as { remainingAttempts?: number } | undefined;
    assert.equal(typeof details?.remainingAttempts, 'number');
    const consents = [
      { purpose: 'TERMS_OF_SERVICE', version: '1.0', granted: true },
      { purpose: 'PRIVACY_POLICY', version: '1.0', granted: true },
    ];
    const right = await site('/session/otp/verify', { body: { phone, code, consents } });
    assert.equal(right.status, 200, JSON.stringify(right.body));
  });

  it('validates before calling the API', async () => {
    const res = await site('/session/otp/request', { body: { phone: '12345' } });
    assert.equal(res.status, 400);
    assert.equal(errorOf(res).code, 'VALIDATION_FAILED');
  });

  it('refuses cross-site requests', async () => {
    const phone = newPhone();
    const res = await site('/session/otp/request', { body: { phone }, origin: 'https://attacker.example' });
    assert.equal(res.status, 403);
    const verify = await site('/session/otp/verify', {
      body: { phone, code: '123456' },
      origin: null,
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(verify.status, 403);
  });

  it('keeps returnTo on this site', async () => {
    const { data } = await register(newPhone(), 'https://attacker.example/x');
    assert.equal(data.returnTo, '/');
    const second = await register(newPhone(), '//attacker.example/x');
    assert.equal(second.data.returnTo, '/');
  });
});

describe('profile completion (real API)', () => {
  it('lists places through the site and saves the profile', async () => {
    const { jar } = await register();

    const states = await site('/places?level=states');
    assert.equal(states.status, 200);
    assert.match(JSON.stringify(states.body), new RegExp(GEOGRAPHY.stateId));
    const districts = await site(`/places?level=districts&parent=${GEOGRAPHY.stateId}`);
    assert.match(JSON.stringify(districts.body), new RegExp(GEOGRAPHY.districtId));
    const talukas = await site(`/places?level=talukas&parent=${GEOGRAPHY.districtId}`);
    assert.match(JSON.stringify(talukas.body), new RegExp(GEOGRAPHY.talukaId));
    const panchayats = await site(`/places?level=panchayats&parent=${GEOGRAPHY.talukaId}`);
    assert.match(JSON.stringify(panchayats.body), new RegExp(GEOGRAPHY.gramPanchayatId));
    const places = await site(`/places?level=places&parent=${GEOGRAPHY.gramPanchayatId}`);
    const placesText = JSON.stringify(places.body);
    for (const id of [GEOGRAPHY.villageId, GEOGRAPHY.wardId, GEOGRAPHY.localityId])
      assert.match(placesText, new RegExp(id));
    assert.equal((await site('/places?level=places&parent=not-a-uuid')).status, 400);
    assert.equal((await site('/places?level=users')).status, 400);
    // The address: Country → State → District → Taluka → Village.
    const countries = await site('/places?level=countries');
    const india = (countries.body as { data: { id: string; code: string }[] }).data.find(
      (c) => c.code === 'IN',
    );
    assert.ok(india);
    const countryStates = await site(`/places?level=states&parent=${india.id}`);
    assert.match(JSON.stringify(countryStates.body), new RegExp(GEOGRAPHY.stateId));
    const villages = await site(`/places?level=villages&parent=${GEOGRAPHY.talukaId}`);
    assert.deepEqual(
      (villages.body as { data: { id: string; gramPanchayatId: string }[] }).data.find(
        (v) => v.id === GEOGRAPHY.villageId,
      )?.gramPanchayatId,
      GEOGRAPHY.gramPanchayatId,
    );

    const completing = await site('/account/complete-profile', { jar });
    assert.equal(completing.status, 200);

    const invalid = await site('/session/profile', { method: 'PATCH', body: { fullName: '' }, jar });
    assert.equal(invalid.status, 400);
    assert.equal(errorOf(invalid).code, 'VALIDATION_FAILED');

    const saved = await site('/session/profile', {
      method: 'PATCH',
      jar,
      body: {
        fullName: 'Asha Patel',
        gender: 'FEMALE',
        home: {
          gramPanchayatId: GEOGRAPHY.gramPanchayatId,
          villageId: GEOGRAPHY.villageId,
          wardId: GEOGRAPHY.wardId,
          localityId: GEOGRAPHY.localityId,
        },
      },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal((saved.body as { data: { fullName: string } }).data.fullName, 'Asha Patel');

    const { access } = await tokensOf(jar);
    const me = await api('/citizen/me', { token: access });
    const meText = JSON.stringify(me.body.data);
    assert.match(meText, /Asha Patel/);
    for (const id of [GEOGRAPHY.gramPanchayatId, GEOGRAPHY.villageId, GEOGRAPHY.localityId])
      assert.match(meText, new RegExp(id));
  });

  it('saves the home by village alone: the Gram Panchayat is the village’s', async () => {
    const { jar } = await register();
    const named = await site('/session/profile', { method: 'PATCH', jar, body: { fullName: 'Kiran Joshi' } });
    assert.equal(named.status, 200, JSON.stringify(named.body));
    // The profile page offers the address from the country down, with the PIN code.
    const page = await site('/profile', { jar });
    assert.equal(page.status, 200);
    for (const label of ['Country', 'State', 'District', 'Taluka', 'Village', 'PIN code'])
      assert.match(String(page.body), new RegExp(`>${label}<`));
    assert.doesNotMatch(String(page.body), />Choose a Gram Panchayat</);
    const saved = await site('/session/profile', {
      method: 'PATCH',
      jar,
      body: { fullName: 'Kiran Joshi', home: { villageId: GEOGRAPHY.villageId } },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const home = (saved.body as { data: { home: Record<string, { id: string } | null> } }).data.home;
    assert.equal(home.gramPanchayat?.id, GEOGRAPHY.gramPanchayatId);
    assert.equal(home.taluka?.id, GEOGRAPHY.talukaId);
    assert.equal(home.state?.id, GEOGRAPHY.stateId);
    assert.ok(home.country?.id);
  });

  it('refuses a place that does not belong to the Panchayat (API check)', async () => {
    const { jar } = await register();
    const res = await site('/session/profile', {
      method: 'PATCH',
      jar,
      body: {
        fullName: 'Ravi Shah',
        home: { gramPanchayatId: GEOGRAPHY.gramPanchayatId, villageId: GEOGRAPHY.gramPanchayatId },
      },
    });
    assert.ok(res.status >= 400 && res.status < 500, `status ${res.status}`);
  });

  it('needs a session', async () => {
    const res = await site('/session/profile', { method: 'PATCH', body: { fullName: 'No One' } });
    assert.equal(res.status, 401);
    const page = await site('/account/complete-profile');
    assert.ok([303, 307, 308].includes(page.status));
    assert.match(page.location ?? '', /\/sign-in\?returnTo=%2Faccount%2Fcomplete-profile/);
  });
});

describe('returning citizen (real API)', () => {
  it('signs in again without consent or profile prompts', async () => {
    const phone = newPhone();
    const { jar: firstJar } = await register(phone);
    await site('/session/profile', { method: 'PATCH', jar: firstJar, body: { fullName: 'Meena Desai' } });

    const code = await requestCode(phone);
    const res = await site('/session/otp/verify', { body: { phone, code, returnTo: '/notices' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const data = (res.body as { data: VerifyData }).data;
    assert.equal(data.isNewUser, false);
    assert.equal(data.user.fullName, 'Meena Desai');
    assert.equal(destinationAfterSignIn(data), '/notices');

    const jar = store(new Map(), res.setCookies);
    const status = await site('/session/status', { jar });
    assert.deepEqual(status.body, { data: { signedIn: true } });
    assert.equal(status.headers.get('cache-control'), 'no-store');
    const signInPage = await site('/sign-in?returnTo=%2Fnotices', { jar });
    assert.ok([303, 307, 308].includes(signInPage.status));
    assert.match(signInPage.location ?? '', /\/notices$/);
  });

  it('a used code cannot be replayed', async () => {
    const phone = newPhone();
    const code = await requestCode(phone);
    const consents = [
      { purpose: 'TERMS_OF_SERVICE', version: '1.0', granted: true },
      { purpose: 'PRIVACY_POLICY', version: '1.0', granted: true },
    ];
    const first = await site('/session/otp/verify', { body: { phone, code, consents } });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const again = await site('/session/otp/verify', { body: { phone, code, consents } });
    assert.ok(again.status >= 400);
    assert.match(errorOf(again).code, /^OTP_/);
    assert.deepEqual(again.setCookies, []);
  });
});

describe('session refresh and sign-out (real API)', () => {
  it('parallel page requests with one expired access token share one rotation', async () => {
    const { jar } = await register();
    const before = await tokensOf(jar);
    // Only the refresh cookie: as when the access cookie has expired in the browser.
    const onlyRefresh: Jar = new Map([[REFRESH_COOKIE, jar.get(REFRESH_COOKIE)!]]);

    const responses = await Promise.all(Array.from({ length: 5 }, () => site('/', { jar: onlyRefresh })));
    const rotated = await Promise.all(
      responses.map(async (res) => {
        assert.equal(res.status, 200);
        return tokensOf(store(new Map(), res.setCookies));
      }),
    );
    const refreshTokens = new Set(rotated.map((t) => t.refresh));
    assert.equal(refreshTokens.size, 1, 'all five got the same new refresh token');
    const [after] = rotated;
    assert.ok(after);
    assert.ok(after.refresh && after.refresh !== before.refresh);
    assert.ok(after.access);
    assert.equal((await api('/citizen/me', { token: after.access })).status, 200);

    // The same browser's late duplicate (same client, within the API's 5 s lock, successor not yet
    // rotated): the API answers 409 and the proxy sends the navigation round once, issuing nothing.
    const late = await site('/', { jar: onlyRefresh });
    assert.equal(late.status, 307);
    assert.equal(new URL(late.location ?? '').pathname, '/');
    const lateTokens = await tokensOf(store(new Map(), late.setCookies));
    assert.equal(lateTokens.access, undefined);
    assert.equal(lateTokens.refresh, undefined);

    // A copy of the old cookie presented by another client is a replay: the API ends the whole sign-in.
    const replay = await site('/', { jar: onlyRefresh, headers: { 'X-Forwarded-For': '198.51.100.9' } });
    assert.equal(replay.status, 200);
    assert.ok(
      replay.setCookies.some((c) => c.startsWith(`${REFRESH_COOKIE}=;`) && /Max-Age=0/.test(c)),
      'replayed cookie is cleared',
    );
    const successor = await api('/auth/refresh', { method: 'POST', body: { refreshToken: after.refresh } });
    assert.equal(successor.status, 401, 'the rotated token died with the family');
  });

  it('sign-out ends the session at the API and clears the cookies', async () => {
    const { jar } = await register();
    const { refresh } = await tokensOf(jar);
    const res = await site('/session/sign-out', { method: 'POST', jar });
    assert.equal(res.status, 204);
    store(jar, res.setCookies);
    assert.equal(jar.size, 0);
    const reuse = await api('/auth/refresh', { method: 'POST', body: { refreshToken: refresh } });
    assert.equal(reuse.status, 401);
    const status = await site('/session/status', { jar });
    assert.deepEqual(status.body, { data: { signedIn: false } });
  });

  it('a session endpoint answers 401 and clears cookies the API no longer accepts', async () => {
    const { jar } = await register();
    const { refresh } = await tokensOf(jar);
    const revoked = await api('/auth/revoke', { method: 'POST', body: { refreshToken: refresh } });
    assert.equal(revoked.status, 204);
    const onlyRefresh: Jar = new Map([[REFRESH_COOKIE, jar.get(REFRESH_COOKIE)!]]);
    const res = await site('/session/profile', {
      method: 'PATCH',
      jar: onlyRefresh,
      body: { fullName: 'X Y' },
    });
    assert.equal(res.status, 401);
    assert.ok(res.setCookies.some((c) => c.startsWith(`${REFRESH_COOKIE}=;`)));
  });
});

describe('citizen sign-up (real API)', () => {
  const html = (body: unknown) => String(body).replaceAll('&amp;', '&');

  it('the sign-in page links to sign-up, and back, keeping returnTo', async () => {
    const signIn = await site('/sign-in?returnTo=%2Fnotices');
    assert.equal(signIn.status, 200);
    assert.ok(html(signIn.body).includes(`href="${authPageHref('sign-up', '/notices')}"`));
    assert.match(html(signIn.body), /New to Gram Panchayat\?/);

    const signUp = await site('/sign-up?returnTo=%2Fnotices');
    assert.equal(signUp.status, 200);
    assert.match(html(signUp.body), /Create an account/);
    assert.ok(html(signUp.body).includes(`href="${authPageHref('sign-in', '/notices')}"`));
    assert.match(html(signUp.body), /<meta name="robots" content="noindex/);
  });

  it('drops an off-site returnTo on the sign-up page', async () => {
    const page = await site('/sign-up?returnTo=https%3A%2F%2Fattacker.example%2Fx');
    assert.equal(page.status, 200);
    // Next's page data echoes the requested URL; no link may carry the off-site address.
    assert.doesNotMatch(html(page.body), /href="[^"]*attacker/);
    assert.ok(html(page.body).includes(`href="${authPageHref('sign-in', '/')}"`));
  });

  it('registers a new citizen through the same OTP and consent API', async () => {
    const { jar, data } = await register(newPhone(), '/notices');
    assert.equal(data.isNewUser, true);
    // A new account completes its profile first, then goes on to returnTo.
    assert.deepEqual(afterVerification('sign-up', data), {
      step: 'done',
      next: '/account/complete-profile?returnTo=%2Fnotices',
    });
    const status = await site('/session/status', { jar });
    assert.deepEqual(status.body, { data: { signedIn: true } });
  });

  it('an existing citizen on sign-up is signed in to the same account, not a new one', async () => {
    const phone = newPhone();
    const { data: first } = await register(phone);
    const code = await requestCode(phone);
    const res = await site('/session/otp/verify', { body: { phone, code, returnTo: '/notices' } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const data = (res.body as { data: VerifyData }).data;
    assert.equal(data.isNewUser, false);
    assert.equal(data.user.id, first.user.id);
    assert.equal(afterVerification('sign-up', data).step, 'existing');
  });

  it('the code request does not reveal whether a number is registered', async () => {
    const known = newPhone();
    await register(known);
    await new Promise((r) => setTimeout(r, 1100)); // past the resend wait of the registration code
    const a = await site('/session/otp/request', { body: { phone: known } });
    const b = await site('/session/otp/request', { body: { phone: newPhone() } });
    assert.equal(a.status, 202, JSON.stringify(a.body));
    assert.equal(b.status, a.status);
    const shape = (r: { body: unknown }) => Object.keys((r.body as { data: object }).data).sort();
    assert.deepEqual(shape(a), shape(b));
  });

  it('enforces the resend wait', async () => {
    const phone = newPhone();
    await requestCode(phone);
    const again = await site('/session/otp/request', { body: { phone } });
    assert.equal(again.status, 429);
    assert.equal(errorOf(again).code, 'RATE_LIMITED');
  });

  it('a signed-in citizen visiting sign-up goes straight to returnTo', async () => {
    const { jar } = await register();
    const page = await site('/sign-up?returnTo=%2Fnotices', { jar });
    assert.ok([303, 307, 308].includes(page.status));
    assert.match(page.location ?? '', /\/notices$/);
  });
});
