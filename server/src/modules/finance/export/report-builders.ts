import { type LanguageCode } from '../../../common/i18n/localized-text';
import { type FinanceAnalyticsService } from '../analytics.service';
import {
  type Bilingual,
  type Cell,
  enumLabel,
  H,
  NOTES,
  type ReportColumn,
  type ReportSection,
  SECTION,
  TOTAL,
} from './report-model';

/**
 * Maps analytics service results to report sections. Values are copied as returned (money strings, percent
 * strings, counts); totals rows are the service's own totals. Nothing is added up here, so an export always shows
 * the figures of the dashboard endpoint with the same filters.
 */
type A = FinanceAnalyticsService;
type Result<K extends keyof A> = A[K] extends (...args: never[]) => Promise<infer R> ? R : never;

export interface Built {
  sections: ReportSection[];
  notes: Bilingual[];
}

const col = (key: string, header: Bilingual, kind: ReportColumn['kind'], width?: number): ReportColumn => ({
  key,
  header,
  kind,
  width,
});

/** The first text column of a totals row carries the "Total" label. */
function totalsRow(columns: ReportColumn[], values: Record<string, Cell>, lang: LanguageCode) {
  const row: Record<string, Cell> = { ...values };
  const first = columns.find((c) => c.kind !== 'money' && c.kind !== 'int' && c.kind !== 'percent');
  if (first && (row[first.key] === undefined || row[first.key] === null)) row[first.key] = TOTAL[lang];
  return row;
}

function pick(source: Record<string, unknown>, columns: ReportColumn[]): Record<string, Cell> {
  const row: Record<string, Cell> = {};
  for (const c of columns) {
    const v = source[c.key];
    row[c.key] = v === undefined ? null : (v as Cell);
  }
  return row;
}

// ----- daily / monthly -----

export function buildSeries(
  data: Result<'daily'>,
  keyName: 'date' | 'month',
  admin: boolean,
  lang: LanguageCode,
): Built {
  const columns = [
    col(keyName, keyName === 'date' ? H.date : H.month, keyName, 1.1),
    col('openingBalance', H.opening, 'money', 1.3),
    col('income', H.income, 'money', 1.3),
    col('expenses', H.expenses, 'money', 1.3),
    col('net', H.net, 'money', 1.3),
    ...(admin
      ? [col('transferIn', H.transferIn, 'money', 1.2), col('transferOut', H.transferOut, 'money', 1.2)]
      : []),
    col('closingBalance', H.closing, 'money', 1.3),
    col('incomeCount', H.incomeCount, 'int', 0.8),
    col('expenseCount', H.expenseCount, 'int', 0.8),
    col('reversalCount', H.reversalCount, 'int', 0.8),
  ];
  return {
    sections: [
      {
        title: SECTION.main,
        columns,
        rows: data.items.map((i) => pick(i as Record<string, unknown>, columns)),
        totals: totalsRow(columns, pick(data.totals, columns), lang),
      },
    ],
    notes: [NOTES.reversals, ...(admin ? [NOTES.transfers] : [])],
  };
}

// ----- financial years -----

export function buildYearly(data: Result<'yearly'>, lang: LanguageCode): Built {
  const columns = [
    col('financialYear', H.financialYear, 'text', 1),
    col('openingBalance', H.opening, 'money', 1.3),
    col('income', H.income, 'money', 1.3),
    col('expenses', H.expenses, 'money', 1.3),
    col('net', H.net, 'money', 1.3),
    col('closingBalance', H.closing, 'money', 1.3),
    col('utilisation', H.utilisation, 'percent', 0.9),
    col('closingStatus', H.closingStatus, 'text', 1.1),
    col('incomeCount', H.incomeCount, 'int', 0.8),
    col('expenseCount', H.expenseCount, 'int', 0.8),
    col('reversalCount', H.reversalCount, 'int', 0.8),
  ];
  const rows = data.items.map((i) => ({
    ...pick(i, columns),
    utilisation: i.fundUtilization.percent,
    closingStatus: enumLabel('closingStatus', i.closingStatus, lang),
  }));
  return {
    sections: [{ title: SECTION.byYear, columns, rows }],
    notes: [NOTES.utilisation, NOTES.reversals],
  };
}

// ----- opening, receipts, expenses, closing -----

export function buildBalances(
  summary: Result<'summary'>,
  balances: Result<'balances'>,
  admin: boolean,
  lang: LanguageCode,
): Built {
  const summaryColumns = [col('item', H.item, 'text', 3), col('amount', H.amount, 'money', 1.5)];
  const line = (label: Bilingual, amount: string | null) => ({ item: label[lang], amount });
  const s = summary as Record<string, unknown> & typeof summary;
  const transfers = s.transfers;
  const summaryRows: Record<string, Cell>[] = [
    line(H.opening, summary.openingBalance),
    line(H.income, summary.income),
    line(H.expenses, summary.expenses),
    ...(admin && transfers ? [line(H.transferIn, transfers.in), line(H.transferOut, transfers.out)] : []),
    line(H.closing, summary.closingBalance),
    { item: H.utilisation[lang], amount: null, percent: summary.fundUtilization.percent },
  ];
  const summaryWithPercent = [...summaryColumns, col('percent', H.utilisation, 'percent', 1)];

  const yearColumns = [
    col('financialYear', H.financialYear, 'text', 1),
    col('openingBalance', H.opening, 'money', 1.3),
    col('income', H.income, 'money', 1.3),
    col('expenses', H.expenses, 'money', 1.3),
    col('closingBalance', H.closing, 'money', 1.3),
    col('closingStatus', H.closingStatus, 'text', 1.1),
    ...(admin
      ? [
          col('closingRecordTotal', H.closingRecordTotal, 'money', 1.3),
          col('carryForward', H.carryForward, 'money', 1.3),
        ]
      : []),
  ];
  const yearRows = balances.items.map((i) => {
    const record = (i as { closingRecord?: { closingTotal: string; carryForwardTotal: string | null } })
      .closingRecord;
    return {
      ...pick(i, yearColumns),
      closingStatus: enumLabel('closingStatus', i.closingStatus, lang),
      closingRecordTotal: record?.closingTotal ?? null,
      carryForward: record?.carryForwardTotal ?? null,
    };
  });
  return {
    sections: [
      { title: SECTION.periodSummary, columns: summaryWithPercent, rows: summaryRows },
      { title: SECTION.byYear, columns: yearColumns, rows: yearRows },
    ],
    notes: [NOTES.utilisation, NOTES.reversals, ...(admin ? [NOTES.transfers] : [])],
  };
}

// ----- fund accounts (admin) -----

export function buildFundAccounts(data: Result<'fundAccounts'>, lang: LanguageCode): Built {
  const columns = [
    col('code', H.code, 'text', 0.9),
    col('label', H.name, 'text', 2),
    col('kind', H.accountKind, 'text', 0.8),
    col('status', H.accountStatus, 'text', 0.7),
    col('accountNumber', H.accountNumber, 'text', 0.9),
    col('openingBalance', H.opening, 'money', 1.2),
    col('income', H.income, 'money', 1.2),
    col('transferIn', H.transferIn, 'money', 1.2),
    col('expenses', H.expenses, 'money', 1.2),
    col('transferOut', H.transferOut, 'money', 1.2),
    col('closingBalance', H.closing, 'money', 1.2),
  ];
  const rows = data.items.map((a) => ({
    ...pick(a, columns),
    kind: enumLabel('accountKind', a.kind, lang),
    status: enumLabel('accountStatus', a.status, lang),
    accountNumber: a.accountNumberLast4 ? `XXXX${a.accountNumberLast4}` : null,
  }));
  return {
    sections: [
      {
        title: SECTION.main,
        columns,
        rows,
        totals: totalsRow(columns, pick(data.totals, columns), lang),
      },
    ],
    notes: [NOTES.transfers, NOTES.reversals],
  };
}

// ----- funding sources -----

export function buildFundSources(data: Result<'sources'>, lang: LanguageCode): Built {
  const columns = [
    col('code', H.code, 'text', 1),
    col('label', H.name, 'text', 2.2),
    col('fundingLevel', H.fundingLevel, 'text', 1),
    col('sanctioned', H.sanctioned, 'money', 1.2),
    col('attributableOpening', H.attributableOpening, 'money', 1.2),
    col('received', H.received, 'money', 1.2),
    col('spent', H.spent, 'money', 1.2),
    col('balance', H.balance, 'money', 1.2),
    col('share', H.share, 'percent', 0.8),
    col('utilisation', H.utilisation, 'percent', 0.9),
  ];
  const levelLabel = new Map(data.byFundingLevel.map((l) => [l.level, l.label]));
  const rows = data.sources.map((s) => ({
    ...pick(s, columns),
    fundingLevel: levelLabel.get(s.fundingLevel) ?? s.fundingLevel,
    share: s.share.percent,
    utilisation: s.utilization.percent,
  }));
  const levelColumns = [
    col('label', H.fundingLevel, 'text', 2),
    col('received', H.received, 'money', 1.2),
    col('spent', H.spent, 'money', 1.2),
    col('balance', H.balance, 'money', 1.2),
  ];
  return {
    sections: [
      {
        title: SECTION.main,
        columns,
        rows,
        totals: totalsRow(columns, pick(data.totals, columns), lang),
      },
      {
        title: SECTION.byLevel,
        columns: levelColumns,
        rows: data.byFundingLevel.map((l) => pick(l, levelColumns)),
      },
    ],
    notes: [
      {
        en: 'Source utilisation = net expenses charged to the source ÷ (opening of accounts dedicated to it + its receipts) × 100; receipts only where no opening can be attributed.',
        gu: 'સ્ત્રોતનો ઉપયોગ = સ્ત્રોતમાંથી ચોખ્ખો ખર્ચ ÷ (તેના માટેના ખાતાઓની શરૂઆતની સિલક + તેની આવક) × 100; સિલક ફાળવી ન શકાય ત્યાં માત્ર આવક.',
      },
      NOTES.reversals,
    ],
  };
}

// ----- schemes -----

export function buildSchemes(data: Result<'schemes'>, lang: LanguageCode): Built {
  const columns = [
    col('code', H.code, 'text', 1),
    col('label', H.scheme, 'text', 2),
    col('sanctioned', H.sanctioned, 'money', 1.15),
    col('released', H.released, 'money', 1.15),
    col('pendingRelease', H.pendingRelease, 'money', 1.15),
    col('attributableOpening', H.attributableOpening, 'money', 1.15),
    col('received', H.received, 'money', 1.15),
    col('transfersNet', H.transfersNet, 'money', 1.1),
    col('available', H.available, 'money', 1.15),
    col('spent', H.spent, 'money', 1.15),
    col('remaining', H.remaining, 'money', 1.15),
    col('utilisation', H.utilisation, 'percent', 0.85),
    col('sanctionUtilisation', H.sanctionUtilisation, 'percent', 0.85),
  ];
  const rows: Record<string, Cell>[] = data.schemes.map((s) => ({
    ...pick(s, columns),
    utilisation: s.utilization.percent,
    sanctionUtilisation: s.sanctionUtilization?.percent ?? null,
  }));
  if (data.notLinked) rows.push(pick(data.notLinked, columns));
  const totals = data.totals
    ? totalsRow(
        columns,
        {
          attributableOpening: data.totals.openingBalance,
          received: data.totals.received,
          spent: data.totals.spent,
          remaining: data.totals.remaining,
        },
        lang,
      )
    : null;
  return {
    sections: [{ title: SECTION.main, columns, rows, totals }],
    notes: [
      {
        en: 'Scheme utilisation = net scheme expenses ÷ (attributable opening + scheme receipts + net transfers) × 100.',
        gu: 'યોજનાનો ઉપયોગ = યોજનાનો ચોખ્ખો ખર્ચ ÷ (ફાળવેલ શરૂઆતની સિલક + યોજનાની આવક + ચોખ્ખી તબદીલી) × 100.',
      },
      ...(data.notLinked ? [NOTES.notLinked] : []),
      NOTES.reversals,
    ],
  };
}

// ----- expense categories -----

export function buildCategories(data: Result<'categories'>, lang: LanguageCode): Built {
  const columns = [
    col('code', H.code, 'text', 1.2),
    col('label', H.category, 'text', 2.5),
    col('amount', H.expenses, 'money', 1.4),
    col('count', H.entries, 'int', 0.8),
    col('reversalCount', H.reversalCount, 'int', 0.8),
    col('sharePercent', H.share, 'percent', 0.9),
  ];
  return {
    sections: [
      {
        title: SECTION.main,
        columns,
        rows: data.categories.map((c) => pick(c, columns)),
        totals: totalsRow(columns, { amount: data.total }, lang),
      },
    ],
    notes: [NOTES.noOpening, NOTES.reversals],
  };
}

// ----- projects -----

export function buildProjects(data: Result<'projects'>, lang: LanguageCode): Built {
  const columns = [
    col('workCode', H.workCode, 'text', 1.1),
    col('label', H.project, 'text', 2.6),
    col('status', H.projectStatus, 'text', 1),
    col('estimatedCost', H.estimate, 'money', 1.3),
    col('spent', H.spent, 'money', 1.3),
    col('count', H.entries, 'int', 0.7),
    col('ofEstimate', H.ofEstimate, 'percent', 0.9),
  ];
  return {
    sections: [
      {
        title: SECTION.main,
        columns,
        rows: data.projects.map((p) => ({
          ...pick(p, columns),
          status: enumLabel('projectStatus', p.status, lang),
          ofEstimate: p.percentOfEstimate?.percent ?? null,
        })),
        totals: totalsRow(columns, { spent: data.total }, lang),
      },
    ],
    notes: [NOTES.noOpening, NOTES.reversals],
  };
}

// ----- transactions -----

type TxLine = Result<'transactions'>['data'][number] & Record<string, unknown>;

export function buildTransactions(
  summary: Result<'summary'>,
  lines: Result<'transactions'>['data'],
  admin: boolean,
  lang: LanguageCode,
): Built {
  const totalColumns = [col('item', H.item, 'text', 3), col('amount', H.amount, 'money', 1.5)];
  const transfers = (summary as { transfers?: { in: string; out: string } }).transfers;
  const totals: Record<string, Cell>[] = [
    { item: H.income[lang], amount: summary.income },
    { item: H.expenses[lang], amount: summary.expenses },
    { item: H.net[lang], amount: summary.net },
    ...(admin && transfers
      ? [
          { item: H.transferIn[lang], amount: transfers.in },
          { item: H.transferOut[lang], amount: transfers.out },
        ]
      : []),
  ];
  const columns = [
    col('date', H.date, 'date', 0.95),
    { ...col('kind', H.kind, 'text', 1), csvOnly: true },
    col('direction', H.direction, 'text', 0.95),
    col('entryType', H.entryType, 'text', 0.9),
    col('amount', H.amount, 'money', 1.15),
    col('fundSource', H.fundSource, 'text', 1.3),
    col('scheme', H.scheme, 'text', 1.2),
    col('category', H.category, 'text', 1.1),
    col('project', H.project, 'text', 1.2),
    col('revenueType', H.revenueType, 'text', 0.9),
    col('description', H.description, 'text', 1.8),
    ...(admin
      ? [
          col('fundAccount', H.fundAccount, 'text', 0.9),
          col('voucherNumber', H.voucher, 'text', 0.9),
          col('payeeName', H.payee, 'text', 1.2),
          col('reference', H.reference, 'text', 1),
          col('publicationStatus', H.publication, 'text', 0.85),
          { ...col('postedAt', H.postedAt, 'datetime', 1), csvOnly: true },
        ]
      : []),
    { ...col('id', H.entryId, 'text', 1.6), csvOnly: true },
  ];
  const label = (v: unknown) => (v ? ((v as { label?: string | null }).label ?? null) : null);
  const rows = (lines as TxLine[]).map((l) => {
    const row: Record<string, Cell> = {
      date: l.date,
      kind: enumLabel('kind', l.kind, lang),
      direction: enumLabel('direction', l.direction, lang),
      entryType: enumLabel('entryType', l.entryType, lang),
      amount: l.amount,
      fundSource: label(l.fundSource),
      scheme: label(l.scheme),
      category: label(l.category),
      project: label(l.project),
      revenueType: enumLabel('revenueType', l.revenueType, lang),
      description: l.description ?? null,
      id: l.id as string,
    };
    if (admin) {
      row.fundAccount = (l.fundAccount as { code?: string } | undefined)?.code ?? null;
      row.voucherNumber = (l.voucherNumber as string | null) ?? null;
      row.payeeName = (l.payeeName as string | null) ?? null;
      row.reference = (l.reference as string | null) ?? null;
      row.publicationStatus = enumLabel('publicationStatus', l.publicationStatus, lang);
      row.postedAt = (l.postedAt as string | null) ?? null;
    }
    return row;
  });
  return {
    sections: [
      { title: SECTION.allPages, columns: totalColumns, rows: totals },
      { title: SECTION.lines, columns, rows },
    ],
    notes: [NOTES.reversals, NOTES.pageTotals, ...(admin ? [NOTES.transfers, NOTES.confidential] : [])],
  };
}
