/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type DepartmentRow,
  departmentBody,
  describeDepartmentError,
  describeHistory,
  formValues,
  isMove,
  listQuery,
  validateDepartmentForm,
} from './departments-logic';

const S = '0190a6d0-0000-7000-8000-000000000001';
const D = '0190a6d0-0000-7000-8000-000000000002';
const D2 = '0190a6d0-0000-7000-8000-000000000003';

const row = (over: Partial<DepartmentRow> = {}): DepartmentRow => ({
  id: '0190a6d0-0000-7000-8000-0000000000aa',
  code: 'WATER',
  level: 'DISTRICT',
  area: { id: D, name: 'Mehsana' },
  place: { stateId: S, districtId: D },
  name: { en: 'Water Supply', gu: 'પાણી પુરવઠા' },
  displayName: 'Water Supply',
  description: null,
  phone: '+91 2762 222222',
  email: null,
  website: null,
  hasLogo: false,
  isActive: true,
  reviewStatus: 'CONFIRMED',
  legacyName: null,
  mergedInto: null,
  counts: { officers: 0 },
  createdBy: null,
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
  canManage: true,
  ...over,
});

describe('department list query', () => {
  it('sends paging, status, trimmed search and the level only when chosen', () => {
    const q = new URLSearchParams(listQuery({ search: '  water ', status: 'active', level: 'all' }, 2));
    assert.equal(q.get('page'), '2');
    assert.equal(q.get('search'), 'water');
    assert.equal(q.get('level'), null);
    assert.equal(
      new URLSearchParams(listQuery({ search: '', status: 'all', level: 'STATE' }, 1)).get('level'),
      'STATE',
    );
  });
});

describe('department form', () => {
  it('requires a code, a name and the area for non-national levels', () => {
    const values = { ...formValues(null), level: 'DISTRICT' as const };
    const errors = validateDepartmentForm(values, null);
    assert.ok(errors.code && errors.name && errors.area);
    const national = { ...formValues(null), code: 'health', nameEn: 'Health', level: 'NATIONAL' as const };
    assert.deepEqual(validateDepartmentForm(national, null), {});
  });

  it('checks phone, email and https web address', () => {
    const values = {
      ...formValues(row()),
      phone: 'call me',
      email: 'nope',
      website: 'http://example.gov.in',
    };
    const errors = validateDepartmentForm(values, row());
    assert.ok(errors.phone && errors.email && errors.website);
  });

  it('builds the create body with an upper-case code and the area of the chosen level', () => {
    const values = {
      ...formValues(null),
      code: ' water-1 ',
      nameEn: ' Water ',
      level: 'DISTRICT' as const,
      area: { STATE: S, DISTRICT: D },
      email: 'w@example.gov.in',
    };
    assert.deepEqual(departmentBody(values, null), {
      name: { en: 'Water' },
      email: 'w@example.gov.in',
      code: 'WATER-1',
      level: 'DISTRICT',
      scopeId: D,
    });
  });

  it('on edit clears emptied fields and sends level, area and reason only for a move', () => {
    const editing = row();
    const same = { ...formValues(editing), phone: '' };
    const body = departmentBody(same, editing);
    assert.equal(body.phone, null);
    assert.equal(body.description, null);
    assert.equal(body.level, undefined);
    assert.equal(body.code, undefined);

    const moved = { ...formValues(editing), area: { STATE: S, DISTRICT: D2 } };
    assert.equal(isMove(editing, moved), true);
    assert.ok(validateDepartmentForm(moved, editing).reason);
    const withReason = { ...moved, reason: ' Split district ' };
    assert.deepEqual(validateDepartmentForm(withReason, editing), {});
    assert.deepEqual(
      {
        level: departmentBody(withReason, editing).level,
        scopeId: departmentBody(withReason, editing).scopeId,
        reason: departmentBody(withReason, editing).reason,
      },
      { level: 'DISTRICT', scopeId: D2, reason: 'Split district' },
    );
    const toNational = { ...formValues(editing), level: 'NATIONAL' as const, reason: 'Countrywide' };
    assert.equal(departmentBody(toNational, editing).scopeId, undefined);
    assert.equal(departmentBody(toNational, editing).level, 'NATIONAL');
  });
});

describe('department errors and history', () => {
  it('puts scope errors next to the area and asks to sign in when the session ended', () => {
    assert.ok(describeDepartmentError('OUT_OF_SCOPE').errors.area);
    assert.equal(describeDepartmentError('SESSION_INVALID').signIn, true);
    assert.ok(describeDepartmentError('CONFLICT').errors.form);
  });

  it('describes history entries', () => {
    const base = { at: '', by: null, reason: null, before: null, after: null, fields: [] as string[] };
    assert.equal(describeHistory({ ...base, kind: 'created', action: 'departments.insert' }), 'Added');
    assert.equal(
      describeHistory({ ...base, kind: 'logo', action: 'departments.logo-remove' }),
      'Logo removed',
    );
    assert.equal(
      describeHistory({
        ...base,
        kind: 'updated',
        action: 'departments.update',
        fields: ['phone', 'isActive'],
      }),
      'Changed phone, status',
    );
    assert.equal(
      describeHistory({
        ...base,
        kind: 'reclassification',
        action: 'RECLASSIFIED',
        before: { level: 'STATE', scopeId: S },
        after: { level: 'DISTRICT', scopeId: D },
      }),
      'Moved from state to district level',
    );
  });
});
