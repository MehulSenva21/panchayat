/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type HistoryEntry,
  type OfficerRow,
  departmentOptionsQuery,
  describeHistory,
  describeOfficerError,
  formValues,
  listQuery,
  officerBody,
  transferBody,
  transferValues,
  typeBody,
  validateOfficerForm,
  validateTransfer,
  validateType,
} from './officers-logic';

const S = '0190a6d0-0000-7000-8000-000000000001';
const D = '0190a6d0-0000-7000-8000-000000000002';
const T = '0190a6d0-0000-7000-8000-000000000003';
const P = '0190a6d0-0000-7000-8000-000000000004';
const DEPT = '0190a6d0-0000-7000-8000-0000000000dd';
const TYPE = '0190a6d0-0000-7000-8000-0000000000ee';

const row = (over: Partial<OfficerRow> = {}): OfficerRow => ({
  id: '0190a6d0-0000-7000-8000-0000000000aa',
  employeeId: 'EMP/1',
  name: { en: 'Meena Desai' },
  displayName: 'Meena Desai',
  department: { id: DEPT, code: 'ROADS', name: 'Roads', isActive: true },
  officerType: { id: TYPE, code: 'ENG', name: 'Engineer' },
  designation: { en: 'Deputy Engineer' },
  displayDesignation: 'Deputy Engineer',
  jurisdiction: { level: 'TALUKA', id: T, name: 'Kadi' },
  place: { stateId: S, districtId: D, talukaId: T },
  officePhone: '+91 2762 222222',
  officeEmail: null,
  officeAddress: null,
  responsibilities: null,
  joiningDate: '2024-06-01',
  employmentType: 'PERMANENT',
  status: 'ACTIVE',
  hasPhoto: false,
  account: null,
  createdBy: null,
  createdAt: '2026-12-08T00:00:00.000Z',
  updatedAt: '2026-12-08T00:00:00.000Z',
  canManage: true,
  canManageAccess: true,
  ...over,
});

describe('officer list', () => {
  it('sends the deepest place, the department and a trimmed search', () => {
    const q = new URLSearchParams(
      listQuery(
        { search: ' emp ', status: 'ACTIVE', departmentId: DEPT, places: { STATE: S, DISTRICT: D } },
        3,
      ),
    );
    assert.equal(q.get('search'), 'emp');
    assert.equal(q.get('districtId'), D);
    assert.equal(q.get('stateId'), null);
    assert.equal(q.get('departmentId'), DEPT);
    assert.equal(q.get('page'), '3');
    assert.equal(
      departmentOptionsQuery({ STATE: S, DISTRICT: D, TALUKA: T, PANCHAYAT: P }),
      `stateId=${S}&districtId=${D}&talukaId=${T}`,
    );
  });
});

describe('officer profile form', () => {
  it('requires employee ID, name, designation, type, posting and department when adding', () => {
    const errors = validateOfficerForm(formValues(null), null);
    assert.deepEqual(Object.keys(errors).sort(), [
      'departmentId',
      'designation',
      'employeeId',
      'name',
      'officerTypeId',
      'place',
    ]);
  });

  it('builds the create body with the posting of the chosen level, and no account fields', () => {
    const values = {
      ...formValues(null),
      employeeId: ' EMP/2 ',
      nameEn: 'Ravi',
      designationGu: 'ઇજનેર',
      officerTypeId: TYPE,
      departmentId: DEPT,
      jurisdictionLevel: 'PANCHAYAT' as const,
      places: { STATE: S, DISTRICT: D, TALUKA: T, PANCHAYAT: P },
      officeEmail: 'Office@Example.gov.in',
    };
    assert.deepEqual(validateOfficerForm(values, null), {});
    const body = officerBody(values, null);
    assert.equal(body.employeeId, 'EMP/2');
    assert.equal(body.scopeId, P);
    assert.equal(body.officeEmail, 'office@example.gov.in');
    assert.deepEqual(body.designation, { gu: 'ઇજનેર' });
    assert.ok(!('phone' in body) && !('userId' in body));
  });

  it('on edit clears emptied fields, sends status only when changed, never the posting', () => {
    const editing = row();
    const body = officerBody({ ...formValues(editing), officePhone: '', status: 'ON_LEAVE' }, editing);
    assert.equal(body.officePhone, null);
    assert.equal(body.status, 'ON_LEAVE');
    assert.equal(body.scopeId, undefined);
    assert.equal(body.departmentId, undefined);
    assert.equal(officerBody(formValues(editing), editing).status, undefined);
  });
});

describe('transfer form', () => {
  it('needs a different posting or department and a reason', () => {
    const r = row();
    const same = transferValues(r);
    assert.ok(validateTransfer(same, r).form);
    assert.ok(validateTransfer(same, r).reason);
    const moved = {
      ...same,
      jurisdictionLevel: 'PANCHAYAT' as const,
      places: { ...same.places, PANCHAYAT: P },
      reason: ' New post ',
    };
    assert.deepEqual(validateTransfer(moved, r), {});
    assert.deepEqual(transferBody(moved), {
      departmentId: DEPT,
      jurisdictionLevel: 'PANCHAYAT',
      reason: 'New post',
      scopeId: P,
    });
  });
});

describe('officer messages and types', () => {
  it('describes errors and history', () => {
    assert.ok(describeOfficerError('OUT_OF_SCOPE').errors.place);
    assert.equal(describeOfficerError('SESSION_INVALID').signIn, true);
    assert.equal(describeOfficerError('CONFLICT', 'Taken').errors.form, 'Taken');
    const snap = (department: string, level: string, name: string) => ({
      department,
      officerType: 'Engineer',
      designation: 'Engineer',
      jurisdiction: { level, name },
      status: 'ACTIVE',
    });
    const entry: HistoryEntry = {
      id: '1',
      action: 'TRANSFERRED',
      at: '',
      effectiveFrom: '2026-12-01',
      by: null,
      reason: 'x',
      before: snap('Roads', 'TALUKA', 'Kadi'),
      after: snap('Roads', 'PANCHAYAT', 'Daran'),
    };
    assert.equal(
      describeHistory(entry),
      'Transferred from Roads, Taluka: Kadi to Roads, Gram Panchayat: Daran',
    );
    assert.equal(
      describeHistory({
        ...entry,
        action: 'STATUS_CHANGED',
        before: { ...entry.after, status: 'ACTIVE' },
        after: { ...entry.after, status: 'ON_LEAVE' },
      }),
      'Status: Active → On leave',
    );
  });

  it('validates officer types', () => {
    assert.deepEqual(
      Object.keys(
        validateType({ code: '', nameEn: '', nameGu: '', descriptionEn: '', descriptionGu: '' }, false),
      ).sort(),
      ['code', 'name'],
    );
    assert.deepEqual(
      typeBody(
        { code: ' eng ', nameEn: 'Engineer', nameGu: '', descriptionEn: '', descriptionGu: '' },
        false,
      ),
      {
        name: { en: 'Engineer' },
        code: 'ENG',
      },
    );
  });
});
