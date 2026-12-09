import { panchayatFilters } from './scope-filter';

describe('panchayatFilters', () => {
  it('maps each administrative scope to its Panchayats', () => {
    expect(
      panchayatFilters([
        { level: 'STATE', id: 's' },
        { level: 'DISTRICT', id: 'd' },
        { level: 'TALUKA', id: 't' },
        { level: 'PANCHAYAT', id: 'p', departmentId: 'dep' },
      ]),
    ).toEqual([{ stateId: 's' }, { districtId: 'd' }, { talukaId: 't' }, { id: 'p' }]);
  });

  it('national scope covers everything', () => {
    expect(
      panchayatFilters([
        { level: 'PANCHAYAT', id: 'p' },
        { level: 'NATIONAL', id: null },
      ]),
    ).toEqual([{}]);
  });

  it('citizen (SELF) scope covers no Panchayat', () => {
    expect(panchayatFilters([{ level: 'SELF', id: null }])).toBeNull();
    expect(panchayatFilters([])).toBeNull();
  });
});
