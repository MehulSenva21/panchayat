/// <reference types="node" />
import { type Profile } from '@gp/types';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  describeOfficialError,
  describePermissions,
  isOfficialDirty,
  officialPatch,
  officialValues,
  scopeLabel,
  validateOfficial,
} from './profile-logic';

const GP = '0190a6d0-0000-7000-8000-000000000001';
const profile: Profile = {
  id: 'u1',
  phone: '+919876543210',
  fullName: 'Asha Patel',
  email: 'asha@example.in',
  gender: null,
  preferredLanguageCode: 'gu',
  home: { gramPanchayat: null, village: null, ward: null, locality: null },
  addressLine: null,
  pinCode: null,
  emailVerified: false,
  photo: null,
  roles: [
    {
      id: 'r1',
      role: 'PANCHAYAT_ADMIN',
      scopeLevel: 'PANCHAYAT',
      scopeKey: `PANCHAYAT:${GP}`,
      scopeName: 'Rampur',
      departmentId: null,
    },
  ],
  createdAt: '2026-12-08T10:00:00.000Z',
};

describe('official profile form', () => {
  it('sends only name, email and gender, clearing a stored email with null', () => {
    const values = { ...officialValues(profile), email: '', gender: 'FEMALE' as const };
    assert.deepEqual(officialPatch(values, profile), {
      fullName: 'Asha Patel',
      email: null,
      gender: 'FEMALE',
    });
  });

  it('validates like the API and requires a name', () => {
    assert.deepEqual(
      validateOfficial({ ...officialValues(profile), fullName: ' ' }, profile).fullName,
      'Enter your full name.',
    );
    assert.equal(
      validateOfficial({ ...officialValues(profile), email: 'nope' }, profile).email,
      'Enter a valid email address, or leave it empty.',
    );
    assert.deepEqual(validateOfficial(officialValues(profile), profile), {});
  });

  it('knows when there are unsaved changes', () => {
    assert.equal(isOfficialDirty(officialValues(profile), profile), false);
    assert.equal(isOfficialDirty({ ...officialValues(profile), fullName: 'Asha P.' }, profile), true);
  });

  it('maps a taken email and an ended session', () => {
    assert.deepEqual(describeOfficialError({ code: 'EMAIL_IN_USE', message: 'x' }).errors, {
      email: 'This email address is already used by another account.',
    });
    assert.equal(describeOfficialError({ code: 'SESSION_INVALID', message: 'x' }).signIn, true);
  });
});

describe('roles and access', () => {
  it('names scopes', () => {
    assert.equal(scopeLabel('PANCHAYAT', 'Rampur'), 'Gram Panchayat: Rampur');
    assert.equal(scopeLabel('DISTRICT', null), 'District');
    assert.equal(scopeLabel('NATIONAL', null), 'All of India');
  });

  it('describes permissions above own records, with the role place names', () => {
    const described = describePermissions(
      {
        'profile.manage-own': [{ level: 'SELF', id: null }],
        'finance.read': [{ level: 'PANCHAYAT', id: GP }],
        'content.publish': [
          { level: 'PANCHAYAT', id: GP },
          { level: 'PANCHAYAT', id: GP },
        ],
      },
      [{ key: 'finance.read', description: 'View finances' }],
      profile.roles,
    );
    assert.deepEqual(described, [
      { key: 'content.publish', description: 'content.publish', scopes: ['Gram Panchayat: Rampur'] },
      { key: 'finance.read', description: 'View finances', scopes: ['Gram Panchayat: Rampur'] },
    ]);
  });
});
