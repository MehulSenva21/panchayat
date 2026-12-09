import { Prisma } from '../../generated/prisma/client';
import { type Basis } from './money';

/**
 * The single calculation path (DESIGN §3): every analytics figure is a GROUP BY over finance_daily_totals with this
 * one filter builder. Admin = posted* columns, public = published* columns; nothing else differs. Opening balances
 * add the INITIAL balances of the accounts in scope (fund_account_initial_balance on the posted basis; the latest
 * posted-and-published INITIAL version on the public basis).
 */
export type ScopeLevel = 'PANCHAYAT' | 'TALUKA' | 'DISTRICT' | 'STATE';

export interface LedgerFilter {
  scope: { level: ScopeLevel; id: string };
  from: string;
  to: string;
  basis: Basis;
  /** D7 limit: only these accounts (null = no limit). */
  allowedAccountIds: string[] | null;
  fundAccountId?: string;
  fundSourceId?: string;
  schemeId?: string;
  categoryId?: string;
  projectId?: string;
}

const SCOPE_COLUMN: Record<Exclude<ScopeLevel, 'PANCHAYAT'>, string> = {
  TALUKA: 'talukaId',
  DISTRICT: 'districtId',
  STATE: 'stateId',
};

const raw = (s: string) => Prisma.raw(s);

/** `<alias>."gramPanchayatId"` lies in the scope. */
export function scopeSql(alias: string, f: Pick<LedgerFilter, 'scope'>): Prisma.Sql {
  const col = raw(`${alias}."gramPanchayatId"`);
  if (f.scope.level === 'PANCHAYAT') return Prisma.sql`${col} = ${f.scope.id}::uuid`;
  const scopeCol = raw(`g."${SCOPE_COLUMN[f.scope.level]}"`);
  return Prisma.sql`${col} IN (SELECT g.id FROM gram_panchayats g WHERE ${scopeCol} = ${f.scope.id}::uuid)`;
}

/** Dimension filters on rollup rows (alias t). */
export function dimensionSql(f: LedgerFilter, alias = 't'): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  const c = (name: string) => raw(`${alias}."${name}"`);
  if (f.allowedAccountIds)
    parts.push(Prisma.sql`${c('fundAccountId')} = ANY(${f.allowedAccountIds}::uuid[])`);
  if (f.fundAccountId) parts.push(Prisma.sql`${c('fundAccountId')} = ${f.fundAccountId}::uuid`);
  if (f.fundSourceId) parts.push(Prisma.sql`${c('fundSourceId')} = ${f.fundSourceId}::uuid`);
  if (f.schemeId) parts.push(Prisma.sql`${c('schemeId')} = ${f.schemeId}::uuid`);
  if (f.categoryId) parts.push(Prisma.sql`${c('categoryId')} = ${f.categoryId}::uuid`);
  if (f.projectId) parts.push(Prisma.sql`${c('projectId')} = ${f.projectId}::uuid`);
  return parts.length > 0 ? Prisma.sql`AND ${Prisma.join(parts, ' AND ')}` : Prisma.empty;
}

export function amountColumn(basis: Basis, alias = 't'): Prisma.Sql {
  return raw(`${alias}."${basis === 'POSTED' ? 'postedAmount' : 'publishedAmount'}"`);
}

export function entryCountColumn(basis: Basis, alias = 't'): Prisma.Sql {
  return raw(`${alias}."${basis === 'POSTED' ? 'postedEntryCount' : 'publishedEntryCount'}"`);
}

export function reversalCountColumn(basis: Basis, alias = 't'): Prisma.Sql {
  return raw(`${alias}."${basis === 'POSTED' ? 'postedReversalCount' : 'publishedReversalCount'}"`);
}

/** The row holds at least one line on this basis (rows whose lines were all unpublished stay with zero counts). */
export function activeRowSql(basis: Basis, alias = 't'): Prisma.Sql {
  return Prisma.sql`(${entryCountColumn(basis, alias)} + ${reversalCountColumn(basis, alias)}) <> 0`;
}

/** Current INITIAL opening balance of account `<alias>.id` on the basis. */
export function initialBalanceSql(basis: Basis, alias = 'a'): Prisma.Sql {
  const id = raw(`${alias}.id`);
  if (basis === 'POSTED') return Prisma.sql`fund_account_initial_balance(${id})`;
  return Prisma.sql`COALESCE((SELECT o.amount FROM fund_account_opening_balances o
      WHERE o."fundAccountId" = ${id} AND o.kind = 'INITIAL' AND o."postingStatus" = 'POSTED'
        AND o."publicationStatus" = 'PUBLISHED' ORDER BY o.version DESC LIMIT 1), 0)`;
}

/**
 * Which opening balance a filter has:
 *  * ACCOUNTS: accounts in scope (∩ account filters), with all their lines;
 *  * DIMENSION: a fund-source / scheme filter: accounts dedicated to it + lines carrying it (the D5 "available" rule);
 *  * NONE: a category or project filter (an opening balance cannot be attributed to a category).
 */
export function openingMode(f: LedgerFilter): 'ACCOUNTS' | 'DIMENSION' | 'NONE' {
  if (f.categoryId || f.projectId) return 'NONE';
  if (f.fundSourceId || f.schemeId) return 'DIMENSION';
  return 'ACCOUNTS';
}

/** Account conditions (alias a) matching the filter, for opening balances. */
export function accountSql(f: LedgerFilter, alias = 'a'): Prisma.Sql {
  const c = (name: string) => raw(`${alias}."${name}"`);
  const parts: Prisma.Sql[] = [scopeSql(alias, f)];
  if (f.allowedAccountIds)
    parts.push(Prisma.sql`${raw(`${alias}.id`)} = ANY(${f.allowedAccountIds}::uuid[])`);
  if (f.fundAccountId) parts.push(Prisma.sql`${raw(`${alias}.id`)} = ${f.fundAccountId}::uuid`);
  if (f.fundSourceId) parts.push(Prisma.sql`${c('fundSourceId')} = ${f.fundSourceId}::uuid`);
  if (f.schemeId) parts.push(Prisma.sql`${c('schemeId')} = ${f.schemeId}::uuid`);
  return Prisma.join(parts, ' AND ');
}

/** Balance at the start of `date` (before any line dated that day); null when not attributable. */
export function openingSql(f: LedgerFilter, date: string): Prisma.Sql | null {
  if (openingMode(f) === 'NONE') return null;
  const t = 't';
  return Prisma.sql`(
    COALESCE((SELECT sum(CASE WHEN ${date}::date >= indian_fy_start(a."firstFinancialYear") THEN ${initialBalanceSql(f.basis)} ELSE 0 END)
                FROM fund_accounts a WHERE ${accountSql(f)}), 0)
    + COALESCE((SELECT sum(finance_balance_effect(t.direction, ${amountColumn(f.basis, t)}))
                  FROM finance_daily_totals t
                 WHERE ${scopeSql(t, f)} ${dimensionSql(f, t)} AND t."entryDate" < ${date}::date), 0))::text`;
}

/** Flows (income, expense, transfers in / out, counts) grouped by `key` over the period. */
export function flowsSql(
  f: LedgerFilter,
  key: Prisma.Sql,
  extraWhere: Prisma.Sql = Prisma.empty,
): Prisma.Sql {
  const amt = amountColumn(f.basis);
  const entries = entryCountColumn(f.basis);
  const reversals = reversalCountColumn(f.basis);
  return Prisma.sql`
    SELECT ${key} AS k,
           COALESCE(sum(${amt}) FILTER (WHERE t.direction = 'INCOME'), 0)::text AS income,
           COALESCE(sum(${amt}) FILTER (WHERE t.direction = 'EXPENSE'), 0)::text AS expense,
           COALESCE(sum(${amt}) FILTER (WHERE t.direction = 'TRANSFER_IN'), 0)::text AS "transferIn",
           COALESCE(sum(${amt}) FILTER (WHERE t.direction = 'TRANSFER_OUT'), 0)::text AS "transferOut",
           COALESCE(sum(${entries}) FILTER (WHERE t.direction = 'INCOME'), 0)::int AS "incomeCount",
           COALESCE(sum(${entries}) FILTER (WHERE t.direction = 'EXPENSE'), 0)::int AS "expenseCount",
           COALESCE(sum(${reversals}) FILTER (WHERE t.direction IN ('INCOME', 'EXPENSE')), 0)::int AS "reversalCount"
      FROM finance_daily_totals t
     WHERE ${scopeSql('t', f)} ${dimensionSql(f)}
       AND t."entryDate" BETWEEN ${f.from}::date AND ${f.to}::date
       AND ${activeRowSql(f.basis)}
       ${extraWhere}
     GROUP BY 1`;
}

export interface FlowRow {
  k: string | null;
  income: string;
  expense: string;
  transferIn: string;
  transferOut: string;
  incomeCount: number;
  expenseCount: number;
  reversalCount: number;
}

export const GROUP_KEYS = {
  all: Prisma.sql`'all'`,
  day: Prisma.sql`t."entryDate"::text`,
  month: Prisma.sql`to_char(t."entryDate", 'YYYY-MM')`,
  financialYear: Prisma.sql`t."financialYear"`,
  fundSource: Prisma.sql`t."fundSourceId"::text`,
  scheme: Prisma.sql`t."schemeId"::text`,
  category: Prisma.sql`t."categoryId"::text`,
  project: Prisma.sql`t."projectId"::text`,
  fundAccount: Prisma.sql`t."fundAccountId"::text`,
};
