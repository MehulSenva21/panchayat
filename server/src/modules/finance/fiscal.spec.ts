import {
  dateRange,
  financialYearRange,
  fyEnd,
  fyStart,
  indianFinancialYear,
  isValidFinancialYear,
  monthEnd,
  monthRange,
  previousFinancialYear,
  todayInIndia,
} from './fiscal';

describe('Indian financial-year helpers', () => {
  it('splits the year on 1 April (31 March and 1 April fall in different years)', () => {
    expect(indianFinancialYear('2027-03-31')).toBe('2026-27');
    expect(indianFinancialYear('2027-04-01')).toBe('2027-28');
    expect(indianFinancialYear('2099-12-31')).toBe('2099-00');
    expect(fyStart('2026-27')).toBe('2026-04-01');
    expect(fyEnd('2026-27')).toBe('2027-03-31');
    expect(previousFinancialYear('2026-27')).toBe('2025-26');
  });

  it('validates the FY label', () => {
    expect(isValidFinancialYear('2026-27')).toBe(true);
    expect(isValidFinancialYear('2099-00')).toBe(true);
    expect(isValidFinancialYear('2026-28')).toBe(false);
  });

  it('enumerates days, months and years (leap day included)', () => {
    expect(dateRange('2028-02-28', '2028-03-01')).toEqual(['2028-02-28', '2028-02-29', '2028-03-01']);
    expect(monthRange('2026-11-15', '2027-02-01')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(monthEnd('2028-02')).toBe('2028-02-29');
    expect(financialYearRange('2025-03-31', '2026-04-01')).toEqual(['2024-25', '2025-26', '2026-27']);
  });

  it("uses India's date for 'today'", () => {
    expect(todayInIndia(new Date('2027-03-31T19:00:00Z'))).toBe('2027-04-01');
  });
});
