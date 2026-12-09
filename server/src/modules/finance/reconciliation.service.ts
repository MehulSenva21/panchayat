import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { money } from './money';

export interface ReconciliationCheck {
  code: string;
  description: string;
  status: 'PASS' | 'FAIL';
  discrepancies: number;
}

export interface Discrepancy {
  code: string;
  gramPanchayatId: string | null;
  [key: string]: unknown;
}

export interface ReconciliationReport {
  runId: string;
  scope: { gramPanchayatId: string | null };
  startedAt: string;
  finishedAt: string;
  ok: boolean;
  checks: ReconciliationCheck[];
  discrepancies: Discrepancy[];
  /** Reconciliation never changes data; this is always false. */
  modifiedData: false;
}

const MAX_STORED_DISCREPANCIES = 500;
export const RECONCILIATION_ACTION = 'finance.reconciliation.run';

/**
 * Nightly (and on-demand) reconciliation of the finance ledger. Strictly read-only: it recalculates totals from the
 * source transactions and compares them with the daily rollup, balances, closings and carry-forwards, and reports
 * every difference. It never changes posted transactions, historical records or the rollup.
 */
@Injectable()
export class FinanceReconciliationService {
  private readonly logger = new Logger(FinanceReconciliationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async run(gramPanchayatId: string | null): Promise<ReconciliationReport> {
    const startedAt = new Date().toISOString();
    const gp = (alias: string) =>
      gramPanchayatId
        ? Prisma.sql`${Prisma.raw(`${alias}."gramPanchayatId"`)} = ${gramPanchayatId}::uuid`
        : Prisma.sql`TRUE`;

    const [rollup, sourceTotals, negative, closedNotEmpty, closings, carryForwards, transfers] =
      await Promise.all([
        // 1. Rollup = ledger view, day by day and dimension by dimension (R8).
        this.prisma.$queryRaw<Record<string, unknown>[]>`
        SELECT d."gramPanchayatId", d."entryDate", d."dimensionKey", d.rollup_posted::text, d.ledger_posted::text,
               d.rollup_published::text, d.ledger_published::text
          FROM finance_rollup_differences(${gramPanchayatId}::uuid) d`,
        // 2. Totals recalculated directly from the source tables (independent of the view) = rollup, per FY and
        //    direction, amounts and counts, posted and published.
        this.prisma.$queryRaw<Record<string, unknown>[]>`
        WITH src AS (
          SELECT r."gramPanchayatId" AS gp, indian_fy(r."receivedOn") AS fy, 'INCOME' AS dir, r."entryType"::text AS et,
                 CASE WHEN r."entryType" = 'REVERSAL' THEN -r.amount ELSE r.amount END AS amt, r."publicationStatus"::text AS pub
            FROM fund_releases r WHERE r."postingStatus" = 'POSTED' AND ${gp('r')}
          UNION ALL
          SELECT v."gramPanchayatId", v."financialYear", 'INCOME', v."entryType"::text,
                 CASE WHEN v."entryType" = 'REVERSAL' THEN -v.amount ELSE v.amount END, v."publicationStatus"::text
            FROM revenue_receipts v WHERE v."postingStatus" = 'POSTED' AND ${gp('v')}
          UNION ALL
          SELECT e."gramPanchayatId", e."financialYear", 'EXPENSE', e."entryType"::text,
                 CASE WHEN e."entryType" = 'REVERSAL' THEN -e.amount ELSE e.amount END, e."publicationStatus"::text
            FROM expenses e WHERE e."postingStatus" = 'POSTED' AND ${gp('e')}
          UNION ALL
          SELECT t."gramPanchayatId", t."financialYear", d.dir, t."entryType"::text,
                 CASE WHEN t."entryType" = 'REVERSAL' THEN -t.amount ELSE t.amount END, t."publicationStatus"::text
            FROM fund_transfers t CROSS JOIN (VALUES ('TRANSFER_IN'), ('TRANSFER_OUT')) d(dir)
           WHERE t."postingStatus" = 'POSTED' AND ${gp('t')}),
        s AS (
          SELECT gp, fy, dir, sum(amt) AS posted, COALESCE(sum(amt) FILTER (WHERE pub = 'PUBLISHED'), 0) AS published,
                 count(*) FILTER (WHERE et <> 'REVERSAL') AS entries, count(*) FILTER (WHERE et = 'REVERSAL') AS reversals
            FROM src GROUP BY 1, 2, 3),
        r AS (
          SELECT t."gramPanchayatId" AS gp, t."financialYear" AS fy, t.direction::text AS dir,
                 sum(t."postedAmount") AS posted, sum(t."publishedAmount") AS published,
                 sum(t."postedEntryCount") AS entries, sum(t."postedReversalCount") AS reversals
            FROM finance_daily_totals t WHERE ${gp('t')} GROUP BY 1, 2, 3)
        SELECT COALESCE(s.gp, r.gp) AS "gramPanchayatId", COALESCE(s.fy, r.fy) AS "financialYear", COALESCE(s.dir, r.dir) AS direction,
               COALESCE(s.posted, 0)::text AS "sourcePosted", COALESCE(r.posted, 0)::text AS "rollupPosted",
               COALESCE(s.published, 0)::text AS "sourcePublished", COALESCE(r.published, 0)::text AS "rollupPublished",
               COALESCE(s.entries, 0)::int AS "sourceEntries", COALESCE(r.entries, 0)::int AS "rollupEntries",
               COALESCE(s.reversals, 0)::int AS "sourceReversals", COALESCE(r.reversals, 0)::int AS "rollupReversals"
          FROM s FULL JOIN r ON r.gp = s.gp AND r.fy = s.fy AND r.dir = s.dir
         WHERE COALESCE(s.posted, 0) <> COALESCE(r.posted, 0) OR COALESCE(s.published, 0) <> COALESCE(r.published, 0)
            OR COALESCE(s.entries, 0) <> COALESCE(r.entries, 0) OR COALESCE(s.reversals, 0) <> COALESCE(r.reversals, 0)`,
        // 3. D10: no (non-LEGACY) account below zero on any day.
        this.prisma.$queryRaw<Record<string, unknown>[]>`
        SELECT a."gramPanchayatId", a.id AS "fundAccountId", a.code,
               fund_account_min_balance_from(a.id, indian_fy_start(a."firstFinancialYear"))::text AS "lowestBalance"
          FROM fund_accounts a
         WHERE a.kind <> 'LEGACY' AND ${gp('a')}
           AND fund_account_min_balance_from(a.id, indian_fy_start(a."firstFinancialYear")) < 0`,
        // 4. Closed accounts hold nothing.
        this.prisma.$queryRaw<Record<string, unknown>[]>`
        SELECT a."gramPanchayatId", a.id AS "fundAccountId", a.code,
               fund_account_min_balance_from(a.id, '9999-12-31')::text AS balance
          FROM fund_accounts a
         WHERE a.status = 'CLOSED' AND ${gp('a')} AND fund_account_min_balance_from(a.id, '9999-12-31') <> 0`,
        // 5. Latest posted closing of each year still equals the ledger; its arithmetic holds.
        this.prisma.$queryRaw<Record<string, unknown>[]>`
        SELECT c."gramPanchayatId", c.id AS "closingId", c."financialYear", c.version,
               c."openingTotal"::text, c."incomeTotal"::text, c."expenseTotal"::text, c."closingTotal"::text,
               t.opening::text AS "ledgerOpening", t.income::text AS "ledgerIncome", t.expense::text AS "ledgerExpense",
               (c."openingTotal" + c."incomeTotal" - c."expenseTotal" = c."closingTotal") AS "arithmeticOk",
               ((c."openingTotal", c."incomeTotal", c."expenseTotal") = (t.opening, t.income, t.expense)) AS "isCurrent"
          FROM financial_year_closings c
          CROSS JOIN LATERAL financial_year_totals(c."gramPanchayatId", c."financialYear") t
         WHERE c."postingStatus" = 'POSTED' AND ${gp('c')}
           AND c.version = (SELECT max(x.version) FROM financial_year_closings x WHERE x."gramPanchayatId" = c."gramPanchayatId"
                              AND x."financialYear" = c."financialYear" AND x."postingStatus" = 'POSTED')`,
        // 6. Carry-forwards of each latest current closing exist for every account and equal the computed opening.
        this.prisma.$queryRaw<Record<string, unknown>[]>`
        WITH latest AS (
          SELECT c.* FROM financial_year_closings c
           WHERE c."postingStatus" = 'POSTED' AND ${gp('c')}
             AND c.version = (SELECT max(x.version) FROM financial_year_closings x WHERE x."gramPanchayatId" = c."gramPanchayatId"
                                AND x."financialYear" = c."financialYear" AND x."postingStatus" = 'POSTED')
             AND financial_year_closing_is_current(c.id))
        SELECT l."gramPanchayatId", l.id AS "closingId", l."financialYear", a.id AS "fundAccountId", a.code,
               o.amount::text AS "carryForward",
               fund_account_opening(a.id, indian_fy(indian_fy_start(l."financialYear") + 366))::text AS "computedOpening"
          FROM latest l
          JOIN fund_accounts a ON a."gramPanchayatId" = l."gramPanchayatId" AND a."firstFinancialYear" <= l."financialYear"
          LEFT JOIN fund_account_opening_balances o ON o."closingId" = l.id AND o."fundAccountId" = a.id
         WHERE o.id IS NULL
            OR o.amount <> fund_account_opening(a.id, indian_fy(indian_fy_start(l."financialYear") + 366))`,
        // 7. R2: transfers in = transfers out, per Panchayat and day.
        this.prisma.$queryRaw<Record<string, unknown>[]>`
        SELECT t."gramPanchayatId", t."entryDate",
               COALESCE(sum(t."postedAmount") FILTER (WHERE t.direction = 'TRANSFER_IN'), 0)::text AS "transferIn",
               COALESCE(sum(t."postedAmount") FILTER (WHERE t.direction = 'TRANSFER_OUT'), 0)::text AS "transferOut"
          FROM finance_daily_totals t
         WHERE t.direction IN ('TRANSFER_IN', 'TRANSFER_OUT') AND ${gp('t')}
         GROUP BY 1, 2
        HAVING COALESCE(sum(t."postedAmount") FILTER (WHERE t.direction = 'TRANSFER_IN'), 0)
            <> COALESCE(sum(t."postedAmount") FILTER (WHERE t.direction = 'TRANSFER_OUT'), 0)`,
      ]);

    const tag = (code: string, rows: Record<string, unknown>[]): Discrepancy[] =>
      rows.map((r) => ({
        code,
        ...Object.fromEntries(
          Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString().slice(0, 10) : v]),
        ),
        gramPanchayatId: (r.gramPanchayatId as string | null) ?? null,
      }));
    const outOfDate = closings.filter((c) => !c.isCurrent);
    const badArithmetic = closings.filter((c) => !c.arithmeticOk);
    const groups: [string, string, Discrepancy[]][] = [
      [
        'ROLLUP_MATCHES_LEDGER',
        'Daily summary table equals the ledger view (posted and published)',
        tag('ROLLUP_MISMATCH', rollup),
      ],
      [
        'TOTALS_MATCH_SOURCE_TRANSACTIONS',
        'Totals and counts recalculated from the source transactions equal the daily summary table',
        tag('SOURCE_TOTALS_MISMATCH', sourceTotals),
      ],
      [
        'NO_NEGATIVE_BALANCE',
        'No fund account below zero on any day (D10)',
        tag('NEGATIVE_BALANCE', negative),
      ],
      [
        'CLOSED_ACCOUNTS_EMPTY',
        'Closed fund accounts have a zero balance',
        tag('CLOSED_ACCOUNT_NOT_EMPTY', closedNotEmpty),
      ],
      [
        'CLOSINGS_CURRENT',
        'Each posted year closing still equals the ledger',
        tag('CLOSING_OUT_OF_DATE', outOfDate),
      ],
      [
        'CLOSING_ARITHMETIC',
        'Closing = opening + income − expenses',
        tag('CLOSING_ARITHMETIC', badArithmetic),
      ],
      [
        'CARRY_FORWARDS_MATCH',
        'Carry-forward balances exist for every account and equal the previous year’s closing balance',
        tag('CARRY_FORWARD_MISMATCH', carryForwards),
      ],
      [
        'TRANSFERS_BALANCE',
        'Transfers in = transfers out, per Panchayat and day (R2)',
        tag('TRANSFER_IMBALANCE', transfers),
      ],
    ];
    const discrepancies = groups.flatMap(([, , d]) => d).map((d) => this.formatMoney(d));
    return {
      runId: randomUUID(),
      scope: { gramPanchayatId },
      startedAt,
      finishedAt: new Date().toISOString(),
      ok: discrepancies.length === 0,
      checks: groups.map(([code, description, d]) => ({
        code,
        description,
        status: d.length === 0 ? 'PASS' : 'FAIL',
        discrepancies: d.length,
      })),
      discrepancies,
      modifiedData: false,
    };
  }

  private formatMoney(d: Discrepancy): Discrepancy {
    const out: Discrepancy = { ...d };
    for (const [k, v] of Object.entries(d)) {
      if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && k !== 'version' && k !== 'dimensionKey')
        out[k] = money(v);
    }
    return out;
  }

  /** Runs and stores the report in the audit log (append-only); logs every discrepancy. */
  async runAndStore(gramPanchayatId: string | null, actorId: string | null, requestId?: string) {
    const report = await this.run(gramPanchayatId);
    for (const d of report.discrepancies) {
      this.logger.warn({ discrepancy: d, runId: report.runId }, 'Finance reconciliation discrepancy');
    }
    const stored = { ...report, discrepancies: report.discrepancies.slice(0, MAX_STORED_DISCREPANCIES) };
    await this.audit.record(
      {
        actorId,
        action: RECONCILIATION_ACTION,
        entityType: 'finance_reconciliation',
        gramPanchayatId,
        changes: JSON.parse(JSON.stringify(stored)) as Prisma.InputJsonValue,
      },
      { requestId },
    );
    this.logger.log(
      { runId: report.runId, ok: report.ok, discrepancies: report.discrepancies.length, gramPanchayatId },
      'Finance reconciliation finished',
    );
    return report;
  }

  async storedRuns(gramPanchayatId: string | null, limit = 20) {
    const rows = await this.prisma.auditLog.findMany({
      where: { action: RECONCILIATION_ACTION, gramPanchayatId },
      orderBy: { id: 'desc' },
      take: limit,
      select: { id: true, createdAt: true, actorId: true, changes: true },
    });
    return rows.map((r) => ({
      auditLogId: r.id.toString(),
      createdAt: r.createdAt.toISOString(),
      triggeredBy: r.actorId ?? 'NIGHTLY_JOB',
      report: r.changes,
    }));
  }
}
