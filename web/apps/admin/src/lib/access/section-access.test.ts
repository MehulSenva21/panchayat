/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type AccessSummary } from '@gp/types';
import { SECTION_PERMISSIONS, canOpenSection, isStaffAccess, visibleSections } from './section-access';

const HREFS = ['/', ...Object.keys(SECTION_PERMISSIONS)];

const citizen: AccessSummary = {
  roles: [{ role: 'VILLAGER', scope: { level: 'SELF', id: null } }],
  permissions: {
    'profile.manage-own': [{ level: 'SELF', id: null }],
    'grievances.submit': [{ level: 'SELF', id: null }],
  },
  session: { authMethod: 'OTP_SMS' },
};
const financeManager: AccessSummary = {
  roles: [{ role: 'FINANCE_MANAGER', scope: { level: 'PANCHAYAT', id: 'gp-1' } }],
  permissions: {
    ...citizen.permissions,
    'finance.read': [{ level: 'PANCHAYAT', id: 'gp-1' }],
    'reports.read': [{ level: 'PANCHAYAT', id: 'gp-1' }],
  },
  session: { authMethod: 'STAFF_OTP' },
};

describe('section access (display only)', () => {
  it('treats only permissions above SELF as administrative, like the API', () => {
    assert.equal(isStaffAccess(citizen), false);
    assert.equal(isStaffAccess(financeManager), true);
    assert.equal(isStaffAccess({ roles: [], permissions: {}, session: { authMethod: 'STAFF_OTP' } }), false);
  });

  it('shows a citizen nothing, not even the dashboard', () => {
    assert.deepEqual(visibleSections(citizen, HREFS), []);
  });

  it('shows an official the dashboard and only the sections their permissions cover', () => {
    assert.deepEqual(visibleSections(financeManager, HREFS), ['/', '/finance', '/reports']);
    assert.equal(canOpenSection(financeManager, '/audit-logs'), false);
    assert.equal(canOpenSection(financeManager, '/users'), false);
  });

  it('does not count a SELF-scoped grant of an admin permission', () => {
    const odd: AccessSummary = {
      roles: [],
      permissions: { ...financeManager.permissions, 'audit.read': [{ level: 'SELF', id: null }] },
      session: { authMethod: 'STAFF_OTP' },
    };
    assert.equal(canOpenSection(odd, '/audit-logs'), false);
  });

  it('never offers an unknown section', () => {
    assert.equal(canOpenSection(financeManager, '/anything'), false);
  });

  it('maps every section to permissions that exist in the API catalogue', () => {
    const catalogue = new Set([
      'announcements.manage',
      'announcements.publish',
      'audit.read',
      'content.approve',
      'content.create',
      'content.publish',
      'content.read-unpublished',
      'content.submit',
      'content.verify',
      'departments.manage',
      'files.read-private',
      'finance.accounts.manage',
      'finance.approve',
      'finance.categories.manage',
      'finance.create',
      'finance.post',
      'finance.publish',
      'finance.read',
      'finance.transfer',
      'finance.year.close',
      'geography.manage',
      'grievances.acknowledge',
      'grievances.act',
      'grievances.assign',
      'grievances.read',
      'grievances.resolve',
      'grievances.submit',
      'localization.languages.manage',
      'localization.rules.manage',
      'media.manage',
      'media.publish',
      'notifications.broadcast',
      'panchayat.profile.manage',
      'permissions.configure',
      'permissions.grant',
      'profile.manage-own',
      'projects.manage',
      'projects.publish',
      'reports.read',
      'roles.assign',
      'translations.edit',
      'users.manage',
      'users.read',
    ]);
    for (const [href, keys] of Object.entries(SECTION_PERMISSIONS)) {
      for (const key of keys) assert.ok(catalogue.has(key), `${href}: ${key}`);
    }
  });
});
