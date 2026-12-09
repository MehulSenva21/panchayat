/**
 * Indian financial-year helpers (April–March, "2026-27"). The database has the same functions (indian_fy,
 * indian_fy_start) and its CHECK constraints are the final guard; these are used to fill the column before insert and
 * to resolve query periods.
 */
export const FY_PATTERN = /^(\d{4})-(\d{2})$/;
export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isValidFinancialYear(fy: string): boolean {
  const m = FY_PATTERN.exec(fy);
  return m !== null && (Number(m[1]) + 1) % 100 === Number(m[2]);
}

/** "2026-06-02" -> "2026-27" */
export function indianFinancialYear(date: string): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export function fyStart(fy: string): string {
  return `${fy.slice(0, 4)}-04-01`;
}

export function fyEnd(fy: string): string {
  return `${Number(fy.slice(0, 4)) + 1}-03-31`;
}

export function previousFinancialYear(fy: string): string {
  const start = Number(fy.slice(0, 4)) - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export function nextFinancialYear(fy: string): string {
  const start = Number(fy.slice(0, 4)) + 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** Today's date in India (the platform's accounting calendar), "YYYY-MM-DD". */
export function todayInIndia(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export function monthEnd(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Every date from..to inclusive. */
export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Every month (YYYY-MM) touching from..to. */
export function monthRange(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.slice(0, 7).split('-').map(Number);
  const last = to.slice(0, 7);
  for (;;) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    out.push(key);
    if (key >= last) break;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

/** Every financial year touching from..to. */
export function financialYearRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let fy = indianFinancialYear(from); fy <= indianFinancialYear(to); fy = nextFinancialYear(fy))
    out.push(fy);
  return out;
}

/** A Date from Prisma (@db.Date, UTC midnight) as "YYYY-MM-DD". */
export function isoDate(value: Date | null | undefined): string | null {
  return value ? value.toISOString().slice(0, 10) : null;
}

export function toDbDate(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`);
}
