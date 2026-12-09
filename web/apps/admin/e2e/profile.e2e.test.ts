/// <reference types="node" />
/**
 * An official's own profile (/profile) through the production build of the admin site against the
 * REAL API, PostgreSQL, Redis and local file storage (see web/scripts/e2e-local.mjs).
 */
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { testPng } from '@gp/session/testing';
import { type AccessSummary, type Profile } from '@gp/types';
import { STAFF, type Jar, api, signInReady, site, tokensOf } from './support';

const html = (body: unknown) => String(body).replaceAll('&amp;', '&');
const dataOf = (res: { body: unknown }) => (res.body as { data: Profile }).data;

describe('official profile (real API)', () => {
  let jar: Jar;
  let original: Profile;

  before(async () => {
    jar = await signInReady(STAFF.superAdmin.phone);
    const { access } = await tokensOf(jar);
    original = (await api('/citizen/me', { token: access })).body.data as Profile;
  });

  after(async () => {
    // Leave the shared official as the runner created them.
    await site('/session/profile', {
      method: 'PATCH',
      jar,
      body: { fullName: original.fullName ?? 'Super Admin', email: original.email },
    });
    await site('/session/profile/photo', { method: 'DELETE', jar });
  });

  it('is sent to sign in when signed out', async () => {
    const page = await site('/profile');
    assert.ok([303, 307, 308].includes(page.status));
    assert.match(page.location ?? '', /\/sign-in\?returnTo=%2Fprofile/);
  });

  it('shows the official their details, roles and permissions (read only)', async () => {
    const page = await site('/profile', { jar });
    assert.equal(page.status, 200);
    const text = html(page.body);
    assert.match(text, /My profile/);
    assert.match(text, /Roles and access/);
    assert.match(text, /Super administrator/);
    assert.match(text, /All of India/);
    assert.match(text, /They cannot be changed from your profile/);
    assert.ok(text.includes(STAFF.superAdmin.phone));
  });

  it('updates name and email, and adds a photo, through the admin site', async () => {
    const res = await site('/session/profile', {
      method: 'PATCH',
      jar,
      body: { fullName: 'Chief Administrator', email: `chief-${Date.now()}@example.in` },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(dataOf(res).fullName, 'Chief Administrator');
    assert.equal(dataOf(res).emailVerified, false);

    const form = new FormData();
    form.append('photo', new Blob([new Uint8Array(testPng(128, 128))]), 'me.png');
    const uploaded = await site('/session/profile/photo', { method: 'PUT', form, jar });
    assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
    const photo = await site('/session/profile/photo', {
      jar,
      origin: null,
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    });
    assert.equal(photo.status, 200);
    assert.equal(photo.headers.get('content-type'), 'image/webp');
  });

  it('cannot change their own roles, permissions or scope through the profile', async () => {
    const { access } = await tokensOf(jar);
    const before = (await api('/me/access', { token: access })).body.data as AccessSummary;
    // The site passes only profile fields on; the API refuses unknown fields if they ever arrive.
    const res = await site('/session/profile', {
      method: 'PATCH',
      jar,
      body: {
        fullName: 'Chief Administrator',
        roles: [],
        permissions: {},
        scopeLevel: 'PANCHAYAT',
        status: 'SUSPENDED',
      },
    });
    assert.equal(res.status, 200);
    const direct = await api('/citizen/me', {
      method: 'PATCH',
      token: access,
      body: { roles: [{ role: 'VILLAGER', scopeLevel: 'NATIONAL' }] },
    });
    assert.equal(direct.status, 400);
    const after = (await api('/me/access', { token: access })).body.data as AccessSummary;
    assert.deepEqual(after, before);
    assert.deepEqual(
      dataOf(res).roles.map((r) => r.role),
      ['SUPER_ADMIN'],
    );
  });
});
