import { canAssignRole, isAdministratorRole } from './role-rules';

describe('role rules', () => {
  it('administrators assign only roles below their own level', () => {
    expect(canAssignRole('STATE_ADMIN', 'PANCHAYAT_ADMIN')).toBe(true);
    expect(canAssignRole('TALUKA_ADMIN', 'PANCHAYAT_ADMIN')).toBe(true);
    expect(canAssignRole('PANCHAYAT_ADMIN', 'TALATI')).toBe(true);
    expect(canAssignRole('PANCHAYAT_ADMIN', 'PANCHAYAT_ADMIN')).toBe(false);
    expect(canAssignRole('TALUKA_ADMIN', 'DISTRICT_ADMIN')).toBe(false);
    expect(canAssignRole('STATE_ADMIN', 'STATE_ADMIN')).toBe(false);
  });

  it('SUPER_ADMIN can appoint anyone, including another SUPER_ADMIN', () => {
    expect(canAssignRole('SUPER_ADMIN', 'SUPER_ADMIN')).toBe(true);
    expect(canAssignRole('SUPER_ADMIN', 'AUDITOR')).toBe(true);
  });

  it.each(['SARPANCH', 'UP_SARPANCH', 'TALATI', 'FINANCE_MANAGER', 'AUDITOR', 'DEPARTMENT_OFFICER'] as const)(
    'designation or staff role %s administers nothing',
    (role) => {
      expect(isAdministratorRole(role)).toBe(false);
      expect(canAssignRole(role, 'OPERATOR')).toBe(false);
      expect(canAssignRole(role, 'WARD_MEMBER')).toBe(false);
    },
  );

  it('nobody assigns the implicit VILLAGER role', () => {
    expect(canAssignRole('SUPER_ADMIN', 'VILLAGER')).toBe(false);
  });
});
