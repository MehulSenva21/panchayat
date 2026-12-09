/// <reference types="node" />
/**
 * Department officers (/officers) through the production build of the admin site against the REAL
 * API, PostgreSQL, Redis and local file storage (see web/scripts/e2e-local.mjs): officer types, a
 * profile without an account, transfer with history, and sign-in access given through the officer
 * role appointment, used by the officer to sign in, then removed. Not covered: a real browser.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, describe, it } from 'node:test';
import { type AccessSummary } from '@gp/types';
import { GEOGRAPHY, STAFF, type Jar, api, newPhone, signInReady, site, tokensOf } from './support';

const html = (body: unknown) => String(body).replaceAll('&amp;', '&');
const isRedirect = (status: number) => [303, 307, 308].includes(status);
const dataOf = <T>(res: { body: unknown }) => (res.body as { data: T }).data;
type Officer = {
  id: string;
  employeeId: string;
  jurisdiction: { level: string; id: string | null };
  account: { id: string; phone: string; officerRoleActive: boolean } | null;
};

describe('department officers (real API)', () => {
  let admin: Jar;
  const tag = randomUUID().slice(0, 6).toUpperCase();
  let typeId: string;
  let departmentId: string;

  before(async () => {
    admin = await signInReady(STAFF.superAdmin.phone);
    const type = await site('/session/officer-types', {
      jar: admin,
      body: { code: `ENG-${tag}`, name: { en: `Engineer ${tag}` } },
    });
    assert.equal(type.status, 201, JSON.stringify(type.body));
    typeId = dataOf<{ id: string }>(type).id;
    const dept = await site('/session/departments', {
      jar: admin,
      body: {
        code: `ROADS-${tag}`,
        level: 'DISTRICT',
        scopeId: GEOGRAPHY.districtId,
        name: { en: `Roads ${tag}` },
      },
    });
    assert.equal(dept.status, 201, JSON.stringify(dept.body));
    departmentId = dataOf<{ id: string }>(dept).id;
  });

  it('sends signed-out visitors to sign in, and shows both tabs to department managers', async () => {
    const out = await site('/officers');
    assert.ok(isRedirect(out.status));
    assert.match(out.location ?? '', /\/sign-in\?returnTo=%2Fofficers/);
    const page = await site('/officers', { jar: admin });
    assert.equal(page.status, 200);
    assert.match(html(page.body), /Department Officers/);
    assert.match(html(page.body), /href="\/officers\/types"/);
    assert.equal((await site('/officers/types', { jar: admin })).status, 200);
  });

  it('adds a profile without an account, transfers it with a reason, and keeps the history', async () => {
    const created = await site('/session/officers', {
      jar: admin,
      body: {
        employeeId: `E2E/${tag}/1`,
        name: { en: `Officer One ${tag}` },
        departmentId,
        officerTypeId: typeId,
        designation: { en: 'Deputy Engineer' },
        jurisdictionLevel: 'TALUKA',
        scopeId: GEOGRAPHY.talukaId,
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const officer = dataOf<Officer>(created);
    assert.equal(officer.account, null);

    const listed = await site(`/session/officers?search=${encodeURIComponent(`E2E/${tag}/1`)}`, {
      jar: admin,
    });
    assert.deepEqual(
      dataOf<Officer[]>(listed).map((o) => o.id),
      [officer.id],
    );
    // Outside the district department's area: refused.
    const outside = await site(`/session/officers/${officer.id}/transfer`, {
      jar: admin,
      body: { jurisdictionLevel: 'STATE', scopeId: GEOGRAPHY.stateId, reason: 'Wrong level' },
    });
    assert.equal(outside.status, 400);
    const moved = await site(`/session/officers/${officer.id}/transfer`, {
      jar: admin,
      body: {
        jurisdictionLevel: 'PANCHAYAT',
        scopeId: GEOGRAPHY.gramPanchayatId,
        reason: 'Panchayat office',
      },
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    const history = dataOf<{ action: string; reason: string | null }[]>(
      await site(`/session/officers/${officer.id}/history`, { jar: admin }),
    );
    assert.deepEqual(
      history.map((h) => h.action),
      ['TRANSFERRED', 'APPOINTED'],
    );
    assert.equal(history[0]?.reason, 'Panchayat office');
  });

  it('gives sign-in access; the officer signs in with an SMS code and holds only the officer role; access is removed', async () => {
    const created = await site('/session/officers', {
      jar: admin,
      body: {
        employeeId: `E2E/${tag}/2`,
        name: { en: `Officer Two ${tag}` },
        departmentId,
        officerTypeId: typeId,
        designation: { en: 'Engineer' },
        jurisdictionLevel: 'PANCHAYAT',
        scopeId: GEOGRAPHY.gramPanchayatId,
      },
    });
    const id = dataOf<Officer>(created).id;
    const phone = newPhone();
    const given = await site(`/session/officers/${id}/account`, { jar: admin, body: { phone } });
    assert.equal(given.status, 201, JSON.stringify(given.body));
    const account = dataOf<Officer>(given).account;
    assert.equal(account?.officerRoleActive, true);
    assert.match(account?.phone ?? '', /^\*+\d{4}$/);
    assert.doesNotMatch(JSON.stringify(given.body), /token|otp|secret|password/i);

    // The officer signs in to the admin site (SMS code; they accept the terms themselves).
    const officer = await signInReady(phone);
    const { access } = await tokensOf(officer);
    const summary = (await api('/me/access', { token: access })).body.data as AccessSummary;
    assert.deepEqual(
      summary.roles.map((r) => r.role),
      ['DEPARTMENT_OFFICER'],
    );
    // They cannot manage departments or officers.
    assert.equal((await site('/session/officers', { jar: officer })).status, 403);
    assert.match(
      html((await site('/officers', { jar: officer })).body),
      /You do not have access to this section/,
    );

    const removed = await site(`/session/officers/${id}/account/remove`, {
      jar: admin,
      body: { reason: 'Left the post' },
    });
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(dataOf<Officer>(removed).account, null);
    const after = (await api('/me/access', { token: access })).body.data as AccessSummary;
    assert.equal(after.roles.filter((r) => r.role === 'DEPARTMENT_OFFICER').length, 0);
  });
});
