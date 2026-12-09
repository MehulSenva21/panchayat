import { checkConstraintName, mapDbRuleMessage } from './finance-errors';

describe('finance DB rule mapping', () => {
  it('maps SCHEME_FUNDS_EXCEEDED with parsed amounts and no internal text', () => {
    const mapped = mapDbRuleMessage(
      'SCHEME_FUNDS_EXCEEDED: scheme 0193a2b4-0000-7000-8000-000000000001 has 430500.00 available, requested 500000.00',
    );
    expect(mapped).toEqual({
      status: 422,
      code: 'SCHEME_FUNDS_EXCEEDED',
      message: 'The scheme has ₹4,30,500.00 available; this entry needs ₹5,00,000.00.',
      details: {
        schemeId: '0193a2b4-0000-7000-8000-000000000001',
        available: '430500.00',
        requested: '500000.00',
      },
    });
  });

  it('maps ACCOUNT_BALANCE_INSUFFICIENT (insufficient fund balance)', () => {
    const mapped = mapDbRuleMessage(
      'ACCOUNT_BALANCE_INSUFFICIENT: account 0193a2b4-0000-7000-8000-000000000002 would go below zero from 2026-05-01 (lowest balance 87750.00, outflow 95000.00)',
    );
    expect(mapped?.code).toBe('ACCOUNT_BALANCE_INSUFFICIENT');
    expect(mapped?.status).toBe(422);
    expect(mapped?.details).toEqual({
      fundAccountId: '0193a2b4-0000-7000-8000-000000000002',
      fromDate: '2026-05-01',
      lowestBalance: '87750.00',
      requested: '95000.00',
    });
  });

  it('maps closed year, immutability, sanction and closing rules with their statuses', () => {
    expect(
      mapDbRuleMessage(
        'FINANCIAL_YEAR_CLOSED: 2026-27 is closed; only reversals and adjustments may be posted into it',
      ),
    ).toMatchObject({
      status: 409,
      code: 'FINANCIAL_YEAR_CLOSED',
      details: { financialYear: '2026-27' },
    });
    expect(
      mapDbRuleMessage('ENTRY_POSTED_IMMUTABLE: expenses x is posted and cannot be changed (UPDATE)'),
    ).toMatchObject({
      status: 409,
      code: 'ENTRY_POSTED_IMMUTABLE',
    });
    expect(
      mapDbRuleMessage(
        'RELEASE_EXCEEDS_SANCTION: releases would total 2400000.01 against a sanction of 2400000.00',
      ),
    ).toMatchObject({
      code: 'RELEASE_EXCEEDS_SANCTION',
      details: { releasedTotal: '2400000.01', sanctioned: '2400000.00' },
    });
    expect(
      mapDbRuleMessage(
        'YEAR_CLOSING_BLOCKED: 1 entries dated in 2026-27 are not posted; post or delete them first',
      ),
    ).toMatchObject({
      code: 'YEAR_CLOSING_BLOCKED',
      details: { pendingCount: 1, financialYear: '2026-27' },
    });
    expect(
      mapDbRuleMessage(
        'REVERSAL_MISMATCH: a reversal must have the same paymentDate as the expenses entry it reverses',
      ),
    ).toMatchObject({
      code: 'REVERSAL_MISMATCH',
      details: { field: 'paymentDate' },
    });
  });

  it('maps separation of duties and invalid reversals; leaves other text alone', () => {
    expect(
      mapDbRuleMessage('Separation of duties: the submitter cannot approved their own submission'),
    ).toMatchObject({
      status: 403,
      code: 'SELF_APPROVAL_NOT_ALLOWED',
    });
    expect(
      mapDbRuleMessage('Only a POSTED expenses entry can be reversed; edit or delete the draft instead')
        ?.code,
    ).toBe('REVERSAL_INVALID');
    expect(mapDbRuleMessage('UNKNOWN_CODE: something')).toBeNull();
    expect(mapDbRuleMessage('Administrative permission users.manage cannot be granted')).toBeNull();
    expect(mapDbRuleMessage(undefined)).toBeNull();
  });

  it('extracts only the constraint name of a plain CHECK violation', () => {
    expect(
      checkConstraintName(
        'new row for relation "expenses" violates check constraint "expenses_adjustment_check"',
      ),
    ).toBe('expenses_adjustment_check');
    expect(checkConstraintName('Some rule')).toBeNull();
  });
});
