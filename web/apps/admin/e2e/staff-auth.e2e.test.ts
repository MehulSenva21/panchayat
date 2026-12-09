/// <reference types="node" />
/**
 * Administration sign-in, consent, permission-filtered navigation, 401/403 handling and sign-out
 * through the production build of the admin site against the REAL API, PostgreSQL and Redis (see
 * web/scripts/e2e-local.mjs). Not covered: a real browser (clicks, rendering, the browser's own
 * cookie handling).
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { type AccessSummary } from '@gp/types';
import { SECTION_PERMISSIONS, visibleSections } from '../src/lib/access/section-access';
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
  STAFF,
  type Jar,
  api,
  errorOf,
  newPhone,
  registerCitizen,
  signInReady,
  requestCode,
  site,
  store,
  tokensOf,
} from './support';

const SECTIONS = ['/', ...Object.keys(SECTION_PERMISSIONS)];

interface StaffVerified {
  user: { id: string; phone: string; fullName: string | null };
  consentsRequired: { purpose: string; version: string }[];
  returnTo: string;
}

async function signIn(phone: string, returnTo = '/') {
  const code = await requestCode(phone);
  return site('/session/otp/verify', { body: { phone, code, returnTo } });
}

/** The hrefs of the sidebar links in a console page's HTML. */
function sidebarHrefs(html: string): string[] {
  return SECTIONS.filter((href) => html.includes(`href="${href}"`) && href !== '/');
}

const isRedirect = (status: number) => [303, 307, 308].includes(status);

describe('who may sign in (real API)', () => {
  it('refuses an unknown number, creates no account and starts no session', async () => {
    const phone = newPhone();
    const res = await signIn(phone);
    assert.equal(res.status, 403);
    assert.equal(errorOf(res).code, 'NO_ADMIN_ACCESS');
    assert.deepEqual(res.setCookies, []);

    const admin = await tokensOf(await signInReady(STAFF.superAdmin.phone));
    const lookup = await api(`/admin/users?phone=${encodeURIComponent(phone)}`, { token: admin.access });
    assert.equal(lookup.status, 404, 'no account was created for the number');
  });

  it('refuses a citizen and leaves their account as it was', async () => {
    const phone = newPhone();
    const citizen = await registerCitizen(phone);
    const res = await signIn(phone);
    assert.equal(res.status, 403);
    assert.equal(errorOf(res).code, 'NO_ADMIN_ACCESS');
    assert.deepEqual(res.setCookies, []);
    const access = await api('/me/access', { token: citizen.accessToken });
    assert.equal(access.status, 200, 'the citizen session still works');
    const summary = access.body.data as AccessSummary;
    assert.ok(summary.roles.every((r) => r.role === 'VILLAGER'));
  });

  it('refuses a suspended official', async () => {
    const res = await signIn(STAFF.suspended.phone);
    assert.equal(res.status, 403);
    assert.equal(errorOf(res).code, 'NO_ADMIN_ACCESS');
    assert.deepEqual(res.setCookies, []);
  });

  it('accepts no consents in the sign-in request and refuses cross-site calls', async () => {
    const phone = STAFF.financeManager.phone;
    const code = await requestCode(phone);
    const withConsents = await site('/session/otp/verify', {
      body: { phone, code, consents: [{ purpose: 'TERMS_OF_SERVICE', version: '1.0', granted: true }] },
    });
    assert.equal(withConsents.status, 400);
    assert.deepEqual(withConsents.setCookies, []);
    const crossSite = await site('/session/otp/verify', {
      body: { phone, code },
      origin: 'https://attacker.example',
    });
    assert.equal(crossSite.status, 403);
  });
});

describe('signed-out visitors (real API)', () => {
  it('are sent to sign in and brought back to the page they asked for', async () => {
    const home = await site('/');
    assert.ok(isRedirect(home.status));
    assert.equal(new URL(home.location ?? '', 'https://x').pathname, '/sign-in');
    const finance = await site('/finance?year=2026');
    assert.ok(isRedirect(finance.status));
    assert.match(finance.location ?? '', /\/sign-in\?returnTo=%2Ffinance%3Fyear%3D2026$/);
    assert.equal((await site('/sign-in')).status, 200);
  });

  it('cannot steer the return path with a forged path header', async () => {
    const res = await site('/finance', { headers: { 'x-gp-path': 'https://attacker.example/' } });
    assert.match(res.location ?? '', /\/sign-in\?returnTo=%2Ffinance$/);
  });

  it('get 401 from session endpoints', async () => {
    const res = await site('/session/consents', {
      body: { consents: [{ purpose: 'TERMS_OF_SERVICE', version: '1.0', granted: true }] },
    });
    assert.equal(res.status, 401);
  });
});

describe('official who owes consent (real API)', () => {
  let jar: Jar;
  let verified: StaffVerified;

  before(async () => {
    const res = await signIn(STAFF.financeManager.phone, '/finance');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    verified = (res.body as { data: StaffVerified }).data;
    jar = store(new Map(), res.setCookies);
    for (const name of [ACCESS_COOKIE, REFRESH_COOKIE]) {
      const cookie = res.setCookies.find((c) => c.startsWith(`${name}=`));
      assert.ok(cookie, `${name} set`);
      assert.match(cookie, /; HttpOnly/);
      assert.match(cookie, /; Secure/);
      assert.match(cookie, /; SameSite=Strict/);
    }
    assert.doesNotMatch(JSON.stringify(res.body), /accessToken|refreshToken/);
  });

  it('is signed in as their existing account, with the terms they owe', () => {
    assert.equal(verified.user.id, STAFF.financeManager.id);
    assert.equal(verified.returnTo, '/finance');
    assert.deepEqual(verified.consentsRequired.map((c) => c.purpose).sort(), [
      'PRIVACY_POLICY',
      'TERMS_OF_SERVICE',
    ]);
  });

  it('is sent to the consent page, and the API refuses admin calls until they accept', async () => {
    const page = await site('/finance', { jar });
    assert.ok(isRedirect(page.status));
    assert.match(page.location ?? '', /\/consent\?returnTo=%2Ffinance$/);
    const consent = await site('/consent?returnTo=%2Ffinance', { jar });
    assert.equal(consent.status, 200);
    assert.match(String(consent.body), /Terms of Service/);

    const { access } = await tokensOf(jar);
    const gated = await api('/admin/permissions', { token: access });
    assert.equal(gated.status, 403);
    assert.equal(gated.body.error?.code, 'CONSENT_REQUIRED');
  });

  it('cannot accept an outdated version', async () => {
    const res = await site('/session/consents', {
      jar,
      body: { consents: verified.consentsRequired.map((c) => ({ ...c, version: '0.1', granted: true })) },
    });
    assert.ok(res.status >= 400 && res.status < 500, `status ${res.status}`);
    const { access } = await tokensOf(jar);
    assert.equal((await api('/admin/permissions', { token: access })).status, 403);
  });

  it('accepts as themselves, after which the console opens', async () => {
    const consents = verified.consentsRequired.map((c) => ({ ...c, granted: true }));
    const res = await site('/session/consents', { jar, body: { consents } });
    assert.equal(res.status, 204, JSON.stringify(res.body));

    const { access } = await tokensOf(jar);
    const me = await api('/citizen/me', { token: access });
    assert.equal((me.body.data as { id: string }).id, STAFF.financeManager.id);
    const recorded = await api('/citizen/me/consents', { token: access });
    const granted = (recorded.body.data as { purpose: string; granted: boolean }[])
      .filter((c) => c.granted)
      .map((c) => c.purpose)
      .sort();
    assert.deepEqual(granted, ['PRIVACY_POLICY', 'TERMS_OF_SERVICE']);
    assert.equal((await api('/admin/permissions', { token: access })).status, 200);

    const finance = await site('/finance', { jar });
    assert.equal(finance.status, 200);
    const consent = await site('/consent?returnTo=%2Ffinance', { jar });
    assert.ok(isRedirect(consent.status));
    assert.match(consent.location ?? '', /\/finance$/);
  });

  it('sees only the sections their permissions cover, as /me/access states them', async () => {
    const { access } = await tokensOf(jar);
    const summary = (await api('/me/access', { token: access })).body.data as AccessSummary;
    const expected = visibleSections(summary, SECTIONS).filter((href) => href !== '/');
    assert.ok(expected.includes('/finance'));
    assert.ok(!expected.includes('/audit-logs'), 'a finance manager is not an auditor');

    const page = await site('/', { jar });
    assert.equal(page.status, 200);
    assert.deepEqual(sidebarHrefs(String(page.body)), expected);
  });

  it('gets an access-denied page for a section outside their permissions', async () => {
    const page = await site('/audit-logs', { jar });
    assert.equal(page.status, 200);
    assert.match(String(page.body), /You do not have access to this section/);
    assert.doesNotMatch(String(page.body), /This module has not been built yet/);
  });

  it('is sent on from the sign-in page while signed in', async () => {
    const res = await site('/sign-in?returnTo=%2Freports', { jar });
    assert.ok(isRedirect(res.status));
    assert.match(res.location ?? '', /\/reports$/);
  });

  it('signs out of all devices: the session ends at the API and the cookies are cleared', async () => {
    const other = await signInReady(STAFF.financeManager.phone);
    const { refresh } = await tokensOf(jar);
    const otherTokens = await tokensOf(other);
    const res = await site('/session/sign-out-everywhere', { method: 'POST', jar });
    assert.equal(res.status, 204);
    store(jar, res.setCookies);
    assert.equal(jar.size, 0);
    for (const token of [refresh, otherTokens.refresh]) {
      const reuse = await api('/auth/refresh', { method: 'POST', body: { refreshToken: token } });
      assert.equal(reuse.status, 401);
    }
    const after = await site('/', { jar: other });
    assert.ok(isRedirect(after.status), 'the other device is signed out too');
  });
});

describe('super admin (real API)', () => {
  it('sees every section, and an unknown section is not found', async () => {
    const jar = await signInReady(STAFF.superAdmin.phone);
    const page = await site('/', { jar });
    assert.equal(page.status, 200);
    assert.deepEqual(
      sidebarHrefs(String(page.body)),
      SECTIONS.filter((href) => href !== '/'),
    );
    assert.equal((await site('/no-such-section', { jar })).status, 404);
    const res = await site('/session/sign-out', { method: 'POST', jar });
    assert.equal(res.status, 204);
  });
});
