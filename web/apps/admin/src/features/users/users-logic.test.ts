/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  appointmentBody,
  departmentOptionsQuery,
  describeAppointError,
  describeFindError,
  describeRevokeError,
  emptyAppointment,
  offeredRoles,
  validateAppointment,
} from './users-logic';

const STATE = '0190a6d0-0000-7000-8000-000000000001';
const DISTRICT = '0190a6d0-0000-7000-8000-000000000002';
const TALUKA = '0190a6d0-0000-7000-8000-000000000003';
const GP = '0190a6d0-0000-7000-8000-000000000004';

describe('users & roles: appointment form', () => {
  it('offers department officers (with a department) and leaves out roles with no level', () => {
    const offered = offeredRoles([
      { role: 'OPERATOR', scopeLevels: ['PANCHAYAT'] },
      { role: 'DEPARTMENT_OFFICER', scopeLevels: ['PANCHAYAT'] },
      { role: 'AUDITOR', scopeLevels: [] },
    ]);
    assert.deepEqual(
      offered.map((r) => r.role),
      ['OPERATOR', 'DEPARTMENT_OFFICER'],
    );
  });

  it('a department officer needs the department, which is sent with the appointment', () => {
    const values = {
      ...emptyAppointment('98765 43210'),
      role: 'DEPARTMENT_OFFICER' as const,
      scopeLevel: 'TALUKA' as const,
      places: { STATE, DISTRICT, TALUKA },
    };
    assert.deepEqual(validateAppointment(values), { department: 'Choose the department.' });
    const DEPT = '0190a6d0-0000-7000-8000-0000000000dd';
    assert.equal(appointmentBody({ ...values, departmentId: DEPT }).departmentId, DEPT);
    assert.equal(
      departmentOptionsQuery(values.places),
      `stateId=${STATE}&districtId=${DISTRICT}&talukaId=${TALUKA}`,
    );
    assert.ok(describeAppointError('INVALID_REFERENCE').errors.department);
  });

  it('requires a number, a role, a level and the place at that level', () => {
    assert.deepEqual(Object.keys(validateAppointment(emptyAppointment())).sort(), [
      'phone',
      'role',
      'scopeLevel',
    ]);
    const missingPlace = {
      ...emptyAppointment('98765 43210'),
      role: 'OPERATOR' as const,
      scopeLevel: 'PANCHAYAT' as const,
      places: { STATE, DISTRICT, TALUKA },
    };
    assert.deepEqual(validateAppointment(missingPlace), {
      place: 'Choose the place where the role applies.',
    });
    assert.deepEqual(
      validateAppointment({ ...missingPlace, places: { ...missingPlace.places, PANCHAYAT: GP } }),
      {},
    );
    assert.ok(validateAppointment({ ...missingPlace, phone: 'call me' }).phone);
    assert.ok(validateAppointment({ ...missingPlace, fullName: 'x'.repeat(151) }).fullName);
  });

  it('sends only the place at the role level, and no empty name', () => {
    const body = appointmentBody({
      phone: ' +91 98765 43210 ',
      fullName: '  ',
      role: 'TALUKA_ADMIN',
      scopeLevel: 'TALUKA',
      places: { STATE, DISTRICT, TALUKA },
      departmentId: '',
    });
    assert.deepEqual(body, {
      phone: '+91 98765 43210',
      role: 'TALUKA_ADMIN',
      scopeLevel: 'TALUKA',
      scopeId: TALUKA,
    });
    assert.deepEqual(
      appointmentBody({
        phone: '9876543210',
        fullName: ' Meena ',
        role: 'SUPER_ADMIN',
        scopeLevel: 'NATIONAL',
        places: {},
        departmentId: '',
      }),
      { phone: '9876543210', fullName: 'Meena', role: 'SUPER_ADMIN', scopeLevel: 'NATIONAL' },
    );
  });
});

describe('users & roles: API answers', () => {
  it('puts appointment refusals next to the field they concern', () => {
    assert.ok(describeAppointError('FULL_NAME_REQUIRED').errors.fullName);
    assert.ok(describeAppointError('INVALID_PHONE').errors.phone);
    assert.ok(describeAppointError('ROLE_NOT_ASSIGNABLE').errors.role);
    assert.ok(describeAppointError('OUT_OF_SCOPE').errors.place);
    assert.ok(describeAppointError('CONFLICT').errors.form);
    assert.equal(describeAppointError('SESSION_INVALID').signIn, true);
    assert.ok(describeAppointError('SOMETHING_NEW').errors.form);
  });

  it('does not say whether a number outside the area has an account', () => {
    const view = describeFindError('NOT_FOUND');
    assert.equal(view.notFound, true);
    assert.match(view.message, /in the area you administer/);
    assert.equal(describeFindError('ACCOUNT_SUSPENDED').signIn, true);
  });

  it('explains revocation refusals', () => {
    assert.match(describeRevokeError('VALIDATION_FAILED'), /reason/);
    assert.match(describeRevokeError('FORBIDDEN'), /not allowed/);
    assert.match(describeRevokeError('NOT_FOUND'), /already been revoked/);
  });
});
