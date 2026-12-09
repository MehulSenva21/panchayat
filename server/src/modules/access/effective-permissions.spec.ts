import {
  computeEffectivePermissions,
  EffectivePermissions,
  type RolePermissionInput,
} from './effective-permissions';

const rp = (
  role: RolePermissionInput['role'],
  permissionKey: string,
  stateId: string | null = null,
  effect: 'GRANT' | 'REVOKE' = 'GRANT',
): RolePermissionInput => ({
  role,
  permissionKey,
  stateId,
  effect,
});

const defaults = [
  rp('TALATI', 'finance.create'),
  rp('TALATI', 'finance.publish'),
  rp('VILLAGER', 'grievances.submit'),
  rp('TALATI', 'finance.publish', 'gj', 'REVOKE'),
  rp('TALATI', 'reports.read', 'gj'),
  rp('TALATI', 'media.manage', 'mh'),
];

describe('computeEffectivePermissions', () => {
  const talati = {
    role: 'TALATI' as const,
    scope: { level: 'PANCHAYAT' as const, id: 'gp1' },
    stateId: 'gj',
  };

  it('applies platform defaults, then the state’s REVOKEs and GRANTs, limited to the assignment scope', () => {
    const result = new EffectivePermissions(computeEffectivePermissions([talati], 'gj', defaults, []));
    expect(result.has('finance.create')).toBe(true);
    expect(result.has('finance.publish')).toBe(false); // revoked in Gujarat
    expect(result.has('reports.read')).toBe(true); // granted in Gujarat
    expect(result.has('media.manage')).toBe(false); // another state's override
    expect(result.covers('finance.create', { stateId: 'gj', gramPanchayatId: 'gp1' })).toBe(true);
    expect(result.covers('finance.create', { stateId: 'gj', gramPanchayatId: 'gp2' })).toBe(false);
  });

  it('every user is a VILLAGER for their own data only', () => {
    const result = new EffectivePermissions(computeEffectivePermissions([], null, defaults, []));
    expect(result.has('grievances.submit')).toBe(true);
    expect(result.scopes('grievances.submit')).toEqual([{ level: 'SELF', id: null }]);
    expect(result.covers('grievances.submit', { gramPanchayatId: 'gp1' })).toBe(false);
    expect(result.data.roles).toEqual([]);
  });

  it('adds explicit grants with their own scope and merges duplicate scopes', () => {
    const result = new EffectivePermissions(
      computeEffectivePermissions([talati], 'gj', defaults, [
        { permission: 'localization.rules.manage', scope: { level: 'STATE', id: 'gj' } },
        { permission: 'finance.create', scope: { level: 'PANCHAYAT', id: 'gp1' } },
      ]),
    );
    expect(result.covers('localization.rules.manage', { stateId: 'gj' })).toBe(true);
    expect(result.scopes('finance.create')).toHaveLength(1);
  });

  it('does not give a role permissions it was never granted (no designation-based administration)', () => {
    const result = new EffectivePermissions(computeEffectivePermissions([talati], 'gj', defaults, []));
    expect(result.has('roles.assign')).toBe(false);
    expect(result.has('users.manage')).toBe(false);
  });
});
