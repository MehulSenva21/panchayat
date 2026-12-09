import { type LanguageCode } from '../../../common/i18n/localized-text';

/**
 * A finance report as data: what the CSV and PDF renderers draw. Builders fill it from the analytics service
 * results (report-builders.ts); renderers only format it. Nothing here calculates money.
 */
export type Bilingual = Record<LanguageCode, string>;

export const REPORTS = [
  'daily',
  'monthly',
  'yearly',
  'balances',
  'fund-accounts',
  'fund-sources',
  'schemes',
  'expense-categories',
  'projects',
  'transactions',
] as const;
export type ReportName = (typeof REPORTS)[number];

/** Reports that exist only for signed-in administrators (no public counterpart in the analytics API). */
export const ADMIN_ONLY_REPORTS: readonly ReportName[] = ['fund-accounts'];

export const EXPORT_FORMATS = ['csv', 'pdf'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** How a cell is formatted: money as INR, percent with "%", dates as DD-MM-YYYY in the PDF. */
export type CellKind = 'text' | 'money' | 'percent' | 'int' | 'date' | 'month' | 'datetime';
export type Cell = string | number | null;

export interface ReportColumn {
  key: string;
  header: Bilingual;
  kind: CellKind;
  /** Relative width in the PDF table (default 1). */
  width?: number;
  /** In the CSV only (machine identifiers too wide to read in a printed table). */
  csvOnly?: boolean;
}

export interface ReportSection {
  title: Bilingual;
  columns: ReportColumn[];
  rows: Record<string, Cell>[];
  /** Totals exactly as the analytics service returned them (never summed here). */
  totals?: Record<string, Cell> | null;
}

export interface ReportDocument {
  report: ReportName;
  title: Bilingual;
  audience: 'ADMIN' | 'PUBLIC';
  lang: LanguageCode;
  /** Label / value pairs printed above the tables (Panchayat, period, financial year, basis, generated…). */
  info: { label: Bilingual; value: string }[];
  sections: ReportSection[];
  notes: Bilingual[];
  reportId: string;
  generatedAt: Date;
  /** Present on paginated reports (transactions). */
  page?: { page: number; pageSize: number; total: number; totalPages: number };
  /** ASCII-only file name without extension. */
  fileName: string;
}

// ----- labels -----

export const TITLES: Record<ReportName, Bilingual> = {
  daily: { en: 'Daily income and expense report', gu: 'દૈનિક આવક અને ખર્ચ અહેવાલ' },
  monthly: { en: 'Monthly financial report', gu: 'માસિક નાણાકીય અહેવાલ' },
  yearly: { en: 'Financial-year report', gu: 'નાણાકીય વર્ષ અહેવાલ' },
  balances: {
    en: 'Opening balance, receipts, expenses and closing balance',
    gu: 'શરૂઆતની સિલક, આવક, ખર્ચ અને બંધ સિલક',
  },
  'fund-accounts': { en: 'Fund-account-wise report', gu: 'ભંડોળ ખાતા મુજબ અહેવાલ' },
  'fund-sources': { en: 'Funding-source-wise report', gu: 'ભંડોળ સ્ત્રોત મુજબ અહેવાલ' },
  schemes: { en: 'Scheme-wise utilisation report', gu: 'યોજના મુજબ ઉપયોગ અહેવાલ' },
  'expense-categories': { en: 'Expense-category report', gu: 'ખર્ચના પ્રકાર મુજબ અહેવાલ' },
  projects: { en: 'Project-wise expenditure report', gu: 'કામ મુજબ ખર્ચ અહેવાલ' },
  transactions: { en: 'Transaction detail report', gu: 'વ્યવહારોનો વિગતવાર અહેવાલ' },
};

/** Column headers and info labels, always printed in both languages. */
export const H = {
  date: { en: 'Date', gu: 'તારીખ' },
  month: { en: 'Month', gu: 'મહિનો' },
  financialYear: { en: 'Financial year', gu: 'નાણાકીય વર્ષ' },
  opening: { en: 'Opening balance (₹)', gu: 'શરૂઆતની સિલક (₹)' },
  income: { en: 'Receipts (₹)', gu: 'આવક (₹)' },
  expenses: { en: 'Expenses (₹)', gu: 'ખર્ચ (₹)' },
  net: { en: 'Net (₹)', gu: 'ચોખ્ખું (₹)' },
  transferIn: { en: 'Transfers in (₹)', gu: 'આવેલી તબદીલી (₹)' },
  transferOut: { en: 'Transfers out (₹)', gu: 'ગયેલી તબદીલી (₹)' },
  closing: { en: 'Closing balance (₹)', gu: 'બંધ સિલક (₹)' },
  incomeCount: { en: 'Receipt entries', gu: 'આવકની નોંધો' },
  expenseCount: { en: 'Expense entries', gu: 'ખર્ચની નોંધો' },
  reversalCount: { en: 'Reversals', gu: 'ઉલટ નોંધો' },
  utilisation: { en: 'Utilisation (%)', gu: 'ઉપયોગ (%)' },
  closingStatus: { en: 'Year closing', gu: 'વર્ષ બંધ સ્થિતિ' },
  closingRecordTotal: { en: 'Closing recorded (₹)', gu: 'નોંધાયેલ બંધ સિલક (₹)' },
  carryForward: { en: 'Carried forward (₹)', gu: 'આગળ લઈ જવાયેલ (₹)' },
  item: { en: 'Item', gu: 'વિગત' },
  amount: { en: 'Amount (₹)', gu: 'રકમ (₹)' },
  code: { en: 'Code', gu: 'કોડ' },
  name: { en: 'Name', gu: 'નામ' },
  accountKind: { en: 'Type', gu: 'પ્રકાર' },
  accountStatus: { en: 'Status', gu: 'સ્થિતિ' },
  accountNumber: { en: 'Account no.', gu: 'ખાતા નં.' },
  fundingLevel: { en: 'Funding level', gu: 'ભંડોળ સ્તર' },
  sanctioned: { en: 'Sanctioned (₹)', gu: 'મંજૂર (₹)' },
  released: { en: 'Released (₹)', gu: 'છૂટી કરેલ (₹)' },
  pendingRelease: { en: 'Yet to be released (₹)', gu: 'છૂટી કરવાની બાકી (₹)' },
  attributableOpening: { en: 'Opening attributable (₹)', gu: 'ફાળવેલ શરૂઆતની સિલક (₹)' },
  received: { en: 'Received (₹)', gu: 'મળેલ (₹)' },
  transfersNet: { en: 'Net transfers (₹)', gu: 'ચોખ્ખી તબદીલી (₹)' },
  available: { en: 'Available (₹)', gu: 'ઉપલબ્ધ (₹)' },
  spent: { en: 'Spent (₹)', gu: 'ખર્ચાયેલ (₹)' },
  remaining: { en: 'Remaining (₹)', gu: 'બાકી (₹)' },
  balance: { en: 'Balance (₹)', gu: 'સિલક (₹)' },
  share: { en: 'Share (%)', gu: 'હિસ્સો (%)' },
  sanctionUtilisation: { en: 'Of sanction (%)', gu: 'મંજૂરીના (%)' },
  category: { en: 'Expense category', gu: 'ખર્ચનો પ્રકાર' },
  entries: { en: 'Entries', gu: 'નોંધો' },
  workCode: { en: 'Work code', gu: 'કામ કોડ' },
  project: { en: 'Work', gu: 'કામ' },
  projectStatus: { en: 'Work status', gu: 'કામની સ્થિતિ' },
  estimate: { en: 'Estimated cost (₹)', gu: 'અંદાજિત ખર્ચ (₹)' },
  ofEstimate: { en: 'Of estimate (%)', gu: 'અંદાજના (%)' },
  kind: { en: 'Record', gu: 'નોંધ' },
  direction: { en: 'Direction', gu: 'દિશા' },
  entryType: { en: 'Entry type', gu: 'નોંધનો પ્રકાર' },
  fundSource: { en: 'Funding source', gu: 'ભંડોળ સ્ત્રોત' },
  scheme: { en: 'Scheme', gu: 'યોજના' },
  revenueType: { en: 'Revenue type', gu: 'આવકનો પ્રકાર' },
  description: { en: 'Description', gu: 'વર્ણન' },
  fundAccount: { en: 'Fund account', gu: 'ભંડોળ ખાતું' },
  voucher: { en: 'Voucher no.', gu: 'વાઉચર નં.' },
  payee: { en: 'Payee', gu: 'ચુકવણી મેળવનાર' },
  reference: { en: 'Reference', gu: 'સંદર્ભ' },
  publication: { en: 'Publication', gu: 'પ્રકાશન' },
  postedAt: { en: 'Posted at', gu: 'નોંધાયાનો સમય' },
  entryId: { en: 'Entry ID', gu: 'નોંધ ID' },
} satisfies Record<string, Bilingual>;

export const INFO = {
  scope: { en: 'Gram Panchayat / area', gu: 'ગ્રામ પંચાયત / વિસ્તાર' },
  scopeLevel: { en: 'Level', gu: 'સ્તર' },
  financialYear: { en: 'Financial year', gu: 'નાણાકીય વર્ષ' },
  period: { en: 'Period', gu: 'સમયગાળો' },
  filters: { en: 'Filters', gu: 'ફિલ્ટર' },
  basis: { en: 'Records included', gu: 'સમાવેલ નોંધો' },
  publishedThrough: { en: 'Published up to', gu: 'પ્રકાશિત તારીખ સુધી' },
  lastPublishedAt: { en: 'Last published on', gu: 'છેલ્લે પ્રકાશિત' },
  openingStatus: { en: 'Opening balance status', gu: 'શરૂઆતની સિલકની સ્થિતિ' },
  generatedAt: { en: 'Generated on', gu: 'તૈયાર કર્યાની તારીખ' },
  generatedBy: { en: 'Generated by', gu: 'તૈયાર કરનાર' },
  reportId: { en: 'Report ID', gu: 'અહેવાલ ID' },
  ledgerVersion: { en: 'Ledger version', gu: 'ખાતાવહી આવૃત્તિ' },
  rows: { en: 'Rows', gu: 'હરોળ' },
  currency: { en: 'Currency', gu: 'ચલણ' },
} satisfies Record<string, Bilingual>;

export const SECTION = {
  main: { en: 'Details', gu: 'વિગતો' },
  periodSummary: { en: 'Summary for the period', gu: 'સમયગાળાનો સારાંશ' },
  byYear: { en: 'By financial year', gu: 'નાણાકીય વર્ષ મુજબ' },
  byLevel: { en: 'By funding level', gu: 'ભંડોળ સ્તર મુજબ' },
  allPages: {
    en: 'Totals for the whole selection (all pages)',
    gu: 'સંપૂર્ણ પસંદગીનો સરવાળો (બધાં પાનાં)',
  },
  lines: { en: 'Transactions', gu: 'વ્યવહારો' },
} satisfies Record<string, Bilingual>;

export const TOTAL: Bilingual = { en: 'Total', gu: 'કુલ' };

export const NOTES = {
  reversals: {
    en: 'Reversals are shown as negative amounts on their own date; adjustments are shown as separate entries. Totals are net of both.',
    gu: 'ઉલટ નોંધો તેમની તારીખે ઋણ રકમ તરીકે દર્શાવેલ છે; સુધારા નોંધો અલગ નોંધ તરીકે દર્શાવેલ છે. સરવાળા બંને પછીના ચોખ્ખા છે.',
  },
  transfers: {
    en: 'Transfers between the Panchayat’s own fund accounts are neither receipts nor expenses.',
    gu: 'પંચાયતના પોતાના ભંડોળ ખાતાઓ વચ્ચેની તબદીલી આવક કે ખર્ચ નથી.',
  },
  utilisation: {
    en: 'Utilisation = net expenses ÷ (opening balance + receipts) × 100, rounded half-up to one decimal.',
    gu: 'ઉપયોગ = ચોખ્ખો ખર્ચ ÷ (શરૂઆતની સિલક + આવક) × 100, એક દશાંશ સુધી.',
  },
  publishedOnly: {
    en: 'Published records only. Entries not yet published by the Gram Panchayat are not included.',
    gu: 'માત્ર પ્રકાશિત નોંધો. ગ્રામ પંચાયતે હજુ પ્રકાશિત ન કરેલી નોંધો સમાવેલ નથી.',
  },
  postedOnly: {
    en: 'Internal report: all posted records, published or not. Entries awaiting posting are not included in any total.',
    gu: 'આંતરિક અહેવાલ: બધી નોંધાયેલી (પોસ્ટ થયેલી) નોંધો, પ્રકાશિત હોય કે ન હોય. પોસ્ટિંગ બાકી નોંધો કોઈ સરવાળામાં નથી.',
  },
  confidential: {
    en: 'Confidential: contains payee, voucher and bank reference details. Do not publish.',
    gu: 'ગોપનીય: ચુકવણી મેળવનાર, વાઉચર અને બેંક સંદર્ભની વિગતો છે. પ્રકાશિત કરશો નહીં.',
  },
  noOpening: {
    en: 'No opening or closing balance: a balance cannot be attributed to an expense category or work.',
    gu: 'શરૂઆતની કે બંધ સિલક નથી: ખર્ચના પ્રકાર કે કામને સિલક ફાળવી શકાતી નથી.',
  },
  pageTotals: {
    en: 'This file holds one page of the transaction list; the totals above cover every page of the selection.',
    gu: 'આ ફાઇલમાં વ્યવહાર યાદીનું એક પાનું છે; ઉપરના સરવાળા પસંદગીનાં બધાં પાનાં માટે છે.',
  },
  notLinked: {
    en: 'The “not linked to a scheme” row makes the scheme rows add up to the Panchayat totals.',
    gu: '“યોજના સાથે જોડાયેલ નથી” હરોળથી યોજનાઓનો સરવાળો પંચાયતના કુલ સાથે મળે છે.',
  },
} satisfies Record<string, Bilingual>;

export const ENUM_LABELS: Record<string, Record<string, Bilingual>> = {
  kind: {
    GRANT_RELEASE: { en: 'Grant received', gu: 'ગ્રાન્ટ મળી' },
    OWN_REVENUE: { en: 'Own revenue', gu: 'પોતાની આવક' },
    EXPENSE: { en: 'Expense', gu: 'ખર્ચ' },
    FUND_TRANSFER: { en: 'Transfer', gu: 'તબદીલી' },
  },
  direction: {
    INCOME: { en: 'Receipt', gu: 'આવક' },
    EXPENSE: { en: 'Expense', gu: 'ખર્ચ' },
    TRANSFER_IN: { en: 'Transfer in', gu: 'આવેલી તબદીલી' },
    TRANSFER_OUT: { en: 'Transfer out', gu: 'ગયેલી તબદીલી' },
  },
  entryType: {
    ORIGINAL: { en: 'Original', gu: 'મૂળ' },
    REVERSAL: { en: 'Reversal', gu: 'ઉલટ નોંધ' },
    ADJUSTMENT: { en: 'Adjustment', gu: 'સુધારા નોંધ' },
  },
  closingStatus: {
    OPEN: { en: 'Open', gu: 'ખુલ્લું' },
    CLOSED: { en: 'Closed', gu: 'બંધ' },
    OUT_OF_DATE: { en: 'Re-closing required', gu: 'ફરી બંધ કરવું જરૂરી' },
  },
  openingStatus: {
    CLOSED: { en: 'From the closed previous year', gu: 'બંધ થયેલ ગયા વર્ષમાંથી' },
    OUT_OF_DATE: {
      en: 'Previous year changed after closing',
      gu: 'બંધ કર્યા પછી ગયા વર્ષમાં ફેરફાર',
    },
    PROVISIONAL: { en: 'Provisional', gu: 'કામચલાઉ' },
  },
  basis: {
    POSTED: { en: 'Posted records (internal)', gu: 'નોંધાયેલી (પોસ્ટ થયેલી) નોંધો — આંતરિક' },
    PUBLISHED: { en: 'Published records only', gu: 'માત્ર પ્રકાશિત નોંધો' },
  },
  publicationStatus: {
    PUBLISHED: { en: 'Published', gu: 'પ્રકાશિત' },
    UNPUBLISHED: { en: 'Not published', gu: 'અપ્રકાશિત' },
  },
  scopeLevel: {
    PANCHAYAT: { en: 'Gram Panchayat', gu: 'ગ્રામ પંચાયત' },
    TALUKA: { en: 'Taluka', gu: 'તાલુકો' },
    DISTRICT: { en: 'District', gu: 'જિલ્લો' },
    STATE: { en: 'State', gu: 'રાજ્ય' },
  },
  accountKind: {
    BANK: { en: 'Bank', gu: 'બેંક' },
    PFMS: { en: 'PFMS', gu: 'PFMS' },
    TREASURY: { en: 'Treasury', gu: 'તિજોરી' },
    CASH: { en: 'Cash', gu: 'રોકડ' },
    LEGACY: { en: 'Legacy (pre-ledger)', gu: 'જૂની નોંધો' },
  },
  accountStatus: {
    ACTIVE: { en: 'Active', gu: 'ચાલુ' },
    CLOSED: { en: 'Closed', gu: 'બંધ' },
  },
  projectStatus: {
    PROPOSED: { en: 'Proposed', gu: 'સૂચિત' },
    SANCTIONED: { en: 'Sanctioned', gu: 'મંજૂર' },
    IN_PROGRESS: { en: 'In progress', gu: 'ચાલુ' },
    COMPLETED: { en: 'Completed', gu: 'પૂર્ણ' },
    ON_HOLD: { en: 'On hold', gu: 'સ્થગિત' },
    CANCELLED: { en: 'Cancelled', gu: 'રદ' },
  },
  revenueType: {
    PROPERTY_TAX: { en: 'Property tax', gu: 'મિલકત વેરો' },
    WATER_TAX: { en: 'Water tax', gu: 'પાણી વેરો' },
    LIGHT_TAX: { en: 'Light tax', gu: 'દીવાબત્તી વેરો' },
    SANITATION_TAX: { en: 'Sanitation tax', gu: 'સફાઈ વેરો' },
    LICENCE_FEE: { en: 'Licence fee', gu: 'પરવાના ફી' },
    RENT: { en: 'Rent', gu: 'ભાડું' },
    MARKET_FEE: { en: 'Market fee', gu: 'બજાર ફી' },
    INTEREST: { en: 'Interest', gu: 'વ્યાજ' },
    OTHER: { en: 'Other', gu: 'અન્ય' },
  },
};

/** Localised label of an enum value; unknown values are shown as their code. */
export function enumLabel(
  group: keyof typeof ENUM_LABELS,
  value: unknown,
  lang: LanguageCode,
): string | null {
  if (typeof value !== 'string') return null;
  return ENUM_LABELS[group][value]?.[lang] ?? value;
}

export function both(text: Bilingual): string {
  return `${text.en} / ${text.gu}`;
}
