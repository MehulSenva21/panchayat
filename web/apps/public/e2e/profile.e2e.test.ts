/// <reference types="node" />
/**
 * The citizen's profile page (/profile), profile updates and profile photos through the production
 * build of the public site against the REAL API, PostgreSQL, Redis and local file storage (see
 * web/scripts/e2e-local.mjs). Not covered: a real browser (file picker, preview, progress bar).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { testPng } from '@gp/session/testing';
import { type Profile } from '@gp/types';
import { consentsFromError } from '../src/features/auth/sign-in-logic';
import { GEOGRAPHY, type Jar, errorOf, newPhone, requestCode, site, store } from './support';

/** Registers a new citizen through the site, as the sign-up page does, and returns the session jar. */
async function register(): Promise<{ jar: Jar; phone: string }> {
  const phone = newPhone();
  const code = await requestCode(phone);
  const first = await site('/session/otp/verify', { body: { phone, code } });
  const required = consentsFromError(errorOf(first));
  assert.ok(required);
  const consents = required.map((c) => ({ purpose: c.purpose, version: c.version, granted: true }));
  const second = await site('/session/otp/verify', { body: { phone, code, consents } });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  return { jar: store(new Map(), second.setCookies), phone };
}

const html = (body: unknown) => String(body).replaceAll('&amp;', '&');
const dataOf = (res: { body: unknown }) => (res.body as { data: Profile }).data;
const photoForm = (bytes: Buffer | Uint8Array, name = 'photo') => {
  const form = new FormData();
  form.append(name, new Blob([new Uint8Array(bytes)]), 'photo.png');
  return form;
};
const upload = (jar: Jar, form: FormData) => site('/session/profile/photo', { method: 'PUT', form, jar });
const photo = (jar: Jar) =>
  site('/session/profile/photo', { jar, origin: null, headers: { 'Sec-Fetch-Site': 'same-origin' } });
const isWebp = (body: unknown) =>
  Buffer.isBuffer(body) &&
  body.subarray(0, 4).toString() === 'RIFF' &&
  body.subarray(8, 12).toString() === 'WEBP';

describe('profile page (real API)', () => {
  it('sends signed-out visitors to sign in and back', async () => {
    const page = await site('/profile');
    assert.ok([303, 307, 308].includes(page.status));
    assert.match(page.location ?? '', /\/sign-in\?returnTo=%2Fprofile$/);
  });

  it('shows the signed-in citizen their own details, with the number read-only', async () => {
    const { jar, phone } = await register();
    await site('/session/profile', {
      method: 'PATCH',
      jar,
      body: {
        fullName: 'Kiran Solanki',
        email: 'kiran@example.in',
        addressLine: '4, Station Road',
        pinCode: '382010',
      },
    });
    const page = await site('/profile', { jar });
    assert.equal(page.status, 200);
    const text = html(page.body);
    assert.match(text, /My profile/);
    assert.ok(text.includes(phone), 'the number is shown');
    assert.match(text, /name="phone"[^>]*readOnly|readOnly[^>]*name="phone"|name="phone"[^>]*readonly/i);
    assert.ok(text.includes('Kiran Solanki') && text.includes('4, Station Road') && text.includes('382010'));
    assert.match(text, /Not verified/);
    assert.match(text, /<meta name="robots" content="noindex/);
  });
});

describe('profile address pickers (real API)', () => {
  type Row = { id: string; name: string; gramPanchayatId?: string };
  const list = async (level: string, parent: string) => {
    const res = await site(`/places?level=${level}&parent=${parent}`);
    return {
      status: res.status,
      ids: res.status === 200 ? (res.body as { data: Row[] }).data.map((r) => r.id) : [],
    };
  };

  it('offers only open places: an inactive state and everything below it stay hidden', async () => {
    const countries = (await site('/places?level=countries')).body as {
      data: { id: string; code: string }[];
    };
    const india = countries.data.find((c) => c.code === 'IN');
    assert.ok(india);
    const states = await list('states', india.id);
    assert.ok(states.ids.includes(GEOGRAPHY.stateId));
    assert.ok(!states.ids.includes(GEOGRAPHY.hiddenStateId));
    // The site passes the API's "not found" on, so the form shows its load error, not a stale list.
    assert.equal((await list('districts', GEOGRAPHY.hiddenStateId)).status, 404);
    assert.equal((await list('talukas', GEOGRAPHY.hiddenDistrictId)).status, 404);
  });

  it('filters each level by the chosen parent, and offers no village of an inactive Gram Panchayat', async () => {
    assert.deepEqual((await list('districts', GEOGRAPHY.stateId)).ids, [GEOGRAPHY.districtId]);
    assert.deepEqual((await list('talukas', GEOGRAPHY.districtId)).ids, [GEOGRAPHY.talukaId]);
    const villages = await site(`/places?level=villages&parent=${GEOGRAPHY.talukaId}`);
    const rows = (villages.body as { data: Row[] }).data;
    assert.equal(rows.find((v) => v.id === GEOGRAPHY.villageId)?.gramPanchayatId, GEOGRAPHY.gramPanchayatId);
    assert.ok(!rows.some((v) => v.id === GEOGRAPHY.hiddenVillageId));
    assert.equal((await list('places', GEOGRAPHY.hiddenGramPanchayatId)).status, 404);
  });

  it('renders the pickers with the open states and a hint for each level still to choose', async () => {
    const { jar } = await register();
    const page = await site('/profile', { jar });
    assert.equal(page.status, 200);
    const text = html(page.body);
    assert.match(text, /Gujarat/);
    assert.doesNotMatch(text, /Not Yet Open/);
    assert.match(text, /Choose a state first\./);
    assert.match(text, /Choose a district first\./);
    assert.match(text, /Choose a taluka first\./);
  });
});

describe('profile details (real API)', () => {
  it('saves name, email, address line and PIN code; the email is never marked verified', async () => {
    const { jar } = await register();
    const res = await site('/session/profile', {
      method: 'PATCH',
      jar,
      body: {
        fullName: ' Ravi Parmar ',
        email: 'Ravi@Example.in',
        addressLine: ' 9, Temple Street ',
        pinCode: '360001',
      },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(
      (({ fullName, email, emailVerified, addressLine, pinCode }) => ({
        fullName,
        email,
        emailVerified,
        addressLine,
        pinCode,
      }))(dataOf(res)),
      {
        fullName: 'Ravi Parmar',
        email: 'ravi@example.in',
        emailVerified: false,
        addressLine: '9, Temple Street',
        pinCode: '360001',
      },
    );
  });

  it('validates in the site and in the API, and refuses an email used by another account', async () => {
    const { jar } = await register();
    const bad = await site('/session/profile', { method: 'PATCH', jar, body: { pinCode: '012345' } });
    assert.equal(bad.status, 400);
    assert.equal(errorOf(bad).code, 'VALIDATION_FAILED');

    const other = await register();
    const email = `taken-${Date.now()}@example.in`;
    assert.equal(
      (await site('/session/profile', { method: 'PATCH', jar: other.jar, body: { email } })).status,
      200,
    );
    const taken = await site('/session/profile', {
      method: 'PATCH',
      jar,
      body: { email: email.toUpperCase() },
    });
    assert.equal(taken.status, 409);
    assert.equal(errorOf(taken).code, 'EMAIL_IN_USE');
  });

  it('never passes roles, status, the number or another account on to the API', async () => {
    const { jar, phone } = await register();
    const res = await site('/session/profile', {
      method: 'PATCH',
      jar,
      body: {
        fullName: 'Still Me',
        phone: '+919811111111',
        roles: [{ role: 'SUPER_ADMIN', scopeLevel: 'NATIONAL' }],
        status: 'SUSPENDED',
        id: '00000000-0000-7000-8000-000000000001',
      },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const me = dataOf(res);
    assert.equal(me.phone, phone);
    assert.equal(me.fullName, 'Still Me');
    assert.deepEqual(me.roles, []);
  });

  it('needs a session', async () => {
    assert.equal((await site('/session/profile', { method: 'PATCH', body: { fullName: 'X' } })).status, 401);
    assert.equal((await upload(new Map(), photoForm(testPng()))).status, 401);
    assert.equal((await photo(new Map())).status, 401);
    assert.equal((await site('/session/profile/photo', { method: 'DELETE' })).status, 401);
  });
});

describe('profile photo (real API and storage)', () => {
  it('uploads, serves privately, replaces, and removes the photo', async () => {
    const { jar } = await register();
    const first = await upload(jar, photoForm(testPng(120, 80)));
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const version = dataOf(first).photo?.updatedAt;
    assert.ok(version);

    const served = await photo(jar);
    assert.equal(served.status, 200);
    assert.ok(isWebp(served.body), 'stored as a re-encoded WebP');
    assert.equal(served.headers.get('cache-control'), 'private, no-cache');
    assert.equal(served.headers.get('cross-origin-resource-policy'), 'same-origin');
    const etag = served.headers.get('etag');
    assert.ok(etag);
    const again = await site('/session/profile/photo', {
      jar,
      origin: null,
      headers: { 'Sec-Fetch-Site': 'same-origin', 'If-None-Match': etag },
    });
    assert.equal(again.status, 304);

    const replaced = await upload(jar, photoForm(testPng(200, 200, [10, 120, 60])));
    assert.equal(replaced.status, 200);
    assert.notEqual(dataOf(replaced).photo?.updatedAt, version);
    const newer = await photo(jar);
    assert.notEqual(newer.headers.get('etag'), etag);

    const removed = await site('/session/profile/photo', { method: 'DELETE', jar });
    assert.equal(removed.status, 200);
    assert.equal(dataOf(removed).photo, null);
    assert.equal((await photo(jar)).status, 404);
  });

  it('keeps each photo private to its owner', async () => {
    const owner = await register();
    const other = await register();
    assert.equal((await upload(owner.jar, photoForm(testPng()))).status, 200);
    assert.equal((await photo(other.jar)).status, 404);
    assert.equal((await photo(owner.jar)).status, 200);
    // Another site cannot embed it, even with the owner's cookies.
    const embedded = await site('/session/profile/photo', {
      jar: owner.jar,
      origin: null,
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(embedded.status, 403);
  });

  it('rejects other types by their content, broken and tiny images, and files over 5 MB', async () => {
    const { jar } = await register();
    const svg = await upload(
      jar,
      photoForm(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')),
    );
    assert.equal(svg.status, 415);
    assert.equal(errorOf(svg).code, 'FILE_TYPE_NOT_ALLOWED');
    const script = await upload(jar, photoForm(Buffer.from('#!/bin/sh\nrm -rf /\n')));
    assert.equal(script.status, 415);

    const png = testPng();
    const broken = await upload(jar, photoForm(Buffer.concat([png.subarray(0, 40), Buffer.alloc(200, 3)])));
    assert.equal(broken.status, 400);
    assert.equal(errorOf(broken).code, 'IMAGE_INVALID');
    const tiny = await upload(jar, photoForm(testPng(16, 16)));
    assert.equal(tiny.status, 400);
    assert.equal(errorOf(tiny).code, 'IMAGE_INVALID');

    const big = await upload(jar, photoForm(Buffer.concat([png, Buffer.alloc(5 * 1024 * 1024)])));
    assert.equal(big.status, 413);
    assert.equal(errorOf(big).code, 'PAYLOAD_TOO_LARGE');

    const wrongField = await upload(jar, photoForm(png, 'avatar'));
    assert.equal(wrongField.status, 400);
    assert.equal((await photo(jar)).status, 404, 'nothing was stored');
  });

  it('refuses uploads from other sites', async () => {
    const { jar } = await register();
    const res = await site('/session/profile/photo', {
      method: 'PUT',
      form: photoForm(testPng()),
      jar,
      origin: 'https://attacker.example',
    });
    assert.equal(res.status, 403);
    assert.equal((await photo(jar)).status, 404);
  });
});
