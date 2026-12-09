/// <reference types="node" />
/**
 * Users & Roles (/users): finding a person, appointing an official by mobile number and revoking a
 * role, through the production build of the admin site against the REAL API, PostgreSQL and Redis
 * (see web/scripts/e2e-local.mjs). Not covered: a real browser (clicks, rendering).
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { type AppointmentResult, type AssignableRole, type PersonLookup } from '@gp/types';
import {
  GEOGRAPHY,
  STAFF,
  type Jar,
  api,
  errorOf,
  newPhone,
  registerCitizen,
  requestCode,
  signInReady,
  site,
  tokensOf,
} from './support';

const html = (body: unknown) => String(body).replaceAll('&amp;', '&');
const isRedirect = (status: number) => [303, 307, 308].includes(status);

describe('users & roles (real API)', () => {
  let admin: Jar;

  before(async () => {
    admin = await signInReady(STAFF.superAdmin.phone);
  });

  const find = (jar: Jar, phone: string) => site('/session/people/find', { body: { phone }, jar });
  const appoint = (jar: Jar, body: object) => site('/session/officials', { body, jar });

  it('is sent to sign in when signed out, and the session routes refuse without a session', async () => {
    const page = await site('/users');
    assert.ok(isRedirect(page.status));
    assert.match(page.location ?? '', /\/sign-in\?returnTo=%2Fusers/);
    const res = await appoint(new Map(), {
      phone: newPhone(),
      fullName: 'X',
      role: 'OPERATOR',
      scopeLevel: 'NATIONAL',
    });
    assert.equal(res.status, 401);
  });

  it('shows the page with what the super administrator may appoint', async () => {
    const page = await site('/users', { jar: admin });
    assert.equal(page.status, 200);
    const text = html(page.body);
    assert.match(text, /Users &amp; Roles|Users & Roles/);
    assert.match(text, /Find a person/);
    assert.match(text, /Appoint an official/);
    assert.match(text, /Panchayat administrator/);
    assert.doesNotMatch(text, /This module has not been built yet/);
    const { access } = await tokensOf(admin);
    const roles = (await api('/admin/officials/assignable-roles', { token: access })).body
      .data as AssignableRole[];
    assert.ok(roles.some((r) => r.role === 'SUPER_ADMIN'));
  });

  it('appoints a new number as a Panchayat administrator, who can then sign in and appoint in their Panchayat only', async () => {
    const phone = newPhone();
    const res = await appoint(admin, {
      phone,
      fullName: 'Kiran Shah',
      role: 'PANCHAYAT_ADMIN',
      scopeLevel: 'PANCHAYAT',
      scopeId: GEOGRAPHY.gramPanchayatId,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const result = (res.body as { data: AppointmentResult }).data;
    assert.equal(result.accountCreated, true);
    assert.equal(result.assignment.role, 'PANCHAYAT_ADMIN');
    assert.ok(!JSON.stringify(res.body).includes(phone.slice(3)), 'the number comes back masked');

    // The new official signs in to the admin site (SMS code only) and sees Users & Roles.
    const official = await signInReady(phone);
    const page = await site('/users', { jar: official });
    assert.equal(page.status, 200);
    assert.match(html(page.body), /Appoint an official/);
    assert.doesNotMatch(html(page.body), /Super administrator<\/option>/);

    // Within their Panchayat: allowed. A peer administrator or a higher role: refused by the API.
    const operator = await appoint(official, {
      phone: newPhone(),
      fullName: 'Ravi Operator',
      role: 'OPERATOR',
      scopeLevel: 'PANCHAYAT',
      scopeId: GEOGRAPHY.gramPanchayatId,
    });
    assert.equal(operator.status, 201, JSON.stringify(operator.body));
    const peer = await appoint(official, {
      phone: newPhone(),
      fullName: 'Peer',
      role: 'PANCHAYAT_ADMIN',
      scopeLevel: 'PANCHAYAT',
      scopeId: GEOGRAPHY.gramPanchayatId,
    });
    assert.equal(peer.status, 403);
    assert.equal(errorOf(peer).code, 'ROLE_NOT_ASSIGNABLE');
    const wider = await appoint(official, {
      phone: newPhone(),
      fullName: 'Wider',
      role: 'AUDITOR', // may be held at taluka level, but the taluka is wider than their Panchayat
      scopeLevel: 'TALUKA',
      scopeId: GEOGRAPHY.talukaId,
    });
    assert.equal(wider.status, 403);
    assert.equal(errorOf(wider).code, 'OUT_OF_SCOPE');
    // Nobody appoints themselves.
    const self = await appoint(official, {
      phone,
      role: 'OPERATOR',
      scopeLevel: 'PANCHAYAT',
      scopeId: GEOGRAPHY.gramPanchayatId,
    });
    assert.equal(self.status, 403);
  });

  it('gives an existing citizen a role without a second account, then revokes it with a reason', async () => {
    const phone = newPhone();
    const citizen = await registerCitizen(phone);
    const res = await appoint(admin, {
      phone,
      fullName: 'Ignored For Existing Accounts',
      role: 'CONTENT_MANAGER',
      scopeLevel: 'PANCHAYAT',
      scopeId: GEOGRAPHY.gramPanchayatId,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const result = (res.body as { data: AppointmentResult }).data;
    assert.equal(result.accountCreated, false);
    assert.equal(result.user.id, citizen.id);

    const found = await find(admin, phone);
    assert.equal(found.status, 200, JSON.stringify(found.body));
    const person = (found.body as { data: PersonLookup }).data;
    assert.equal(person.id, citizen.id);
    assert.notEqual(person.fullName, 'Ignored For Existing Accounts');
    assert.equal(person.roleAssignments.length, 1);
    const role = person.roleAssignments[0]!;
    assert.equal(role.role, 'CONTENT_MANAGER');
    assert.equal(role.scopeName, 'Sample Gram');

    const noReason = await site(`/session/role-assignments/${role.id}/revoke`, {
      body: { reason: '' },
      jar: admin,
    });
    assert.equal(noReason.status, 400);
    const revoked = await site(`/session/role-assignments/${role.id}/revoke`, {
      body: { reason: 'Appointed by mistake' },
      jar: admin,
    });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    const after = (await find(admin, phone)).body as { data: PersonLookup };
    assert.deepEqual(after.data.roleAssignments, []);

    // Without a role, the person cannot sign in to the admin site again.
    const code = await requestCode(phone);
    const refused = await site('/session/otp/verify', { body: { phone, code } });
    assert.equal(refused.status, 403);
    assert.equal(errorOf(refused).code, 'NO_ADMIN_ACCESS');
  });

  it('a finance manager may not open Users & Roles nor appoint anyone', async () => {
    const finance = await signInReady(STAFF.financeManager.phone);
    const page = await site('/users', { jar: finance });
    assert.equal(page.status, 200);
    assert.match(html(page.body), /You do not have access to this section/);
    assert.doesNotMatch(html(page.body), /Appoint an official/);
    const res = await appoint(finance, {
      phone: newPhone(),
      fullName: 'X',
      role: 'OPERATOR',
      scopeLevel: 'PANCHAYAT',
      scopeId: GEOGRAPHY.gramPanchayatId,
    });
    assert.equal(res.status, 403);
  });

  it('a number with no account is not found, and the session route refuses other sites', async () => {
    const res = await find(admin, newPhone());
    assert.equal(res.status, 404);
    const cross = await site('/session/people/find', {
      body: { phone: STAFF.financeManager.phone },
      jar: admin,
      origin: 'https://attacker.example',
    });
    assert.equal(cross.status, 403);
  });
});
