import { dec, formatInr, money, percent, ratio } from './money';

describe('finance money helpers', () => {
  it('keeps two decimals and exact arithmetic (no floating point)', () => {
    expect(money('430500')).toBe('430500.00');
    expect(money(dec('0.1').plus('0.2'))).toBe('0.30');
    expect(money(dec('1528550.00').minus('1528549.99'))).toBe('0.01');
  });

  it('rounds percentages half-up to one decimal (DESIGN §5.3)', () => {
    expect(percent(dec(1528550), dec(4510500))).toBe('33.9');
    expect(percent(dec(1130000), dec(2700000))).toBe('41.9');
    expect(percent(dec(310000), dec(360000))).toBe('86.1');
    expect(percent(dec(88550), dec(270000))).toBe('32.8');
    expect(percent(dec(310000), dec(800000))).toBe('38.8'); // 38.75 -> 38.8
    expect(percent(dec(1000), dec(16000))).toBe('6.3'); // 6.25 -> 6.3
    expect(percent(dec(0), dec(240000))).toBe('0.0');
    expect(percent(dec(5), dec(0))).toBeNull();
  });

  it('returns every percentage with its basis, and flags zero and >100 % denominators', () => {
    const r = ratio({
      numerator: { label: 'Net posted expenses', amount: dec(1528550) },
      denominator: {
        label: 'Total available funds',
        amount: dec(4510500),
        parts: { openingBalance: dec(1240500), receipts: dec(3270000) },
      },
      formula: 'NET_EXPENSES / (OPENING_BALANCE + RECEIPTS) × 100',
      basis: 'POSTED',
      includesOpeningBalance: true,
      lang: 'en',
    });
    expect(r).toEqual({
      percent: '33.9',
      numerator: { label: 'Net posted expenses', amount: '1528550.00' },
      denominator: {
        label: 'Total available funds',
        amount: '4510500.00',
        parts: { openingBalance: '1240500.00', receipts: '3270000.00' },
      },
      formula: 'NET_EXPENSES / (OPENING_BALANCE + RECEIPTS) × 100',
      basis: 'POSTED',
      includesOpeningBalance: true,
      notes: [],
    });
    const zero = ratio({
      numerator: { label: 'x', amount: dec(0) },
      denominator: { label: 'y', amount: dec(0) },
      formula: 'f',
      basis: 'PUBLISHED',
      includesOpeningBalance: false,
      lang: 'gu',
    });
    expect(zero.percent).toBeNull();
    expect(zero.notes.map((n) => n.code)).toEqual(['NOT_APPLICABLE', 'PUBLISHED_RECORDS_ONLY']);
    expect(zero.notes[1].text).toBe('માત્ર પ્રકાશિત નોંધો.');
    const over = ratio({
      numerator: { label: 'x', amount: dec(150) },
      denominator: { label: 'y', amount: dec(100) },
      formula: 'f',
      basis: 'POSTED',
      includesOpeningBalance: false,
      lang: 'en',
    });
    expect(over.percent).toBe('150.0');
    expect(over.notes.map((n) => n.code)).toEqual(['OVER_100']);
  });

  it('formats rupees with Indian grouping', () => {
    expect(formatInr('430500')).toBe('₹4,30,500.00');
    expect(formatInr('500000.00')).toBe('₹5,00,000.00');
    expect(formatInr('999')).toBe('₹999.00');
    expect(formatInr('29816800.5')).toBe('₹2,98,16,800.50');
  });
});
