import { placeOfScopeNode, scopeColumns, scopeCovers, scopeKey } from './scope';

const place = { stateId: 'gj', districtId: 'anand', talukaId: 'borsad', gramPanchayatId: 'gp1' };

describe('scope', () => {
  it('covers places inside the scope only', () => {
    expect(scopeCovers({ level: 'NATIONAL', id: null }, place)).toBe(true);
    expect(scopeCovers({ level: 'STATE', id: 'gj' }, place)).toBe(true);
    expect(scopeCovers({ level: 'STATE', id: 'mh' }, place)).toBe(false);
    expect(scopeCovers({ level: 'DISTRICT', id: 'anand' }, place)).toBe(true);
    expect(scopeCovers({ level: 'TALUKA', id: 'other' }, place)).toBe(false);
    expect(scopeCovers({ level: 'PANCHAYAT', id: 'gp1' }, place)).toBe(true);
    expect(scopeCovers({ level: 'PANCHAYAT', id: 'gp2' }, place)).toBe(false);
  });

  it('never lets citizen (SELF) permissions cover an administrative place', () => {
    expect(scopeCovers({ level: 'SELF', id: null }, place)).toBe(false);
  });

  it('only NATIONAL covers the platform itself', () => {
    expect(scopeCovers({ level: 'NATIONAL', id: null }, {})).toBe(true);
    expect(scopeCovers({ level: 'STATE', id: 'gj' }, {})).toBe(false);
  });

  it('a Panchayat scope does not cover its taluka (no upward reach)', () => {
    const taluka = placeOfScopeNode('TALUKA', 'borsad', { stateId: 'gj', districtId: 'anand' });
    expect(scopeCovers({ level: 'PANCHAYAT', id: 'gp1' }, taluka)).toBe(false);
    expect(scopeCovers({ level: 'DISTRICT', id: 'anand' }, taluka)).toBe(true);
  });

  it('builds scope keys and columns like the database expects', () => {
    expect(scopeKey('NATIONAL', null)).toBe('NATIONAL:ALL');
    expect(scopeKey('PANCHAYAT', 'gp1')).toBe('PANCHAYAT:gp1');
    expect(scopeColumns('DISTRICT', 'anand')).toEqual({
      scopeLevel: 'DISTRICT',
      stateId: null,
      districtId: 'anand',
      talukaId: null,
      gramPanchayatId: null,
    });
  });
});
