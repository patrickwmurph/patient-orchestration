/**
 * Projected operational impact (D23): scenario arithmetic on user-supplied assumptions. Pure.
 * Nothing here is measured, saved or fed back into KPI settings. Orders and bookings are different
 * populations and are never combined or converted into one another.
 */
export const IMPACT_FIELDS = {
  monthlyOrders: { label: 'Monthly stress-echo orders', max: 1_000_000, integer: true },
  monthlyBookings: { label: 'Monthly booked stress-echo appointments', max: 1_000_000, integer: true },
  baselineMinutes: { label: 'Baseline active handling time (minutes per order)', max: 1440, integer: false },
  projectedMinutes: { label: 'Projected active handling time (minutes per order)', max: 1440, integer: false },
  baselineRatePct: { label: 'Baseline late disruption rate (%)', max: 100, integer: false },
  projectedRatePct: { label: 'Projected late disruption rate (%)', max: 100, integer: false },
} as const;
export type ImpactField = keyof typeof IMPACT_FIELDS;
export type ImpactInputs = Record<ImpactField, string>;

export function parseImpact(inputs: ImpactInputs) {
  const values = {} as Record<ImpactField, number | null>;
  const errors: Partial<Record<ImpactField, string>> = {};
  for (const key of Object.keys(IMPACT_FIELDS) as ImpactField[]) {
    const f = IMPACT_FIELDS[key];
    const raw = inputs[key].trim();
    values[key] = null;
    if (!raw) continue; // blank = unavailable, never zero
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > f.max) errors[key] = `Enter a number from 0 to ${f.max.toLocaleString('en-US')}`;
    else if (f.integer && !Number.isInteger(n)) errors[key] = 'Enter a whole number';
    else values[key] = n;
  }
  return { values, errors };
}

const round = (n: number) => Math.round(n * 100) / 100;

export function projectImpact(v: Record<ImpactField, number | null>) {
  const { monthlyOrders: orders, monthlyBookings: bookings, baselineMinutes: bm, projectedMinutes: pm, baselineRatePct: br, projectedRatePct: pr } = v;
  const hours = orders !== null && bm !== null && pm !== null ? round((orders * (bm - pm)) / 60) : null;
  const avoided = bookings !== null && br !== null && pr !== null ? round((bookings * (br - pr)) / 100) : null;
  return {
    /** Positive = gross time released; negative = additional time required. */
    monthlyHours: hours,
    annualHours: hours === null ? null : round(hours * 12),
    /** Positive = fewer disrupted appointments; negative = more. */
    monthlyAvoided: avoided,
    annualAvoided: avoided === null ? null : round(avoided * 12),
    /** Orders that fit in the baseline gross time budget at the projected handling time. */
    capacityOrders: orders !== null && bm !== null && pm !== null && pm > 0 ? Math.floor((orders * bm) / pm) : null,
  };
}
