import { Prisma } from '../../generated/prisma/client';
import { type LanguageCode } from '../../common/i18n/localized-text';

/**
 * Exact money arithmetic for API responses. Amounts arrive from PostgreSQL as numeric text and are handled as
 * decimal.js values (never JS numbers); they leave as strings with two decimals (DESIGN §6, FINANCE-DASHBOARD §3.2).
 */
export const Decimal = Prisma.Decimal;
export type Decimal = Prisma.Decimal;

export const ZERO = new Decimal(0);

export function dec(value: string | number | Decimal | null | undefined): Decimal {
  if (value === null || value === undefined) return ZERO;
  return value instanceof Decimal ? value : new Decimal(value);
}

/** "1528550.00" */
export function money(value: string | number | Decimal | null | undefined): string {
  return dec(value).toFixed(2);
}

export function sum(values: Iterable<Decimal>): Decimal {
  let total = ZERO;
  for (const value of values) total = total.plus(value);
  return total;
}

/** Percent of numerator / denominator, rounded half-up to one decimal ("33.9"); null when the denominator is 0. */
export function percent(numerator: Decimal, denominator: Decimal): string | null {
  if (denominator.isZero()) return null;
  return numerator.times(100).dividedBy(denominator).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1);
}

export type Basis = 'POSTED' | 'PUBLISHED';

export interface RatioNote {
  code: 'NOT_APPLICABLE' | 'OVER_100' | 'OPENING_NOT_ATTRIBUTABLE' | 'PUBLISHED_RECORDS_ONLY';
  text: string;
}

/** D6: every percentage carries its numerator, denominator, formula and basis (DESIGN §6.3). */
export interface Ratio {
  percent: string | null;
  numerator: { label: string; amount: string };
  denominator: { label: string; amount: string; parts?: Record<string, string> };
  formula: string;
  basis: Basis;
  includesOpeningBalance: boolean;
  notes: RatioNote[];
}

const NOTE_TEXT: Record<RatioNote['code'], Record<LanguageCode, string>> = {
  NOT_APPLICABLE: {
    en: 'Not applicable: there are no funds to compare against.',
    gu: 'લાગુ પડતું નથી: સરખામણી માટે કોઈ ભંડોળ નથી.',
  },
  OVER_100: {
    en: 'Spending is above the available funds for this basis.',
    gu: 'આ આધાર પર ખર્ચ ઉપલબ્ધ ભંડોળ કરતાં વધુ છે.',
  },
  OPENING_NOT_ATTRIBUTABLE: {
    en: 'Opening balances cannot be attributed to this source; current-year receipts only.',
    gu: 'શરૂઆતની સિલક આ સ્ત્રોતને ફાળવી શકાતી નથી; ફક્ત ચાલુ વર્ષની આવક.',
  },
  PUBLISHED_RECORDS_ONLY: {
    en: 'Published records only.',
    gu: 'માત્ર પ્રકાશિત નોંધો.',
  },
};

export function note(code: RatioNote['code'], lang: LanguageCode): RatioNote {
  return { code, text: NOTE_TEXT[code][lang] };
}

export interface RatioInput {
  numerator: { label: string; amount: Decimal };
  denominator: { label: string; amount: Decimal; parts?: Record<string, Decimal> };
  formula: string;
  basis: Basis;
  includesOpeningBalance: boolean;
  notes?: RatioNote['code'][];
  lang: LanguageCode;
}

export function ratio(input: RatioInput): Ratio {
  const value = percent(input.numerator.amount, input.denominator.amount);
  const codes = [...(input.notes ?? [])];
  if (value === null) codes.push('NOT_APPLICABLE');
  else if (new Decimal(value).greaterThan(100)) codes.push('OVER_100');
  if (input.basis === 'PUBLISHED') codes.push('PUBLISHED_RECORDS_ONLY');
  return {
    percent: value,
    numerator: { label: input.numerator.label, amount: money(input.numerator.amount) },
    denominator: {
      label: input.denominator.label,
      amount: money(input.denominator.amount),
      ...(input.denominator.parts
        ? {
            parts: Object.fromEntries(
              Object.entries(input.denominator.parts).map(([key, amount]) => [key, money(amount)]),
            ),
          }
        : {}),
    },
    formula: input.formula,
    basis: input.basis,
    includesOpeningBalance: input.includesOpeningBalance,
    notes: codes.map((code) => note(code, input.lang)),
  };
}

/** Indian grouping for messages: 430500 -> "4,30,500.00". */
export function formatInr(value: string | Decimal): string {
  const [whole, fraction] = dec(value).abs().toFixed(2).split('.');
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  const sign = dec(value).isNegative() ? '-' : '';
  return `${sign}₹${rest ? `${rest},${last3}` : last3}.${fraction}`;
}
