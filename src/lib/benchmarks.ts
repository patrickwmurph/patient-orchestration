/**
 * KPI benchmark types and comparison arithmetic (D23). Pure; safe on client and server. No KPI is
 * calculated here: current values come from the D20 services. All three KPIs are lower-is-better.
 */
export const KPI_IDS = ['readiness_time', 'handling_time', 'disruption_rate'] as const;
export type KpiId = (typeof KPI_IDS)[number];

export const SCOPES = ['complete_handling', 'total_recorded', 'application_only'] as const;
export type HandlingScope = (typeof SCOPES)[number];
export const SCOPE_LABEL: Record<HandlingScope, string> = {
  complete_handling: 'Complete handling (staff estimate or time study)',
  total_recorded: 'Total recorded (application + manually entered external work)',
  application_only: 'Measured application activity only',
};

export type BaselineMethod = 'manual' | 'historical' | 'illustrative_profile';
export const METHOD_LABEL: Record<BaselineMethod, string> = {
  manual: 'Manual reference value',
  historical: 'Calculated from a historical period',
  illustrative_profile: 'Illustrative Prospect Profile assumption (not measured)',
};

export const KPI_META: Record<KpiId, { title: string; unit: 'business days' | 'minutes' | 'rate' }> = {
  readiness_time: { title: 'Administrative readiness time', unit: 'business days' },
  handling_time: { title: 'Active administrative handling time', unit: 'minutes' },
  disruption_rate: { title: 'Late readiness-related disruption rate', unit: 'rate' },
};

/** One saved benchmark version. Rates are stored as proportions (0.1 = 10%). */
export interface Benchmark {
  id: string; kpi: KpiId; version: number;
  baselineValue: number | null; targetValue: number | null; method: BaselineMethod | null; scope: HandlingScope | null;
  source: string | null; periodStart: string | null; periodEnd: string | null; sampleSize: number | null;
  calculation: Record<string, unknown> | null; effectiveDate: string; notes: string | null;
  actor: string; actorRole: string; simAt: string; createdAt: string;
}

/**
 * The Northpoint Prospect Profile figures (sources/03). Interview exercise assumptions, never
 * measurements. Only written to settings by the explicitly labeled "populate" action.
 */
export const PROFILE_SOURCE = 'Northpoint Prospect Profile (sources/03): interview exercise assumption, not measured by this application';
export const PROFILE_ASSUMPTIONS = {
  period: { start: '2026-07-01', end: '2026-09-30' },
  monthlyOrders: 600,
  monthlyBookings: 480,
  kpis: {
    readiness_time: { baseline: 5, target: 3, scope: null },
    handling_time: { baseline: 18, target: 12, scope: 'complete_handling' as HandlingScope },
    disruption_rate: { baseline: 0.1, target: 0.05, scope: null },
  },
} as const;

/** Below this many records a value is labeled a small sample (a display convention, not a statistic). */
export const SMALL_SAMPLE = 30;

const round = (n: number, places = 4) => Math.round(n * 10 ** places) / 10 ** places;

export const formatValue = (kpi: KpiId, v: number | null): string => {
  if (v === null) return '—';
  if (kpi === 'disruption_rate') return `${round(v * 100, 1)}%`;
  const n = round(v, kpi === 'handling_time' ? 1 : 2);
  if (kpi === 'handling_time') return `${n} min`;
  return `${n} business day${n === 1 ? '' : 's'}`;
};

export interface Comparison {
  /** Why there is no baseline comparison, or null when one is shown. */
  baselineNote: string | null;
  /** current − baseline in KPI units (proportion for rates). Negative = improvement. */
  absolute: number | null;
  /** (current − baseline) ÷ baseline; null for a zero baseline. */
  relative: number | null;
  direction: 'improved' | 'deteriorated' | 'unchanged' | null;
  target: 'achieved' | 'not_achieved' | 'not_configured' | 'not_assessable';
  targetNote: string | null;
  /** Share of the baseline→target distance covered. Negative = moved away; above 1 = past the target. */
  progress: number | null;
  progressNote: string | null;
}

export function compare(input: { current: number | null; baseline: number | null; target: number | null; notComparable?: string | null }): Comparison {
  const { current, baseline, target } = input;
  const blocked = current === null ? 'Insufficient measurement data' : input.notComparable ?? null;
  const out: Comparison = { baselineNote: null, absolute: null, relative: null, direction: null, target: target === null ? 'not_configured' : 'not_assessable', targetNote: null, progress: null, progressNote: null };
  if (baseline === null) out.baselineNote = 'Baseline not configured';
  else if (blocked) out.baselineNote = blocked;
  else {
    const abs = round(current! - baseline);
    out.absolute = abs;
    out.relative = baseline === 0 ? null : round(abs / baseline);
    out.direction = abs < 0 ? 'improved' : abs > 0 ? 'deteriorated' : 'unchanged';
  }
  if (target === null) out.targetNote = 'Target not configured';
  else if (blocked) out.targetNote = blocked;
  else out.target = current! <= target ? 'achieved' : 'not_achieved';
  if (target !== null && baseline !== null && !blocked) {
    if (baseline > target) out.progress = round((baseline - current!) / (baseline - target));
    else out.progressNote = 'Progress not shown: the target is not below the baseline';
  }
  return out;
}

/** Signed change in plain words. Rates give percentage points and, separately, the relative change. */
export function changeText(kpi: KpiId, c: Comparison): string | null {
  if (c.absolute === null) return null;
  if (c.absolute === 0) return 'No change from baseline';
  const down = c.absolute < 0;
  const abs = Math.abs(c.absolute);
  const amount = kpi === 'disruption_rate' ? `${round(abs * 100, 1)} percentage point${round(abs * 100, 1) === 1 ? '' : 's'}` : formatValue(kpi, abs);
  const rel = c.relative === null ? 'relative change unavailable (zero baseline)' : `${round(Math.abs(c.relative) * 100, 1)}% relative`;
  return `${amount} ${down ? 'lower' : 'higher'} than baseline (${rel})`;
}
