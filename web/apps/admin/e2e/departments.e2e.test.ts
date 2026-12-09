/// <reference types="node" />
/**
 * Department Management (/departments) through the production build of the admin site against the
 * REAL API, PostgreSQL, Redis and local file storage (see web/scripts/e2e-local.mjs). Not covered:
 * a real browser.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, describe, it } from 'node:test';
import { testPng } from '@gp/session/testing';
import { GEOGRAPHY, STAFF, type Jar, newPhone, signInReady, site } from './support';

const html = (body: unknown) => String(body).replaceAll('&amp;', '&');
const isRedirect = (status: number) => [303, 307, 308].includes(status);
type Row = {
  id: string;
  code: string;
  displayName: string;
  isActive: boolean;
  hasLogo: boolean;
  canManage: boolean;
  updatedAt: string;
};
type Entry = { kind: string; reason: string | null };
const dataOf = <T>(res: { body: unknown }) => (res.body as { data: T }).data;

describe('department management (real API)', () => {
  let admin: Jar;
  const tag = randomUUID().slice(0, 6).toUpperCase();

  before(async () => {
    admin = await signInReady(STAFF.superAdmin.phone);
  });

  it('sends signed-out visitors to sign in, and shows the page to department managers', async () => {
    const out = await site('/departments');
    assert.ok(isRedirect(out.status));
    assert.match(out.location ?? '', /\/sign-in\?returnTo=%2Fdepartments/);
    const page = await site('/departments', { jar: admin });
    assert.equal(page.status, 200);
    assert.match(html(page.body), /Department Management/);
  });

  it('adds, searches, moves with a reason, deactivates, and keeps the history', async () => {
    const created = await site('/session/departments', {
      jar: admin,
      body: {
        code: `water-${tag}`,
        level: 'STATE',
        scopeId: GEOGRAPHY.stateId,
        name: { en: `Water Supply ${tag}`, gu: `પાણી પુરવઠા ${tag}` },
        email: 'water@example.gov.in',
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const row = dataOf<Row>(created);
    assert.equal(row.code, `WATER-${tag}`);

    const listed = await site(`/session/departments?search=${encodeURIComponent(`water supply ${tag}`)}`, {
      jar: admin,
    });
    assert.equal(listed.status, 200);
    assert.deepEqual(
      dataOf<Row[]>(listed).map((r) => r.id),
      [row.id],
    );
    const duplicate = await site('/session/departments', {
      jar: admin,
      body: {
        code: `W2-${tag}`,
        level: 'STATE',
        scopeId: GEOGRAPHY.stateId,
        name: { en: `water supply ${tag}` },
      },
    });
    assert.equal(duplicate.status, 409);

    const noReason = await site(`/session/departments/${row.id}`, {
      method: 'PATCH',
      jar: admin,
      body: { level: 'NATIONAL' },
    });
    assert.equal(noReason.status, 400);
    const moved = await site(`/session/departments/${row.id}`, {
      method: 'PATCH',
      jar: admin,
      body: { level: 'NATIONAL', reason: 'Runs across the country' },
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    const off = await site(`/session/departments/${row.id}`, {
      method: 'PATCH',
      jar: admin,
      body: { isActive: false },
    });
    assert.equal(dataOf<Row>(off).isActive, false);

    const history = await site(`/session/departments/${row.id}/history`, { jar: admin });
    assert.equal(history.status, 200);
    const entries = dataOf<Entry[]>(history);
    assert.ok(entries.some((e) => e.kind === 'reclassification' && e.reason === 'Runs across the country'));
    assert.ok(entries.some((e) => e.kind === 'created'));

    // Inactive departments are not offered in staff forms.
    const options = await site('/session/departments/options', { jar: admin });
    assert.equal(options.status, 200);
    assert.ok(!dataOf<Row[]>(options).some((o) => o.id === row.id));
  });

  it('uploads, serves and removes a logo', async () => {
    const created = await site('/session/departments', {
      jar: admin,
      body: {
        code: `LOGO-${tag}`,
        level: 'STATE',
        scopeId: GEOGRAPHY.stateId,
        name: { en: `Logo Dept ${tag}` },
      },
    });
    const id = dataOf<Row>(created).id;
    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(testPng(128, 128))]), 'logo.png');
    const uploaded = await site(`/session/departments/${id}/logo`, { method: 'PUT', form, jar: admin });
    assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
    assert.equal(dataOf<Row>(uploaded).hasLogo, true);
    const logo = await site(`/session/departments/${id}/logo`, {
      jar: admin,
      origin: null,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    });
    assert.equal(logo.status, 200);
    assert.equal(logo.headers.get('content-type'), 'image/webp');
    assert.equal(logo.headers.get('cache-control'), 'private, no-cache');
    const removed = await site(`/session/departments/${id}/logo`, { method: 'DELETE', jar: admin });
    assert.equal(dataOf<Row>(removed).hasLogo, false);
  });

  it('an official without departments.manage cannot open or change Department Management', async () => {
    const phone = newPhone();
    const appointed = await site('/session/officials', {
      body: {
        phone,
        fullName: 'Department Test Operator',
        role: 'OPERATOR',
        scopeLevel: 'PANCHAYAT',
        scopeId: GEOGRAPHY.gramPanchayatId,
      },
      jar: admin,
    });
    assert.equal(appointed.status, 201, JSON.stringify(appointed.body));
    const operator = await signInReady(phone);
    const page = await site('/departments', { jar: operator });
    assert.equal(page.status, 200);
    assert.match(html(page.body), /You do not have access to this section/);
    const res = await site('/session/departments', {
      jar: operator,
      body: { code: `NOPE-${tag}`, level: 'NATIONAL', name: { en: 'Nope' } },
    });
    assert.equal(res.status, 403);
    // Staff may read the options (for forms), but never change anything.
    assert.equal((await site('/session/departments/options', { jar: operator })).status, 200);
  });
});
