import { HttpStatus } from '@nestjs/common';
import { ErrorCode } from '../../common/errors/error-codes';
import { formatInr, money } from './money';

/**
 * Turns the message of a finance rule raised by the database (always "CODE: text", migration part 3) into a stable
 * API error: code, HTTP status, a clean English message and structured details. The database text itself is never
 * returned (it can contain internal identifiers); only values parsed from it are.
 */
export interface MappedDbRule {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

interface RuleSpec {
  status: number;
  message: string;
  parse?: (text: string) => { message?: string; details: Record<string, unknown> } | null;
}

const UUID = '([0-9a-f-]{36})';
const NUM = '(-?[0-9.]+)';
const FY = '(\\d{4}-\\d{2})';

const RULES: Record<string, RuleSpec> = {
  [ErrorCode.ENTRY_POSTED_IMMUTABLE]: {
    status: HttpStatus.CONFLICT,
    message: 'This entry is posted and cannot be changed. Record a reversal or an adjustment instead.',
  },
  [ErrorCode.SCHEME_FUNDS_EXCEEDED]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'The scheme does not have enough funds for this entry.',
    parse: (text) => {
      const m = new RegExp(`scheme ${UUID} has ${NUM} available, requested ${NUM}`).exec(text);
      if (!m) return null;
      return {
        message: `The scheme has ${formatInr(m[2])} available; this entry needs ${formatInr(m[3])}.`,
        details: { schemeId: m[1], available: money(m[2]), requested: money(m[3]) },
      };
    },
  },
  [ErrorCode.ACCOUNT_BALANCE_INSUFFICIENT]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'The fund account does not have enough balance for this entry.',
    parse: (text) => {
      const m = new RegExp(
        `account ${UUID} would go below zero from (\\d{4}-\\d{2}-\\d{2}) \\(lowest balance ${NUM}, outflow ${NUM}\\)`,
      ).exec(text);
      if (!m) return null;
      return {
        message:
          `Insufficient fund balance: the account's lowest balance from ${m[2]} onwards is ${formatInr(m[3])}; ` +
          `this entry takes out ${formatInr(m[4])}.`,
        details: { fundAccountId: m[1], fromDate: m[2], lowestBalance: money(m[3]), requested: money(m[4]) },
      };
    },
  },
  [ErrorCode.RELEASE_EXCEEDS_SANCTION]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'Scheme or sanction allocation exceeded: releases cannot exceed the sanctioned amount.',
    parse: (text) => {
      const total = new RegExp(`releases would total ${NUM} against a sanction of ${NUM}`).exec(text);
      if (total) {
        return {
          message: `Allocation exceeded: releases would total ${formatInr(total[1])} against a sanction of ${formatInr(total[2])}.`,
          details: { releasedTotal: money(total[1]), sanctioned: money(total[2]) },
        };
      }
      const released = new RegExp(`reverse the ${NUM} already released`).exec(text);
      if (released) {
        return {
          message: `Reverse the ${formatInr(released[1])} already released against this allocation first.`,
          details: { released: money(released[1]) },
        };
      }
      return null;
    },
  },
  [ErrorCode.ALLOCATION_NOT_POSTED]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'Post the allocation (sanction) before its releases.',
  },
  [ErrorCode.FINANCIAL_YEAR_CLOSED]: {
    status: HttpStatus.CONFLICT,
    message: 'The financial year is closed; only reversals and adjustments may be posted into it.',
    parse: (text) => {
      const m = new RegExp(`^${FY} is closed`).exec(text);
      if (m) {
        return {
          message: `Financial year ${m[1]} is closed; only reversals and adjustments may be posted into it.`,
          details: { financialYear: m[1] },
        };
      }
      if (text.includes('first financial year of a new account')) {
        return {
          message: 'The first financial year of a new account must be after the last closed year.',
          details: {},
        };
      }
      return null;
    },
  },
  [ErrorCode.YEAR_CLOSING_BLOCKED]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'The financial year cannot be closed yet.',
    parse: (text) => {
      const pending = new RegExp(`(\\d+) entries dated in ${FY} are not posted`).exec(text);
      if (pending) {
        return {
          message: `${pending[1]} entries dated in ${pending[2]} are not posted; post or delete them first.`,
          details: { pendingCount: Number(pending[1]), financialYear: pending[2] },
        };
      }
      const previous = new RegExp(`close ${FY} first`).exec(text);
      if (previous) {
        return {
          message: `Close financial year ${previous[1]} first.`,
          details: { previousFinancialYear: previous[1] },
        };
      }
      return null;
    },
  },
  [ErrorCode.YEAR_CLOSING_MISMATCH]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message:
      'The closing totals no longer match the ledger (an entry was posted after the closing was prepared). ' +
      'Prepare the closing again.',
  },
  [ErrorCode.FUND_ACCOUNT_NOT_USABLE]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'The fund account cannot take this entry.',
    parse: (text) => {
      if (text.includes('LEGACY'))
        return { message: 'The LEGACY account takes no new entries.', details: {} };
      if (text.includes('is closed')) return { message: 'The fund account is closed.', details: {} };
      const before = new RegExp(`is before the first financial year \\(${FY}\\)`).exec(text);
      if (before) {
        return {
          message: `The date is before the account's first financial year (${before[1]}).`,
          details: { firstFinancialYear: before[1] },
        };
      }
      return null;
    },
  },
  [ErrorCode.FUND_ACCOUNT_DEDICATED]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'The fund account is dedicated to one fund source or scheme; the entry must carry the same one.',
  },
  [ErrorCode.FUND_ACCOUNT_NOT_EMPTY]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'The fund account must have a zero balance and nothing awaiting posting before it is closed.',
  },
  [ErrorCode.FUND_ACCOUNT_IN_USE]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'The account is in use: its kind, code, first financial year and dedication cannot change.',
  },
  [ErrorCode.OPENING_BALANCE_REQUIRED]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'Post the opening balance of the fund account first.',
  },
  [ErrorCode.SCHEME_NOT_APPLICABLE]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'The scheme is inactive or not available in this Panchayat.',
  },
  [ErrorCode.SCHEME_MISMATCH]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: "The expense scheme differs from its project's scheme.",
  },
  [ErrorCode.CATEGORY_INACTIVE]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'The expense category is inactive or not available in this state.',
  },
  [ErrorCode.CATEGORY_IN_USE]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'The category is in use: it cannot be deleted and its code cannot change.',
  },
  [ErrorCode.REVERSAL_MISMATCH]: {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message:
      'Invalid reversal: a reversal must have the same amount, date and dimensions as the entry it reverses.',
    parse: (text) => {
      const m = /same (\w+) as/.exec(text);
      return m ? { details: { field: m[1] } } : null;
    },
  },
};

/** Rule messages without a code prefix that still have a precise meaning. */
const UNPREFIXED: { test: RegExp; code: string; status: number; message: string }[] = [
  {
    test: /^Separation of duties/,
    code: ErrorCode.SELF_APPROVAL_NOT_ALLOWED,
    status: HttpStatus.FORBIDDEN,
    message: 'The person who submitted an entry cannot verify or approve it.',
  },
  {
    test: /^(A reversal must reference|Only a POSTED .* can be reversed)/,
    code: ErrorCode.REVERSAL_INVALID,
    status: HttpStatus.UNPROCESSABLE_ENTITY,
    message: 'Invalid reversal: only a posted original or adjustment can be reversed, once.',
  },
];

export function mapDbRuleMessage(text: string | undefined): MappedDbRule | null {
  if (!text) return null;
  const prefixed = /^([A-Z][A-Z_]+): (.*)$/s.exec(text);
  if (prefixed && RULES[prefixed[1]]) {
    const spec = RULES[prefixed[1]];
    const parsed = spec.parse?.(prefixed[2]) ?? null;
    return {
      status: spec.status,
      code: prefixed[1],
      message: parsed?.message ?? spec.message,
      ...(parsed && Object.keys(parsed.details).length > 0 ? { details: parsed.details } : {}),
    };
  }
  const match = UNPREFIXED.find((rule) => rule.test.test(text));
  return match ? { status: match.status, code: match.code, message: match.message } : null;
}

/** The constraint name of a plain CHECK violation ("new row for relation … violates check constraint "x""). */
export function checkConstraintName(text: string | undefined): string | null {
  const m = text ? /violates check constraint "([^"]+)"/.exec(text) : null;
  return m ? m[1] : null;
}
