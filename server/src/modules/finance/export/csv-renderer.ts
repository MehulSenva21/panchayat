import { csvValue } from './format';
import { both, type ReportDocument, TOTAL } from './report-model';

/**
 * CSV for Excel: UTF-8 with a byte-order mark (so Excel reads Gujarati correctly), CRLF line ends, RFC 4180
 * quoting. Layout: title, report details, then each section (title, bilingual header row, rows, totals row),
 * then notes. Amounts are always plain decimals ("12500.00", approved 2026-12-07) so spreadsheet sums work; the
 * currency is stated in the column headers (₹) and in the report details, never inside an amount cell.
 */
export const UTF8_BOM = '\uFEFF';

/** Text that a spreadsheet would run as a formula is prefixed with an apostrophe (CSV injection). */
function guard(text: string): string {
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

export function csvField(text: string): string {
  return /[",\r\n]/.test(text) || /^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function renderCsv(doc: ReportDocument): Buffer {
  const lines: string[] = [];
  const row = (cells: string[]) => lines.push(cells.map(csvField).join(','));

  row([both(doc.title)]);
  for (const item of doc.info) row([both(item.label), guard(item.value)]);
  for (const section of doc.sections) {
    lines.push('');
    row([both(section.title)]);
    row(section.columns.map((c) => both(c.header)));
    for (const r of section.rows) {
      row(
        section.columns.map((c) => {
          const text = csvValue(r[c.key], c.kind);
          return c.kind === 'text' ? guard(text) : text;
        }),
      );
    }
    if (section.totals) {
      row(
        section.columns.map((c) => {
          const v = section.totals![c.key];
          if (v === TOTAL[doc.lang]) return both(TOTAL);
          return csvValue(v, c.kind);
        }),
      );
    }
  }
  if (doc.notes.length > 0) {
    lines.push('');
    row([both({ en: 'Notes', gu: 'નોંધ' })]);
    for (const n of doc.notes) row([n.en, n.gu]);
  }
  return Buffer.from(UTF8_BOM + lines.join('\r\n') + '\r\n', 'utf8');
}
