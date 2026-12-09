import { HttpStatus, Injectable } from '@nestjs/common';
import { type Principal } from '../../common/auth/principal';
import { AppException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { type LanguageCode, resolveLocalized } from '../../common/i18n/localized-text';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { type EffectivePermissions } from '../access/effective-permissions';
import { PermissionService } from '../access/permission.service';
import { type AdminAnalyticsQueryDto, type PublicAnalyticsQueryDto } from './dto/analytics.dto';
import {
  dateRange,
  daysBetween,
  financialYearRange,
  fyEnd,
  fyStart,
  indianFinancialYear,
  isValidFinancialYear,
  monthEnd,
  monthRange,
  nextFinancialYear,
  previousFinancialYear,
  todayInIndia,
} from './fiscal';
import { FinanceAccessService } from './finance-access.service';
import {
  accountSql,
  activeRowSql,
  amountColumn,
  dimensionSql,
  type FlowRow,
  flowsSql,
  GROUP_KEYS,
  initialBalanceSql,
  type LedgerFilter,
  openingMode,
  openingSql,
  type ScopeLevel,
  scopeSql,
} from './ledger-query';
import { dec, type Decimal, money, ratio, sum, ZERO } from './money';

export type Audience = 'ADMIN' | 'PUBLIC';

export interface AnalyticsContext {
  audience: Audience;
  filter: LedgerFilter;
  lang: LanguageCode;
  scopeName: string | null;
  query: PublicAnalyticsQueryDto;
}

type Text = Record<LanguageCode, string>;
const L = {
  netExpenses: { en: 'Net expenses', gu: 'ચોખ્ખો ખર્ચ' },
  availableFunds: {
    en: 'Total available funds = opening balance + receipts',
    gu: 'કુલ ઉપલબ્ધ ભંડોળ = શરૂઆતની સિલક + આવક',
  },
  receiptsOnly: { en: 'Receipts in the period', gu: 'સમયગાળાની આવક' },
  sourceExpenses: { en: 'Net expenses charged to this source', gu: 'આ સ્ત્રોતમાંથી ચોખ્ખો ખર્ચ' },
  sourceAvailable: {
    en: 'Opening of accounts dedicated to this source + receipts from it',
    gu: 'આ સ્ત્રોતના ખાતાઓની શરૂઆતની સિલક + તેમાંથી આવક',
  },
  sourceReceipts: { en: 'Receipts from this source', gu: 'આ સ્ત્રોતમાંથી આવક' },
  schemeSpent: { en: 'Net scheme expenses', gu: 'યોજનાનો ચોખ્ખો ખર્ચ' },
  schemeAvailable: {
    en: 'Scheme funds available = attributable opening + receipts + net transfers',
    gu: 'યોજનાનું ઉપલબ્ધ ભંડોળ = ફાળવી શકાય તેવી શરૂઆતની સિલક + આવક + ચોખ્ખી તબદીલી',
  },
  sanctioned: { en: 'Sanctioned', gu: 'મંજૂર રકમ' },
  categoryAmount: { en: 'Expenses in this category', gu: 'આ પ્રકારનો ખર્ચ' },
  totalExpenses: { en: 'Total expenses', gu: 'કુલ ખર્ચ' },
  projectSpent: { en: 'Expenses on this work', gu: 'આ કામ પરનો ખર્ચ' },
  estimate: { en: 'Estimated cost', gu: 'અંદાજિત ખર્ચ' },
  sourceShare: { en: 'Receipts from this source', gu: 'આ સ્ત્રોતમાંથી આવક' },
  totalReceipts: { en: 'Total receipts', gu: 'કુલ આવક' },
  noSource: { en: 'Not linked to a source', gu: 'સ્ત્રોત સાથે જોડાયેલ નથી' },
  noScheme: { en: 'Not linked to a scheme', gu: 'યોજના સાથે જોડાયેલ નથી' },
  noProject: { en: 'No project', gu: 'કોઈ કામ સાથે નહીં' },
  unpublishedWork: { en: 'Other works', gu: 'અન્ય કામો' },
  publishedOnly: { en: 'Published records only', gu: 'માત્ર પ્રકાશિત નોંધો' },
  publishedBalance: { en: 'Published balance', gu: 'પ્રકાશિત સિલક' },
  availableBalance: { en: 'Closing balance', gu: 'બંધ સિલક' },
} satisfies Record<string, Text>;

const LEVEL_LABEL: Record<string, Text> = {
  CENTRAL: { en: 'Central Government', gu: 'કેન્દ્ર સરકાર' },
  STATE: { en: 'State Government', gu: 'રાજ્ય સરકાર' },
  OWN: { en: 'Own revenue', gu: 'પોતાની આવક' },
  OTHER: { en: 'Other', gu: 'અન્ય' },
  NONE: { en: 'Not linked to a source', gu: 'સ્ત્રોત સાથે જોડાયેલ નથી' },
};

function fundingLevel(type: string | null): string {
  switch (type) {
    case 'CENTRAL_FINANCE_COMMISSION':
    case 'CENTRAL_SCHEME':
      return 'CENTRAL';
    case 'STATE_FINANCE_COMMISSION':
    case 'STATE_SCHEME':
      return 'STATE';
    case 'OWN_SOURCE_REVENUE':
      return 'OWN';
    case null:
      return 'NONE';
    default:
      return 'OTHER';
  }
}

const MAX_DAILY_DAYS = 366;
const MAX_RANGE_DAYS = 3700;

/**
 * Admin and public financial analytics (FINANCE-DASHBOARD §3, DESIGN §5–§6). One code path for both audiences:
 * the audience only chooses the basis (POSTED / PUBLISHED), the fields returned and the coverage label.
 */
@Injectable()
export class FinanceAnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: FinanceAccessService,
    private readonly permissionService: PermissionService,
  ) {}

  // ----- context -----

  async adminContext(
    actor: Principal,
    permissions: EffectivePermissions,
    query: AdminAnalyticsQueryDto,
    lang: LanguageCode,
  ): Promise<AnalyticsContext> {
    const level: ScopeLevel = query.gramPanchayatId ? 'PANCHAYAT' : (query.scopeLevel ?? 'PANCHAYAT');
    const id = query.gramPanchayatId ?? query.scopeId;
    if (!id) {
      throw AppException.badRequest(
        'Give gramPanchayatId, or scopeLevel and scopeId',
        undefined,
        ErrorCode.VALIDATION_FAILED,
      );
    }
    const place = await this.permissionService.placeOfScope(level, id);
    if (!permissions.covers('finance.read', place)) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.OUT_OF_SCOPE,
        'Your finance.read permission does not cover this scope',
      );
    }
    let allowed: string[] | null = null;
    if (level === 'PANCHAYAT') {
      const limit = await this.access.accountLimit(actor.userId, permissions, 'finance.read', place);
      if (!limit.all) allowed = [...limit.ids];
    }
    if (query.fundAccountId && allowed && !allowed.includes(query.fundAccountId)) {
      throw new AppException(
        HttpStatus.FORBIDDEN,
        ErrorCode.FUND_ACCOUNT_NOT_PERMITTED,
        'You are not authorised to work with this fund account',
      );
    }
    return {
      audience: 'ADMIN',
      lang,
      query,
      scopeName: await this.scopeName(level, id, lang),
      filter: {
        scope: { level, id },
        ...this.period(query),
        basis: 'POSTED',
        allowedAccountIds: allowed,
        fundAccountId: query.fundAccountId,
        fundSourceId: query.fundSourceId,
        schemeId: query.schemeId,
        categoryId: query.categoryId,
        projectId: query.projectId,
      },
    };
  }

  async publicContext(
    gramPanchayatId: string,
    query: PublicAnalyticsQueryDto,
    lang: LanguageCode,
  ): Promise<AnalyticsContext> {
    const gp = await this.prisma.gramPanchayat.findUnique({
      where: { id: gramPanchayatId },
      select: { isActive: true, name: true },
    });
    if (!gp || !gp.isActive) throw AppException.notFound('Gram Panchayat');
    return {
      audience: 'PUBLIC',
      lang,
      query,
      scopeName: resolveLocalized(gp.name, lang),
      filter: {
        scope: { level: 'PANCHAYAT', id: gramPanchayatId },
        ...this.period(query),
        basis: 'PUBLISHED',
        allowedAccountIds: null,
        fundSourceId: query.fundSourceId,
        schemeId: query.schemeId,
        categoryId: query.categoryId,
      },
    };
  }

  /** financialYear | month | from+to; default the current financial year. */
  period(query: PublicAnalyticsQueryDto): { from: string; to: string } {
    const bad = (message: string) => AppException.badRequest(message, undefined, ErrorCode.VALIDATION_FAILED);
    if (query.from || query.to) {
      if (!query.from || !query.to) throw bad('Give both from and to');
      if (query.from > query.to) throw bad('from must not be after to');
      if (daysBetween(query.from, query.to) > MAX_RANGE_DAYS)
        throw bad('The date range is limited to ten years');
      return { from: query.from, to: query.to };
    }
    if (query.month) return { from: `${query.month}-01`, to: monthEnd(query.month) };
    const fy = query.financialYear ?? indianFinancialYear(todayInIndia());
    if (!isValidFinancialYear(fy)) throw bad('financialYear must look like 2026-27');
    return { from: fyStart(fy), to: fyEnd(fy) };
  }

  private async scopeName(level: ScopeLevel, id: string, lang: LanguageCode): Promise<string | null> {
    const select = { name: true } as const;
    const row =
      level === 'PANCHAYAT'
        ? await this.prisma.gramPanchayat.findUnique({ where: { id }, select })
        : level === 'TALUKA'
          ? await this.prisma.taluka.findUnique({ where: { id }, select })
          : level === 'DISTRICT'
            ? await this.prisma.district.findUnique({ where: { id }, select })
            : await this.prisma.state.findUnique({ where: { id }, select });
    return row ? resolveLocalized(row.name, lang) : null;
  }

  // ----- shared queries -----

  private flows(filter: LedgerFilter, key: Prisma.Sql, extra: Prisma.Sql = Prisma.empty): Promise<FlowRow[]> {
    return this.prisma.$queryRaw<FlowRow[]>(flowsSql(filter, key, extra));
  }

  private async opening(filter: LedgerFilter, date: string): Promise<Decimal | null> {
    const sql = openingSql(filter, date);
    if (!sql) return null;
    const [row] = await this.prisma.$queryRaw<{ v: string }[]>(Prisma.sql`SELECT ${sql} AS v`);
    return dec(row.v);
  }

  private text(t: Text, lang: LanguageCode): string {
    return t[lang];
  }

  private expenseLabel(ctx: AnalyticsContext): string {
    return ctx.filter.basis === 'POSTED'
      ? this.text({ en: 'Net posted expenses', gu: 'ચોખ્ખો નોંધાયેલ ખર્ચ' }, ctx.lang)
      : this.text({ en: 'Net published expenses', gu: 'ચોખ્ખો પ્રકાશિત ખર્ચ' }, ctx.lang);
  }

  /** D6 overall utilisation: net expenses ÷ (opening + receipts) × 100. */
  private overallRatio(ctx: AnalyticsContext, expense: Decimal, opening: Decimal | null, income: Decimal) {
    const lang = ctx.lang;
    return ratio({
      numerator: { label: this.expenseLabel(ctx), amount: expense },
      denominator:
        opening === null
          ? { label: this.text(L.receiptsOnly, lang), amount: income }
          : {
              label: this.text(L.availableFunds, lang),
              amount: opening.plus(income),
              parts: { openingBalance: opening, receipts: income },
            },
      formula:
        opening === null
          ? 'NET_EXPENSES / RECEIPTS × 100'
          : 'NET_EXPENSES / (OPENING_BALANCE + RECEIPTS) × 100',
      basis: ctx.filter.basis,
      includesOpeningBalance: opening !== null,
      lang,
    });
  }

  private balanceLabel(ctx: AnalyticsContext): string {
    return this.text(ctx.audience === 'PUBLIC' ? L.publishedBalance : L.availableBalance, ctx.lang);
  }

  // ----- endpoints -----

  async summary(ctx: AnalyticsContext) {
    const f = ctx.filter;
    const [[row], opening, pending] = await Promise.all([
      this.flows(f, GROUP_KEYS.all),
      this.opening(f, f.from),
      ctx.audience === 'ADMIN' ? this.pending(f) : Promise.resolve(undefined),
    ]);
    const income = dec(row?.income);
    const expense = dec(row?.expense);
    const transferIn = dec(row?.transferIn);
    const transferOut = dec(row?.transferOut);
    const closing =
      opening === null ? null : opening.plus(income).minus(expense).plus(transferIn).minus(transferOut);
    return {
      openingBalance: opening === null ? null : money(opening),
      income: money(income),
      expenses: money(expense),
      net: money(income.minus(expense)),
      closingBalance: closing === null ? null : money(closing),
      closingBalanceLabel: this.balanceLabel(ctx),
      ...(ctx.audience === 'ADMIN' ? { transfers: { in: money(transferIn), out: money(transferOut) } } : {}),
      counts: {
        incomeEntries: row?.incomeCount ?? 0,
        expenseEntries: row?.expenseCount ?? 0,
        reversals: row?.reversalCount ?? 0,
      },
      fundUtilization: this.overallRatio(ctx, expense, opening, income),
      ...(pending ? { pending } : {}),
    };
  }

  /** Admin only: entries not yet posted in the period, never mixed into totals (D1). */
  private async pending(f: LedgerFilter) {
    const allowed = f.allowedAccountIds
      ? Prisma.sql`AND p.acc = ANY(${f.allowedAccountIds}::uuid[])`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      { kind: string; status: string; count: number; amount: string }[]
    >`
      SELECT p.kind, p.status, count(*)::int AS count, sum(p.amount)::text AS amount FROM (
        SELECT 'GRANT_RELEASE' AS kind, r."postingStatus"::text AS status, r.amount, r."fundAccountId" AS acc,
               r."gramPanchayatId", COALESCE(r."receivedOn", r."releasedOn") AS d
          FROM fund_releases r WHERE r."deletedAt" IS NULL AND r."postingStatus" <> 'POSTED'
        UNION ALL
        SELECT 'OWN_REVENUE', v."postingStatus"::text, v.amount, v."fundAccountId", v."gramPanchayatId", v."receivedOn"
          FROM revenue_receipts v WHERE v."deletedAt" IS NULL AND v."postingStatus" <> 'POSTED'
        UNION ALL
        SELECT 'EXPENSE', e."postingStatus"::text, e.amount, e."fundAccountId", e."gramPanchayatId", e."paymentDate"
          FROM expenses e WHERE e."deletedAt" IS NULL AND e."postingStatus" <> 'POSTED'
        UNION ALL
        SELECT 'FUND_TRANSFER', t."postingStatus"::text, t.amount, t."fromFundAccountId", t."gramPanchayatId", t."transferredOn"
          FROM fund_transfers t WHERE t."deletedAt" IS NULL AND t."postingStatus" <> 'POSTED'
      ) p
      WHERE ${scopeSql('p', f)} AND p.d BETWEEN ${f.from}::date AND ${f.to}::date ${allowed}
      GROUP BY 1, 2 ORDER BY 1, 2`;
    return {
      note: 'Entries awaiting posting (gross amounts). Never included in the totals above.',
      count: rows.reduce((n, r) => n + r.count, 0),
      items: rows.map((r) => ({
        kind: r.kind,
        postingStatus: r.status,
        count: r.count,
        amount: money(r.amount),
      })),
    };
  }

  /** Day by day with running opening / closing balance (daily running balance). */
  async daily(ctx: AnalyticsContext) {
    const f = ctx.filter;
    if (daysBetween(f.from, f.to) + 1 > MAX_DAILY_DAYS) {
      throw AppException.badRequest(
        'Daily figures cover at most 366 days',
        undefined,
        ErrorCode.VALIDATION_FAILED,
      );
    }
    const [rows, opening] = await Promise.all([this.flows(f, GROUP_KEYS.day), this.opening(f, f.from)]);
    return this.series(ctx, dateRange(f.from, f.to), rows, opening, 'date');
  }

  async monthly(ctx: AnalyticsContext) {
    const f = ctx.filter;
    const [rows, opening] = await Promise.all([this.flows(f, GROUP_KEYS.month), this.opening(f, f.from)]);
    return this.series(ctx, monthRange(f.from, f.to), rows, opening, 'month');
  }

  private series(
    ctx: AnalyticsContext,
    keys: string[],
    rows: FlowRow[],
    opening: Decimal | null,
    keyName: string,
  ) {
    const byKey = new Map(rows.map((r) => [r.k, r]));
    let running = opening;
    const admin = ctx.audience === 'ADMIN';
    const items = keys.map((k) => {
      const r = byKey.get(k);
      const income = dec(r?.income);
      const expense = dec(r?.expense);
      const tin = dec(r?.transferIn);
      const tout = dec(r?.transferOut);
      const open = running;
      running = running === null ? null : running.plus(income).minus(expense).plus(tin).minus(tout);
      return {
        [keyName]: k,
        openingBalance: open === null ? null : money(open),
        income: money(income),
        expenses: money(expense),
        net: money(income.minus(expense)),
        ...(admin ? { transferIn: money(tin), transferOut: money(tout) } : {}),
        closingBalance: running === null ? null : money(running),
        incomeCount: r?.incomeCount ?? 0,
        expenseCount: r?.expenseCount ?? 0,
        reversalCount: r?.reversalCount ?? 0,
      };
    });
    const income = sum(rows.map((r) => dec(r.income)));
    const expense = sum(rows.map((r) => dec(r.expense)));
    const count = (key: 'incomeCount' | 'expenseCount' | 'reversalCount') =>
      rows.reduce((n, r) => n + r[key], 0);
    return {
      items,
      totals: {
        openingBalance: opening === null ? null : money(opening),
        income: money(income),
        expenses: money(expense),
        net: money(income.minus(expense)),
        ...(admin
          ? {
              transferIn: money(sum(rows.map((r) => dec(r.transferIn)))),
              transferOut: money(sum(rows.map((r) => dec(r.transferOut)))),
            }
          : {}),
        closingBalance: running === null ? null : money(running),
        incomeCount: count('incomeCount'),
        expenseCount: count('expenseCount'),
        reversalCount: count('reversalCount'),
      },
    };
  }

  /** Running balance only (one point per day). */
  async runningBalance(ctx: AnalyticsContext) {
    const { items, totals } = await this.daily(ctx);
    return {
      label: this.balanceLabel(ctx),
      openingBalance: totals.openingBalance,
      points: items.map((i) => ({
        date: (i as Record<string, unknown>).date as string,
        balance: i.closingBalance,
      })),
      closingBalance: totals.closingBalance,
    };
  }

  private years(ctx: AnalyticsContext): string[] {
    if (ctx.query.years) {
      const list = [...new Set(ctx.query.years.split(','))].sort();
      if (!list.every(isValidFinancialYear)) {
        throw AppException.badRequest(
          'years must be valid financial years',
          undefined,
          ErrorCode.VALIDATION_FAILED,
        );
      }
      return list;
    }
    const fys = financialYearRange(ctx.filter.from, ctx.filter.to);
    if (fys.length > 1) return fys.slice(-10);
    const fy = fys[0];
    return [previousFinancialYear(previousFinancialYear(fy)), previousFinancialYear(fy), fy];
  }

  /** Financial-year comparison. */
  async yearly(ctx: AnalyticsContext) {
    const years = this.years(ctx);
    const f: LedgerFilter = { ...ctx.filter, from: fyStart(years[0]), to: fyEnd(years[years.length - 1]) };
    const [rows, openings] = await Promise.all([
      this.flows(f, GROUP_KEYS.financialYear),
      Promise.all(years.map((fy) => this.opening(f, fyStart(fy)))),
    ]);
    const byFy = new Map(rows.map((r) => [r.k, r]));
    const statuses = await Promise.all(years.map((fy) => this.closingStatus(ctx, fy)));
    return {
      items: years.map((fy, i) => {
        const r = byFy.get(fy);
        const income = dec(r?.income);
        const expense = dec(r?.expense);
        const opening = openings[i];
        const net = dec(r?.transferIn).minus(dec(r?.transferOut));
        return {
          financialYear: fy,
          openingBalance: opening === null ? null : money(opening),
          income: money(income),
          expenses: money(expense),
          net: money(income.minus(expense)),
          closingBalance: opening === null ? null : money(opening.plus(income).minus(expense).plus(net)),
          incomeCount: r?.incomeCount ?? 0,
          expenseCount: r?.expenseCount ?? 0,
          reversalCount: r?.reversalCount ?? 0,
          fundUtilization: this.overallRatio(ctx, expense, opening, income),
          closingStatus: statuses[i].status,
        };
      }),
    };
  }

  /**
   * Status of a financial year's closing (Panchayat scope): CLOSED (posted closing still equal to the ledger),
   * OUT_OF_DATE (changed after closing: re-closing required) or OPEN.
   */
  private async closingStatus(ctx: AnalyticsContext, fy: string) {
    if (ctx.filter.scope.level !== 'PANCHAYAT') return { status: null, closing: null };
    const [row] = await this.prisma.$queryRaw<
      { id: string; version: number; closingTotal: string; isCurrent: boolean; carryForward: string | null }[]
    >`
      SELECT c.id, c.version, c."closingTotal"::text, financial_year_closing_is_current(c.id) AS "isCurrent",
             (SELECT sum(o.amount)::text FROM fund_account_opening_balances o WHERE o."closingId" = c.id) AS "carryForward"
        FROM financial_year_closings c
       WHERE c."gramPanchayatId" = ${ctx.filter.scope.id}::uuid AND c."financialYear" = ${fy} AND c."postingStatus" = 'POSTED'
       ORDER BY c.version DESC LIMIT 1`;
    if (!row) return { status: 'OPEN' as const, closing: null };
    return { status: row.isCurrent ? ('CLOSED' as const) : ('OUT_OF_DATE' as const), closing: row };
  }

  /** Opening balance status of the period (meta): from a current carry-forward, or provisional. */
  private async openingBalanceStatus(ctx: AnalyticsContext): Promise<string | null> {
    if (ctx.filter.scope.level !== 'PANCHAYAT') return null;
    const previous = previousFinancialYear(indianFinancialYear(ctx.filter.from));
    const { status } = await this.closingStatus(ctx, previous);
    return status === 'CLOSED' ? 'CLOSED' : status === 'OUT_OF_DATE' ? 'OUT_OF_DATE' : 'PROVISIONAL';
  }

  /** Opening / closing balance report per financial year (admin: with stored closing and carry-forward check). */
  async balances(ctx: AnalyticsContext) {
    const { items } = await this.yearly(ctx);
    const admin = ctx.audience === 'ADMIN';
    const details = await Promise.all(items.map((i) => this.closingStatus(ctx, i.financialYear)));
    return {
      label: this.balanceLabel(ctx),
      items: items.map((i, n) => {
        const closing = details[n].closing;
        return {
          financialYear: i.financialYear,
          openingBalance: i.openingBalance,
          income: i.income,
          expenses: i.expenses,
          closingBalance: i.closingBalance,
          closingStatus: i.closingStatus,
          ...(admin && closing
            ? {
                closingRecord: {
                  id: closing.id,
                  version: closing.version,
                  closingTotal: money(closing.closingTotal),
                  isCurrent: closing.isCurrent,
                  carryForwardTotal: closing.carryForward === null ? null : money(closing.carryForward),
                  nextFinancialYear: nextFinancialYear(i.financialYear),
                },
              }
            : {}),
        };
      }),
      ...(admin && ctx.filter.scope.level === 'PANCHAYAT'
        ? { accounts: (await this.fundAccounts({ ...ctx, filter: { ...ctx.filter } })).items }
        : {}),
    };
  }

  /** Fund-account-wise balances (admin only): opening, flows, closing per account; Σ accounts = Panchayat (R1). */
  async fundAccounts(ctx: AnalyticsContext) {
    const f: LedgerFilter = {
      ...ctx.filter,
      fundSourceId: undefined,
      schemeId: undefined,
      categoryId: undefined,
      projectId: undefined,
    };
    const [accounts, rows] = await Promise.all([
      this.prisma.$queryRaw<
        {
          id: string;
          code: string;
          name: unknown;
          kind: string;
          status: string;
          accountNumberLast4: string | null;
          fundSourceId: string | null;
          schemeId: string | null;
          gramPanchayatId: string;
          opening: string;
        }[]
      >`
        SELECT a.id, a.code, a.name, a.kind::text, a.status::text, a."accountNumberLast4", a."fundSourceId", a."schemeId",
               a."gramPanchayatId",
               (CASE WHEN ${f.from}::date >= indian_fy_start(a."firstFinancialYear") THEN ${initialBalanceSql(f.basis)} ELSE 0 END
                + COALESCE((SELECT sum(finance_balance_effect(t.direction, ${amountColumn(f.basis)}))
                              FROM finance_daily_totals t WHERE t."fundAccountId" = a.id AND t."entryDate" < ${f.from}::date), 0))::text AS opening
          FROM fund_accounts a WHERE ${accountSql(f)}
         ORDER BY a."gramPanchayatId", a."displayOrder", a.code`,
      this.flows(f, GROUP_KEYS.fundAccount),
    ]);
    const byAccount = new Map(rows.map((r) => [r.k, r]));
    const items = accounts.map((a) => {
      const r = byAccount.get(a.id);
      const opening = dec(a.opening);
      const closing = opening
        .plus(dec(r?.income))
        .plus(dec(r?.transferIn))
        .minus(dec(r?.expense))
        .minus(dec(r?.transferOut));
      return {
        fundAccountId: a.id,
        gramPanchayatId: a.gramPanchayatId,
        code: a.code,
        label: resolveLocalized(a.name, ctx.lang),
        kind: a.kind,
        status: a.status,
        isLegacy: a.kind === 'LEGACY',
        accountNumberLast4: a.accountNumberLast4,
        dedicatedFundSourceId: a.fundSourceId,
        dedicatedSchemeId: a.schemeId,
        openingBalance: money(opening),
        income: money(r?.income),
        transferIn: money(r?.transferIn),
        expenses: money(r?.expense),
        transferOut: money(r?.transferOut),
        closingBalance: money(closing),
      };
    });
    const total = (
      key: 'openingBalance' | 'income' | 'transferIn' | 'expenses' | 'transferOut' | 'closingBalance',
    ) => money(sum(items.map((i) => dec(i[key]))));
    return {
      items,
      totals: {
        openingBalance: total('openingBalance'),
        income: total('income'),
        transferIn: total('transferIn'),
        expenses: total('expenses'),
        transferOut: total('transferOut'),
        closingBalance: total('closingBalance'),
      },
    };
  }

  /** Posted (or published) sanctions per fund source / scheme for the financial years of the period. */
  private async sanctions(
    f: LedgerFilter,
    column: 'fundSourceId' | 'schemeId',
  ): Promise<Map<string | null, Decimal>> {
    const col = Prisma.raw(`x."${column}"::text`);
    const published =
      f.basis === 'PUBLISHED' ? Prisma.sql`AND x."publicationStatus" = 'PUBLISHED'` : Prisma.empty;
    const rows = await this.prisma.$queryRaw<{ k: string | null; amount: string }[]>`
      SELECT ${col} AS k, sum(CASE WHEN x."entryType" = 'REVERSAL' THEN -x."sanctionedAmount" ELSE x."sanctionedAmount" END)::text AS amount
        FROM fund_allocations x
       WHERE ${scopeSql('x', f)} AND x."deletedAt" IS NULL AND x."postingStatus" = 'POSTED' ${published}
         AND x."financialYear" = ANY(${financialYearRange(f.from, f.to)}::text[])
       GROUP BY 1`;
    return new Map(rows.map((r) => [r.k, dec(r.amount)]));
  }

  /** Fund-source-wise receipts, spending and D6 utilisation, plus totals by funding level. */
  async sources(ctx: AnalyticsContext) {
    const f: LedgerFilter = {
      ...ctx.filter,
      schemeId: undefined,
      categoryId: undefined,
      projectId: undefined,
    };
    const lang = ctx.lang;
    const [rows, dedicated, coverage, sanctioned] = await Promise.all([
      this.flows(f, GROUP_KEYS.fundSource, Prisma.sql`AND t.direction IN ('INCOME', 'EXPENSE')`),
      this.prisma.$queryRaw<{ k: string; ids: string[] }[]>`
        SELECT a."fundSourceId"::text AS k, array_agg(a.id::text) AS ids FROM fund_accounts a
         WHERE ${accountSql({ ...f, fundSourceId: undefined })} AND a."fundSourceId" IS NOT NULL GROUP BY 1`,
      this.prisma.$queryRaw<{ k: string; ok: boolean }[]>`
        SELECT t."fundSourceId"::text AS k, bool_and(a."fundSourceId" IS NOT DISTINCT FROM t."fundSourceId") AS ok
          FROM finance_daily_totals t JOIN fund_accounts a ON a.id = t."fundAccountId"
         WHERE ${scopeSql('t', f)} ${dimensionSql(f)} AND t."entryDate" BETWEEN ${f.from}::date AND ${f.to}::date
           AND ${activeRowSql(f.basis)} AND t.direction IN ('INCOME', 'EXPENSE') AND t."fundSourceId" IS NOT NULL
         GROUP BY 1`,
      this.sanctions(f, 'fundSourceId'),
    ]);
    const dedicatedBy = new Map(dedicated.map((d) => [d.k, d.ids]));
    const coveredBy = new Map(coverage.map((c) => [c.k, c.ok]));
    const ids = [...new Set([...rows.map((r) => r.k), ...sanctioned.keys()].filter((k): k is string => !!k))];
    const info = await this.prisma.fundSource.findMany({
      where: { id: { in: ids } },
      select: { id: true, code: true, name: true, type: true },
    });
    const infoBy = new Map(info.map((s) => [s.id, s]));
    const totalReceived = sum(rows.map((r) => dec(r.income)));
    const totalSpent = sum(rows.map((r) => dec(r.expense)));
    const keys: (string | null)[] = [
      ...ids.sort((a, b) => (infoBy.get(a)?.code ?? '').localeCompare(infoBy.get(b)?.code ?? '')),
      ...(rows.some((r) => r.k === null) ? [null] : []),
    ];
    const byKey = new Map(rows.map((r) => [r.k, r]));
    const items = await Promise.all(
      keys.map(async (k) => {
        const r = byKey.get(k);
        const received = dec(r?.income);
        const spent = dec(r?.expense);
        const accounts = (k ? (dedicatedBy.get(k) ?? []) : []).filter(
          (id) => !f.allowedAccountIds || f.allowedAccountIds.includes(id),
        );
        const includesOpening = k !== null && accounts.length > 0 && coveredBy.get(k) !== false;
        const opening = includesOpening
          ? ((await this.opening(
              { ...f, fundSourceId: undefined, fundAccountId: undefined, allowedAccountIds: accounts },
              f.from,
            )) ?? ZERO)
          : ZERO;
        const s = k ? infoBy.get(k) : undefined;
        const level = fundingLevel(s?.type ?? null);
        return {
          fundSourceId: k,
          code: s?.code ?? null,
          label: s ? resolveLocalized(s.name, lang) : this.text(L.noSource, lang),
          type: s?.type ?? null,
          fundingLevel: level,
          sanctioned: k && sanctioned.has(k) ? money(sanctioned.get(k)) : null,
          attributableOpening: includesOpening ? money(opening) : null,
          received: money(received),
          spent: money(spent),
          balance: money(received.minus(spent)),
          share: ratio({
            numerator: { label: this.text(L.sourceShare, lang), amount: received },
            denominator: { label: this.text(L.totalReceipts, lang), amount: totalReceived },
            formula: 'SOURCE_RECEIPTS / TOTAL_RECEIPTS × 100',
            basis: f.basis,
            includesOpeningBalance: false,
            lang,
          }),
          utilization: ratio({
            numerator: { label: this.text(L.sourceExpenses, lang), amount: spent },
            denominator: includesOpening
              ? {
                  label: this.text(L.sourceAvailable, lang),
                  amount: opening.plus(received),
                  parts: { openingBalance: opening, receipts: received },
                }
              : { label: this.text(L.sourceReceipts, lang), amount: received },
            formula: includesOpening
              ? 'SOURCE_EXPENSES / (DEDICATED_OPENING + SOURCE_RECEIPTS) × 100'
              : 'SOURCE_EXPENSES / SOURCE_RECEIPTS × 100',
            basis: f.basis,
            includesOpeningBalance: includesOpening,
            notes: includesOpening ? [] : ['OPENING_NOT_ATTRIBUTABLE'],
            lang,
          }),
        };
      }),
    );
    const levels = new Map<string, { received: Decimal; spent: Decimal }>();
    for (const item of items) {
      const entry = levels.get(item.fundingLevel) ?? { received: ZERO, spent: ZERO };
      levels.set(item.fundingLevel, {
        received: entry.received.plus(item.received),
        spent: entry.spent.plus(item.spent),
      });
    }
    return {
      sources: items,
      byFundingLevel: [...levels.entries()].map(([level, v]) => ({
        level,
        label: LEVEL_LABEL[level][lang],
        received: money(v.received),
        spent: money(v.spent),
        balance: money(v.received.minus(v.spent)),
      })),
      totals: { received: money(totalReceived), spent: money(totalSpent) },
    };
  }

  /** Scheme-wise funds (D5) and utilisation (D6); the last row makes the rows add up to the totals (R3). */
  async schemes(ctx: AnalyticsContext) {
    const f: LedgerFilter = {
      ...ctx.filter,
      fundSourceId: undefined,
      categoryId: undefined,
      projectId: undefined,
    };
    const all: LedgerFilter = { ...f, schemeId: undefined };
    const lang = ctx.lang;
    const [rows, releases, dedicated, sanctioned, [total], totalOpening] = await Promise.all([
      this.flows(f, GROUP_KEYS.scheme),
      this.flows(f, GROUP_KEYS.scheme, Prisma.sql`AND t."sourceKind" = 'GRANT_RELEASE'`),
      this.prisma.$queryRaw<{ k: string }[]>`
        SELECT DISTINCT a."schemeId"::text AS k FROM fund_accounts a
         WHERE ${accountSql(all)} AND a."schemeId" IS NOT NULL
           ${f.schemeId ? Prisma.sql`AND a."schemeId" = ${f.schemeId}::uuid` : Prisma.empty}`,
      this.sanctions(f, 'schemeId'),
      this.flows(all, GROUP_KEYS.all),
      this.opening(all, f.from),
    ]);
    const ids = [
      ...new Set(
        [
          ...rows.map((r) => r.k),
          ...dedicated.map((d) => d.k),
          ...[...sanctioned.keys()].filter((k) => !f.schemeId || k === f.schemeId),
        ].filter((k): k is string => !!k),
      ),
    ];
    const info = await this.prisma.scheme.findMany({
      where: { id: { in: ids } },
      select: { id: true, code: true, name: true },
    });
    const infoBy = new Map(info.map((s) => [s.id, s]));
    const byKey = new Map(rows.map((r) => [r.k, r]));
    const releasedBy = new Map(releases.map((r) => [r.k, dec(r.income)]));
    const items = await Promise.all(
      ids
        .sort((a, b) => (infoBy.get(a)?.code ?? '').localeCompare(infoBy.get(b)?.code ?? ''))
        .map(async (id) => {
          const r = byKey.get(id);
          const opening = (await this.opening({ ...f, schemeId: id }, f.from)) ?? ZERO;
          const received = dec(r?.income);
          const transfersNet = dec(r?.transferIn).minus(dec(r?.transferOut));
          const spent = dec(r?.expense);
          const available = opening.plus(received).plus(transfersNet);
          const s = sanctioned.get(id) ?? null;
          const released = releasedBy.get(id) ?? ZERO;
          return {
            schemeId: id,
            code: infoBy.get(id)?.code ?? null,
            label: resolveLocalized(infoBy.get(id)?.name, lang),
            sanctioned: s === null ? null : money(s),
            released: money(released),
            pendingRelease: s === null ? null : money(s.minus(released)),
            attributableOpening: money(opening),
            received: money(received),
            transfersNet: money(transfersNet),
            available: money(available),
            spent: money(spent),
            remaining: money(available.minus(spent)),
            utilization: ratio({
              numerator: { label: this.text(L.schemeSpent, lang), amount: spent },
              denominator: {
                label: this.text(L.schemeAvailable, lang),
                amount: available,
                parts: { openingBalance: opening, receipts: received, transfersNet },
              },
              formula: 'SCHEME_EXPENSES / (ATTRIBUTABLE_OPENING + SCHEME_RECEIPTS + NET_TRANSFERS) × 100',
              basis: f.basis,
              includesOpeningBalance: true,
              lang,
            }),
            sanctionUtilization:
              s === null
                ? null
                : ratio({
                    numerator: { label: this.text(L.schemeSpent, lang), amount: spent },
                    denominator: { label: this.text(L.sanctioned, lang), amount: s },
                    formula: 'SCHEME_EXPENSES / SANCTIONED × 100',
                    basis: f.basis,
                    includesOpeningBalance: false,
                    lang,
                  }),
          };
        }),
    );
    const totalIncome = dec(total?.income);
    const totalExpense = dec(total?.expense);
    const totalTransfers = dec(total?.transferIn).minus(dec(total?.transferOut));
    const notLinked = f.schemeId
      ? null
      : (() => {
          const opening = (totalOpening ?? ZERO).minus(sum(items.map((i) => dec(i.attributableOpening))));
          const received = totalIncome.minus(sum(items.map((i) => dec(i.received))));
          const transfersNet = totalTransfers.minus(sum(items.map((i) => dec(i.transfersNet))));
          const spent = totalExpense.minus(sum(items.map((i) => dec(i.spent))));
          return {
            schemeId: null,
            code: null,
            label: this.text(L.noScheme, lang),
            attributableOpening: money(opening),
            received: money(received),
            transfersNet: money(transfersNet),
            spent: money(spent),
            remaining: money(opening.plus(received).plus(transfersNet).minus(spent)),
          };
        })();
    return {
      schemes: items,
      notLinked,
      totals: f.schemeId
        ? null
        : {
            openingBalance: money(totalOpening ?? ZERO),
            received: money(totalIncome),
            spent: money(totalExpense),
            remaining: money(
              (totalOpening ?? ZERO).plus(totalIncome).plus(totalTransfers).minus(totalExpense),
            ),
          },
    };
  }

  /** Expense-category-wise expenses with their share of all expenses (R5). */
  async categories(ctx: AnalyticsContext) {
    const f = ctx.filter;
    const lang = ctx.lang;
    const rows = await this.flows(f, GROUP_KEYS.category, Prisma.sql`AND t.direction = 'EXPENSE'`);
    const info = await this.prisma.expenseCategory.findMany({
      where: { id: { in: rows.map((r) => r.k).filter((k): k is string => !!k) } },
      select: { id: true, code: true, name: true, sortOrder: true, isActive: true },
    });
    const infoBy = new Map(info.map((c) => [c.id, c]));
    const total = sum(rows.map((r) => dec(r.expense)));
    const items = rows
      .map((r) => {
        const c = r.k ? infoBy.get(r.k) : undefined;
        const amount = dec(r.expense);
        const share = ratio({
          numerator: { label: this.text(L.categoryAmount, lang), amount },
          denominator: { label: this.text(L.totalExpenses, lang), amount: total },
          formula: 'CATEGORY_EXPENSES / TOTAL_EXPENSES × 100',
          basis: f.basis,
          includesOpeningBalance: false,
          lang,
        });
        return {
          categoryId: r.k,
          code: c?.code ?? null,
          label: c ? resolveLocalized(c.name, lang) : null,
          amount: money(amount),
          count: r.expenseCount,
          reversalCount: r.reversalCount,
          sharePercent: share.percent,
          share,
          sortOrder: c?.sortOrder ?? 0,
        };
      })
      .sort((a, b) => dec(b.amount).comparedTo(dec(a.amount)) || a.sortOrder - b.sortOrder);
    return { categories: items, total: money(total) };
  }

  /** Project-wise expenditure against the estimate. Public: titles of published projects only. */
  async projects(ctx: AnalyticsContext) {
    const f = ctx.filter;
    const lang = ctx.lang;
    const rows = await this.flows(f, GROUP_KEYS.project, Prisma.sql`AND t.direction = 'EXPENSE'`);
    const info = await this.prisma.project.findMany({
      where: { id: { in: rows.map((r) => r.k).filter((k): k is string => !!k) } },
      select: {
        id: true,
        workCode: true,
        title: true,
        status: true,
        estimatedCost: true,
        contentStatus: true,
      },
    });
    const infoBy = new Map(info.map((p) => [p.id, p]));
    const publicView = ctx.audience === 'PUBLIC';
    const items = rows
      .map((r) => {
        const p = r.k ? infoBy.get(r.k) : undefined;
        const visible = p && (!publicView || p.contentStatus === 'PUBLISHED');
        const spent = dec(r.expense);
        return {
          projectId: r.k === null || (publicView && !visible) ? null : r.k,
          workCode: visible ? (p.workCode ?? null) : null,
          label: !r.k
            ? this.text(L.noProject, lang)
            : visible
              ? resolveLocalized(p.title, lang)
              : this.text(L.unpublishedWork, lang),
          status: visible ? p.status : null,
          estimatedCost: visible ? money(p.estimatedCost) : null,
          spent: money(spent),
          count: r.expenseCount,
          percentOfEstimate:
            visible && r.k
              ? ratio({
                  numerator: { label: this.text(L.projectSpent, lang), amount: spent },
                  denominator: {
                    label: this.text(L.estimate, lang),
                    amount: dec(p.estimatedCost.toString()),
                  },
                  formula: 'PROJECT_EXPENSES / ESTIMATED_COST × 100',
                  basis: f.basis,
                  includesOpeningBalance: false,
                  lang,
                })
              : null,
        };
      })
      .sort((a, b) => dec(b.spent).comparedTo(dec(a.spent)));
    return { projects: items, total: money(sum(rows.map((r) => dec(r.expense)))) };
  }

  /** Drill-down lines from the ledger view. Public: published income / expense lines, public fields only (D8). */
  async transactions(ctx: AnalyticsContext, page: number, pageSize: number, direction?: string) {
    const f = ctx.filter;
    const publicView = ctx.audience === 'PUBLIC';
    const where = Prisma.sql`${scopeSql('l', f)} ${dimensionSql(f, 'l')}
      AND l."entryDate" BETWEEN ${f.from}::date AND ${f.to}::date
      ${publicView ? Prisma.sql`AND l."publicationStatus" = 'PUBLISHED' AND l.direction IN ('INCOME', 'EXPENSE')` : Prisma.empty}
      ${direction ? Prisma.sql`AND l.direction::text = ${direction}` : Prisma.empty}`;
    const [rows, [{ total }]] = await Promise.all([
      this.prisma.$queryRaw<Record<string, unknown>[]>`
        SELECT l."entryId" AS id, l."sourceKind"::text AS kind, l."entryDate", l.direction::text AS direction,
               l."entryType"::text AS "entryType", l.amount::text AS amount,
               l."fundSourceId", fs.code AS "fundSourceCode", fs.name AS "fundSourceName",
               l."schemeId", sc.name AS "schemeName", l."categoryId", ec.code AS "categoryCode", ec.name AS "categoryName",
               l."projectId", p.title AS "projectTitle", p."workCode", p."contentStatus"::text AS "projectStatus",
               v."revenueType"::text AS "revenueType",
               COALESCE(e.description, v.description, tr.description, al.purpose) AS description,
               l."fundAccountId", fa.code AS "fundAccountCode", e."voucherNumber", e."payeeName",
               COALESCE(e."transactionReference", r."transactionReference", tr."transactionReference", v."referenceNumber") AS reference,
               l."publicationStatus"::text AS "publicationStatus", l."postedAt"
          FROM finance_ledger_entries l
          LEFT JOIN expenses e ON l."sourceKind" = 'EXPENSE' AND e.id = l."entryId"
          LEFT JOIN revenue_receipts v ON l."sourceKind" = 'OWN_REVENUE' AND v.id = l."entryId"
          LEFT JOIN fund_releases r ON l."sourceKind" = 'GRANT_RELEASE' AND r.id = l."entryId"
          LEFT JOIN fund_allocations al ON al.id = r."allocationId"
          LEFT JOIN fund_transfers tr ON l."sourceKind" = 'FUND_TRANSFER' AND tr.id = l."entryId"
          LEFT JOIN fund_sources fs ON fs.id = l."fundSourceId"
          LEFT JOIN schemes sc ON sc.id = l."schemeId"
          LEFT JOIN expense_categories ec ON ec.id = l."categoryId"
          LEFT JOIN projects p ON p.id = l."projectId"
          LEFT JOIN fund_accounts fa ON fa.id = l."fundAccountId"
         WHERE ${where}
         ORDER BY l."entryDate" DESC, l."postedAt" DESC, l."entryId", l.direction
         LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      this.prisma.$queryRaw<{ total: number }[]>`
        SELECT count(*)::int AS total FROM finance_ledger_entries l WHERE ${where}`,
    ]);
    const lang = ctx.lang;
    const data = rows.map((r) => {
      const projectVisible = r.projectId && (!publicView || r.projectStatus === 'PUBLISHED');
      const common = {
        id: r.id,
        kind: r.kind,
        date: (r.entryDate as Date).toISOString().slice(0, 10),
        direction: r.direction,
        entryType: r.entryType,
        amount: money(r.amount as string),
        fundSource: r.fundSourceId
          ? { id: r.fundSourceId, code: r.fundSourceCode, label: resolveLocalized(r.fundSourceName, lang) }
          : null,
        scheme: r.schemeId ? { id: r.schemeId, label: resolveLocalized(r.schemeName, lang) } : null,
        category: r.categoryId
          ? { id: r.categoryId, code: r.categoryCode, label: resolveLocalized(r.categoryName, lang) }
          : null,
        project: projectVisible
          ? { id: r.projectId, workCode: r.workCode, label: resolveLocalized(r.projectTitle, lang) }
          : null,
        revenueType: r.revenueType,
        description: resolveLocalized(r.description, lang),
      };
      if (publicView) return common;
      return {
        ...common,
        fundAccount: { id: r.fundAccountId, code: r.fundAccountCode },
        voucherNumber: r.voucherNumber,
        payeeName: r.payeeName,
        reference: r.reference,
        publicationStatus: r.publicationStatus,
        postedAt: (r.postedAt as Date | null)?.toISOString() ?? null,
      };
    });
    return { data, page: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) } };
  }

  // ----- envelope -----

  async meta(ctx: AnalyticsContext, extra: Record<string, unknown> = {}) {
    const f = ctx.filter;
    const [openingBalanceStatus, versions] = await Promise.all([
      this.openingBalanceStatus(ctx),
      this.versions(f),
    ]);
    const asOf = new Date().toISOString();
    return {
      scope: { level: f.scope.level, id: f.scope.id, name: ctx.scopeName },
      filters: {
        financialYear: ctx.query.financialYear ?? null,
        month: ctx.query.month ?? null,
        fundAccountId: f.fundAccountId ?? null,
        fundSourceId: f.fundSourceId ?? null,
        schemeId: f.schemeId ?? null,
        categoryId: f.categoryId ?? null,
        projectId: f.projectId ?? null,
        ...(ctx.audience === 'ADMIN' && f.allowedAccountIds ? { fundAccountLimit: f.allowedAccountIds } : {}),
      },
      period: { from: f.from, to: f.to },
      basis: f.basis,
      openingBalanceMode: openingMode(f),
      coverage:
        ctx.audience === 'PUBLIC'
          ? {
              label: L.publishedOnly,
              text: L.publishedOnly[ctx.lang],
              publishedThrough: versions.publishedThrough,
              lastPublishedAt: versions.lastPublishedAt,
              asOf,
            }
          : null,
      openingBalanceStatus,
      currency: 'INR',
      language: ctx.lang,
      asOf,
      ledgerVersion:
        ctx.audience === 'PUBLIC'
          ? `${f.scope.level}:${f.scope.id}:${versions.lastPublishedAt ?? 'none'}`
          : `${f.scope.level}:${f.scope.id}:${versions.updatedAt ?? 'none'}`,
      ...extra,
    };
  }

  private async versions(f: LedgerFilter) {
    const published = { ...f, basis: 'PUBLISHED' as const };
    const [row] = await this.prisma.$queryRaw<
      { updatedAt: Date | null; publishedThrough: Date | null; lastPublishedAt: Date | null }[]
    >`
      SELECT (SELECT max(t."updatedAt") FROM finance_daily_totals t WHERE ${scopeSql('t', f)}) AS "updatedAt",
             (SELECT max(t."entryDate") FROM finance_daily_totals t WHERE ${scopeSql('t', f)} AND ${activeRowSql('PUBLISHED')}) AS "publishedThrough",
             GREATEST(
               (SELECT max(x."publishedAt") FROM fund_releases x WHERE ${scopeSql('x', published)} AND x."publicationStatus" = 'PUBLISHED'),
               (SELECT max(x."publishedAt") FROM revenue_receipts x WHERE ${scopeSql('x', published)} AND x."publicationStatus" = 'PUBLISHED'),
               (SELECT max(x."publishedAt") FROM expenses x WHERE ${scopeSql('x', published)} AND x."publicationStatus" = 'PUBLISHED'),
               (SELECT max(x."publishedAt") FROM fund_account_opening_balances x WHERE ${scopeSql('x', published)} AND x."publicationStatus" = 'PUBLISHED')
             ) AS "lastPublishedAt"`;
    return {
      updatedAt: row.updatedAt?.toISOString() ?? null,
      publishedThrough: row.publishedThrough?.toISOString().slice(0, 10) ?? null,
      lastPublishedAt: row.lastPublishedAt?.toISOString() ?? null,
    };
  }
}
