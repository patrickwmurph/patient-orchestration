/**
 * Reporting-period selection and trend bucketing for the Operational Performance Dashboard (D23).
 * Pure. Periods are interpreted against the operational simulation date, never the real date.
 */
import { calendarDaysBetween, customPeriod, isIsoDate, monthPeriod, type ReportingPeriod } from './calendar';

export type PeriodKind = 'current_month' | 'previous_month' | 'current_quarter' | 'custom';
export const PERIOD_LABEL: Record<PeriodKind, string> = { current_month: 'Current month', previous_month: 'Previous month', current_quarter: 'Current quarter', custom: 'Custom date range' };

const MAX_DAYS = 1100;
const shiftDate = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
const minDate = (a: string, b: string) => (a < b ? a : b);

export interface PeriodSelection { kind: PeriodKind; period: ReportingPeriod; error: string | null }

export function resolvePeriod(input: { kind?: string; start?: string; end?: string }, today: string): PeriodSelection {
  const kind = (Object.keys(PERIOD_LABEL) as PeriodKind[]).find((k) => k === input.kind) ?? 'current_month';
  const current = monthPeriod(today.slice(0, 7));
  const fallback = (error: string): PeriodSelection => ({ kind: 'current_month', period: current, error: `${error} Showing the current month.` });
  if (kind === 'previous_month') return { kind, period: monthPeriod(shiftDate(current.start, -1).slice(0, 7)), error: null };
  if (kind === 'current_quarter') {
    const year = Number(today.slice(0, 4));
    const first = Math.floor((Number(today.slice(5, 7)) - 1) / 3) * 3 + 1;
    const month = (m: number) => monthPeriod(`${year}-${String(m).padStart(2, '0')}`);
    return { kind, period: { start: month(first).start, end: month(first + 2).end, label: `${year}-Q${(first + 2) / 3}` }, error: null };
  }
  if (kind === 'custom') {
    const { start = '', end = '' } = input;
    if (!isIsoDate(start) || !isIsoDate(end)) return fallback('Enter both a start and an end date.');
    if (end < start) return fallback('The end date is before the start date.');
    if (start > today) return fallback('The period starts after the operational date, so nothing can be measured yet.');
    if (calendarDaysBetween(start, end) > MAX_DAYS) return fallback('Choose a range of three years or less.');
    return { kind, period: customPeriod(start, end), error: null };
  }
  return { kind: 'current_month', period: current, error: null };
}

export type Granularity = 'daily' | 'weekly' | 'monthly';
export interface TrendBucket extends ReportingPeriod {
  /** The bucket has not ended at the operational date. */
  incomplete: boolean;
}

/** Daily up to 14 days, weekly (Monday start) up to 92, otherwise monthly. Future buckets are omitted. */
export function trendBuckets(period: ReportingPeriod, today: string): { granularity: Granularity; buckets: TrendBucket[] } {
  const days = calendarDaysBetween(period.start, period.end) + 1;
  const granularity: Granularity = days <= 14 ? 'daily' : days <= 92 ? 'weekly' : 'monthly';
  const buckets: TrendBucket[] = [];
  let start = period.start;
  while (start <= period.end && start <= today) {
    const next =
      granularity === 'daily' ? shiftDate(start, 1)
      : granularity === 'weekly' ? shiftDate(start, 7 - ((weekday(start) + 6) % 7))
      : shiftDate(monthPeriod(start.slice(0, 7)).end, 1);
    const end = minDate(shiftDate(next, -1), period.end);
    // A weekend day with no business activity would only add an empty point to a daily series.
    if (granularity !== 'daily' || (weekday(start) !== 0 && weekday(start) !== 6)) buckets.push({ start, end, label: granularity === 'monthly' ? start.slice(0, 7) : start, incomplete: end >= today });
    start = next;
  }
  return { granularity, buckets };
}
