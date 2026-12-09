import { type LanguageCode } from '../../../common/i18n/localized-text';
import { formatInr } from '../money';
import { type Cell, type CellKind } from './report-model';

/** Display formatting for exports. Values arrive as the API returns them; formatting never changes a figure. */

const MONTHS: Record<LanguageCode, string[]> = {
  en: [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ],
  gu: [
    'જાન્યુઆરી',
    'ફેબ્રુઆરી',
    'માર્ચ',
    'એપ્રિલ',
    'મે',
    'જૂન',
    'જુલાઈ',
    'ઑગસ્ટ',
    'સપ્ટેમ્બર',
    'ઑક્ટોબર',
    'નવેમ્બર',
    'ડિસેમ્બર',
  ],
};

/** "1528550.00" -> "15,28,550.00" (Indian grouping, no symbol: the column header carries ₹). */
export function groupInr(value: string): string {
  return formatInr(value).replace('₹', '');
}

/** "2026-05-31" -> "31-05-2026". */
export function dmy(date: string): string {
  const [y, m, d] = date.slice(0, 10).split('-');
  return `${d}-${m}-${y}`;
}

/** "2026-05" -> "May 2026" / "મે 2026". */
export function monthName(month: string, lang: LanguageCode): string {
  const [y, m] = month.split('-');
  return `${MONTHS[lang][Number(m) - 1]} ${y}`;
}

const IST = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Instant in India time: { date: "2026-12-07", time: "17:20" }. */
export function indiaTime(value: Date | string): { date: string; time: string } {
  const parts = Object.fromEntries(
    IST.formatToParts(typeof value === 'string' ? new Date(value) : value).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export function indiaDateTime(value: Date | string, style: 'iso' | 'dmy'): string {
  const { date, time } = indiaTime(value);
  return `${style === 'iso' ? date : dmy(date)} ${time} IST`;
}

export type AmountStyle = 'plain' | 'inr';

/** CSV cell text: machine-friendly by default (plain decimals, ISO dates). */
export function csvValue(value: Cell, kind: CellKind, amounts: AmountStyle): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  switch (kind) {
    case 'money':
      return amounts === 'inr' ? formatInr(text) : text;
    case 'datetime':
      return indiaDateTime(text, 'iso');
    default:
      return text;
  }
}

/** PDF cell text: Indian grouping, DD-MM-YYYY, month names, "—" for not applicable. */
export function pdfValue(value: Cell, kind: CellKind, lang: LanguageCode): string {
  if (value === null || value === undefined || value === '') return '—';
  const text = String(value);
  switch (kind) {
    case 'money':
      return groupInr(text);
    case 'percent':
      return `${text}%`;
    case 'date':
      return dmy(text);
    case 'month':
      return monthName(text, lang);
    case 'datetime':
      return indiaDateTime(text, 'dmy');
    default:
      return text;
  }
}
