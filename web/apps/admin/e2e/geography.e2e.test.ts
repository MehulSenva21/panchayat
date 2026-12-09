/// <reference types="node" />
/**
 * Geographic Management (/geography) through the production build of the admin site against the
 * REAL API, PostgreSQL and Redis (see web/scripts/e2e-local.mjs). Not covered: a real browser.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, describe, it } from 'node:test';
import { GEOGRAPHY, STAFF, type Jar, errorOf, newPhone, signInReady, site } from './support';

const html = (body: unknown) => String(body).replaceAll('&amp;', '&');
const isRedirect = (status: number) => [303, 307, 308].includes(status);
type Row = { id: string; displayName: string; isActive: boolean; canManage: boolean };

describe('geographic management (real API)', () => {
  let admin: Jar;
  const tag = randomUUID().slice(0, 6).toUpperCase();

  before(async () => {
    admin = await signInReady(STAFF.superAdmin.phone);
  });

  const create = (level: string, body: object, jar = admin) =>
    site(`/session/geography/${level}`, { body, jar });

  it('sends signed-out visitors to sign in, and opens on the states tab', async () => {
    const out = await site('/geography/states');
    assert.ok(isRedirect(out.status));
    assert.match(out.location ?? '', /\/sign-in\?returnTo=%2Fgeography%2Fstates/);
    const root = await site('/geography', { jar: admin });
    assert.ok(isRedirect(root.status));
    assert.match(root.location ?? '', /\/geography\/states$/);
    const page = await site('/geography/villages', { jar: admin });
    assert.equal(page.status, 200);
    assert.match(html(page.body), /Geographic Management/);
    assert.match(html(page.body), /href="\/geography\/panchayats"/);
    assert.equal((await site('/geography/wards', { jar: admin })).status, 404);
    const countries = await site('/geography/countries', { jar: admin });
    assert.equal(countries.status, 200);
    assert.match(html(countries.body), /href="\/geography\/countries"/);
    const listed = await site('/session/geography/countries?search=IN', { jar: admin });
    assert.equal(listed.status, 200);
    assert.ok(
      (listed.body as { data: (Row & { code: string })[] }).data.some((c) => c.code === 'IN'),
      'India is listed',
    );
  });

  it('adds a district, taluka, Gram Panchayat and village; the village reaches the place pickers', async () => {
    const district = await create('districts', {
      stateId: GEOGRAPHY.stateId,
      name: { en: `Mehsana ${tag}`, gu: `મહેસાણા ${tag}` },
      code: `M${tag}`,
    });
    assert.equal(district.status, 201, JSON.stringify(district.body));
    const districtId = (district.body as { data: Row }).data.id;
    const taluka = await create('talukas', { districtId, name: { en: `Kadi ${tag}` } });
    assert.equal(taluka.status, 201, JSON.stringify(taluka.body));
    const talukaId = (taluka.body as { data: Row }).data.id;
    const gp = await create('panchayats', {
      talukaId,
      name: { en: `Daran ${tag}` },
      slug: `daran-${tag.toLowerCase()}`,
    });
    assert.equal(gp.status, 201, JSON.stringify(gp.body));
    const gpId = (gp.body as { data: Row }).data.id;
    assert.equal((gp.body as { data: Row }).data.isActive, false);
    const activated = await site(`/session/geography/panchayats/${gpId}`, {
      method: 'PATCH',
      body: { isActive: true },
      jar: admin,
    });
    assert.equal(activated.status, 200, JSON.stringify(activated.body));
    const village = await create('villages', {
      gramPanchayatId: gpId,
      name: { en: `Daran ${tag}` },
      pincode: '382715',
    });
    assert.equal(village.status, 201, JSON.stringify(village.body));
    const villageId = (village.body as { data: Row }).data.id;

    // The same database records drive the shared pickers (no code change, no redeploy).
    const panchayats = await site(`/places?level=panchayats&parent=${talukaId}`);
    assert.ok((panchayats.body as { data: Row[] }).data.some((p) => p.id === gpId));
    const places = await site(`/places?level=places&parent=${gpId}`);
    assert.ok((places.body as { data: { villages: Row[] } }).data.villages.some((v) => v.id === villageId));

    // A village directly under the taluka, with no Gram Panchayat: not offered to residents until
    // it is linked; linking happens once and cannot be changed afterwards.
    const loose = await create('villages', { talukaId, name: { en: `Ganpatpura ${tag}` } });
    assert.equal(loose.status, 201, JSON.stringify(loose.body));
    const looseRow = (loose.body as { data: Row & { gramPanchayat: Row | null } }).data;
    assert.equal(looseRow.gramPanchayat, null);
    const before = await site(`/places?level=places&parent=${gpId}`);
    assert.ok(
      !(before.body as { data: { villages: Row[] } }).data.villages.some((v) => v.id === looseRow.id),
    );
    const link = (gramPanchayatId: string) =>
      site(`/session/geography/villages/${looseRow.id}`, {
        method: 'PATCH',
        body: { gramPanchayatId },
        jar: admin,
      });
    const linked = await link(gpId);
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    const after = await site(`/places?level=places&parent=${gpId}`);
    assert.ok((after.body as { data: { villages: Row[] } }).data.villages.some((v) => v.id === looseRow.id));
    assert.equal((await link(GEOGRAPHY.gramPanchayatId)).status, 409);
    const page = await site(`/geography/villages?talukaId=${talukaId}`, { jar: admin });
    assert.equal(page.status, 200);

    // Lists: filter by parent and search.
    const listed = await site(`/session/geography/talukas?districtId=${districtId}&search=kadi`, {
      jar: admin,
    });
    assert.equal(listed.status, 200);
    assert.deepEqual(
      (listed.body as { data: Row[] }).data.map((r) => r.id),
      [talukaId],
    );
    // A second district with the same name in that state is refused.
    const duplicate = await create('districts', {
      stateId: GEOGRAPHY.stateId,
      name: { en: `mehsana ${tag.toLowerCase()}` },
    });
    assert.equal(duplicate.status, 409);
  });

  it('an official without geography.manage cannot open or change Geographic Management', async () => {
    // Its own official (an operator of the test Panchayat): the shared fixtures' terms stay untouched.
    const phone = newPhone();
    const appointed = await site('/session/officials', {
      body: {
        phone,
        fullName: 'Geo Test Operator',
        role: 'OPERATOR',
        scopeLevel: 'PANCHAYAT',
        scopeId: GEOGRAPHY.gramPanchayatId,
      },
      jar: admin,
    });
    assert.equal(appointed.status, 201, JSON.stringify(appointed.body));
    const finance = await signInReady(phone);
    const page = await site('/geography/states', { jar: finance });
    assert.equal(page.status, 200);
    assert.match(html(page.body), /You do not have access to this section/);
    const res = await create(
      'villages',
      { gramPanchayatId: GEOGRAPHY.gramPanchayatId, name: { en: 'Nope' } },
      finance,
    );
    assert.equal(res.status, 403);
  });

  it('the session route accepts only the five levels and the known methods', async () => {
    assert.equal((await site('/session/geography/users', { jar: admin })).status, 404);
    assert.equal(
      (await site(`/session/geography/states/${GEOGRAPHY.stateId}/districts`, { jar: admin })).status,
      404,
    );
    const forged = await site('/session/geography/states', {
      body: { code: 'ZY', name: { en: `Forged ${tag}` } },
      jar: admin,
      origin: 'https://attacker.example',
    });
    assert.equal(forged.status, 403);
    assert.equal(errorOf(forged).code, 'FORBIDDEN');
  });
});
