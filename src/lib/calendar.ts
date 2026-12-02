/**
 * Operational business-day calendar and Northpoint local wall-clock helpers (D20). Pure; safe on
 * client and server. Single source for every business-day calculation (aging, readiness time,
 * appointment proximity, the two-business-day disruption window).
 *
 * Conventions (docs/07 D20-B):
 * - Business days are Monday–Friday. Holidays: a configurable list (empty by default).
 * - Operational times are Northpoint local wall-clock (America/Detroit), written
 *   `YYYY-MM-DDTHH:MM` (clock, appointments) or `YYYY-MM-DDTHH:MM:SS.mmm` (source event times).
 *   They carry no offset and are never mixed with real (UTC) execution timestamps. Arithmetic on
 *   them ignores DST shifts (wall-clock arithmetic).
 * - Elapsed business days from date A to date B count the business days in [A, B): the start
 *   date counts if it is a business day, the end date does not. Same-day = 0. A weekend start
 *   effectively begins on the next business day (Sat → Mon = 0, Fri → Mon = 1).
 */
export const NORTHPOINT_TIMEZONE = 'America/Detroit';

export interface BusinessCalendar {
  /** ISO dates (YYYY-MM-DD) that are not business days in addition to weekends. */
  holidays: readonly string[];
}
export const DEFAULT_CALENDAR: BusinessCalendar = { holidays: [] };

const DAY_MS = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const utcDay = (isoDate: string) => Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`);
const fmtDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function isIsoDate(v: string): boolean {
  return ISO_DATE.test(v) && fmtDate(utcDay(v)) === v;
}

export function isBusinessDay(isoDate: string, cal: BusinessCalendar = DEFAULT_CALENDAR): boolean {
  const wd = new Date(utcDay(isoDate)).getUTCDay();
  return wd !== 0 && wd !== 6 && !cal.holidays.includes(isoDate.slice(0, 10));
}

/** Business days in [from, to). Negative when `to` is earlier than `from`. Accepts dates or date-times (date part used). */
export function businessDaysBetween(from: string, to: string, cal: BusinessCalendar = DEFAULT_CALENDAR): number {
  const a = utcDay(from);
  const b = utcDay(to);
  const [lo, hi, sign] = b >= a ? [a, b, 1] : [b, a, -1];
  let n = 0;
  for (let d = lo; d < hi; d += DAY_MS) if (isBusinessDay(fmtDate(d), cal)) n++;
  return n * sign;
}

export const calendarDaysBetween = (from: string, to: string) => Math.round((utcDay(to) - utcDay(from)) / DAY_MS);

/** The n-th business day after `isoDate` (n ≥ 1). */
export function addBusinessDays(isoDate: string, n: number, cal: BusinessCalendar = DEFAULT_CALENDAR): string {
  let d = utcDay(isoDate);
  let left = n;
  while (left > 0) {
    d += DAY_MS;
    if (isBusinessDay(fmtDate(d), cal)) left--;
  }
  return fmtDate(d);
}

// ---- Local wall-clock times ------------------------------------------------------------------

const LOCAL_MIN = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;
const LOCAL_FULL = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,3}))?)?$/;

/** Valid local wall-clock minute `YYYY-MM-DDTHH:MM`. */
export function isLocalMinute(v: string): boolean {
  const m = LOCAL_MIN.exec(v);
  return !!m && isIsoDate(m[1]);
}

/** Normalize a local wall-clock time to `YYYY-MM-DDTHH:MM:SS.mmm`, or null if invalid. */
export function normalizeLocal(v: string): string | null {
  const m = LOCAL_FULL.exec(v);
  if (!m || !isIsoDate(m[1])) return null;
  return `${m[1]}T${m[2]}:${m[3]}:${m[4] ?? '00'}.${(m[5] ?? '0').padEnd(3, '0')}`;
}

/** Wall-clock arithmetic (no DST): add milliseconds to a local time, returning `YYYY-MM-DDTHH:MM:SS.mmm`. */
export function addLocalMs(local: string, ms: number): string {
  const n = normalizeLocal(local);
  if (!n) throw new Error(`Invalid local time ${local}`);
  return new Date(Date.parse(`${n}Z`) + ms).toISOString().slice(0, 23);
}
export const addLocalMinutes = (local: string, minutes: number) => addLocalMs(local, minutes * 60_000).slice(0, 16);

/** Local wall-clock ordering value (ms on a wall-clock axis). */
export const localMs = (local: string) => Date.parse(`${normalizeLocal(local) ?? local}Z`);

/** Convert an absolute instant (ISO with Z or offset) to Northpoint local wall-clock `YYYY-MM-DDTHH:MM:SS.mmm`. */
export function instantToLocal(iso: string, timeZone: string = NORTHPOINT_TIMEZONE): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid instant ${iso}`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.${String(d.getUTCMilliseconds()).padStart(3, '0')}`;
}

/** Accept a local wall-clock time or an absolute instant (Z/offset) and return local `YYYY-MM-DDTHH:MM:SS.mmm`. */
export function toLocal(v: string): string | null {
  const local = normalizeLocal(v);
  if (local) return local;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))) return instantToLocal(v);
  return null;
}

// ---- Reporting periods -----------------------------------------------------------------------

export interface ReportingPeriod {
  /** Inclusive first operational date. */
  start: string;
  /** Inclusive last operational date. */
  end: string;
  label: string;
}

/** Calendar month `YYYY-MM` in Northpoint local time (default reporting period). */
export function monthPeriod(month: string): ReportingPeriod {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`Reporting month must be YYYY-MM (got "${month}")`);
  const [y, m] = month.split('-').map(Number);
  const end = fmtDate(Date.UTC(y, m, 0));
  return { start: `${month}-01`, end, label: month };
}

export function customPeriod(start: string, end: string): ReportingPeriod {
  if (!isIsoDate(start) || !isIsoDate(end)) throw new Error('Reporting period dates must be YYYY-MM-DD');
  if (end < start) throw new Error('Reporting period end is before its start');
  return { start, end, label: `${start}..${end}` };
}

export const inPeriod = (isoDateOrLocal: string, p: ReportingPeriod) => {
  const d = isoDateOrLocal.slice(0, 10);
  return d >= p.start && d <= p.end;
};

/** Median of numbers (mean of the two middle values for an even count); null for an empty list. */
export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
