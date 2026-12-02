/**
 * KPI baseline and target settings (D23). Append-only: every save is a new immutable version with
 * an audit event. Historical baselines are always calculated here with the D20 KPI services (a
 * client-supplied value is never trusted) and are refused when the result is unavailable or the
 * period is not complete, so a missing measurement can never become a zero baseline. Settings
 * never change operational measurements.
 */
import { z } from 'zod';
import { type DB, nowIso, uuid, ValidationError } from '../db';
import { audit, requireCapability, type Actor } from './audit';
import { simNow, simToday } from './sim-clock';
import { disruptionKpi, handlingKpi, kpiContext, readinessTimeKpi } from '../kpi';
import { customPeriod, isIsoDate } from '../../lib/calendar';
import { KPI_IDS, PROFILE_ASSUMPTIONS, PROFILE_SOURCE, SCOPES, type Benchmark, type HandlingScope, type KpiId } from '../../lib/benchmarks';

interface Row {
  id: string; kpi: KpiId; version: number; baseline_value: number | null; target_value: number | null; baseline_method: Benchmark['method'];
  measurement_scope: HandlingScope | null; baseline_source: string | null; period_start: string | null; period_end: string | null;
  sample_size: number | null; calculation_json: string | null; effective_date: string; notes: string | null; actor: string; actor_role: string; sim_at: string; created_at: string;
}
const view = (r: Row): Benchmark => ({
  id: r.id, kpi: r.kpi, version: r.version, baselineValue: r.baseline_value, targetValue: r.target_value, method: r.baseline_method, scope: r.measurement_scope,
  source: r.baseline_source, periodStart: r.period_start, periodEnd: r.period_end, sampleSize: r.sample_size,
  calculation: r.calculation_json ? (JSON.parse(r.calculation_json) as Record<string, unknown>) : null,
  effectiveDate: r.effective_date, notes: r.notes, actor: r.actor, actorRole: r.actor_role, simAt: r.sim_at, createdAt: r.created_at,
});

export function benchmarkHistory(db: DB): Benchmark[] {
  return (db.prepare('SELECT * FROM kpi_benchmarks ORDER BY kpi, version DESC').all() as Row[]).map(view);
}

/** The version in use: latest effective date not after the operational date, then latest saved. */
export function currentBenchmarks(db: DB): Record<KpiId, Benchmark | null> {
  const q = db.prepare('SELECT * FROM kpi_benchmarks WHERE kpi=? AND effective_date<=? ORDER BY effective_date DESC, version DESC LIMIT 1');
  const today = simToday(db);
  return Object.fromEntries(KPI_IDS.map((k) => {
    const r = q.get(k, today) as Row | undefined;
    return [k, r ? view(r) : null];
  })) as Record<KpiId, Benchmark | null>;
}

export interface HistoricalMeasurement {
  value: number; sampleSize: number; periodStart: string; periodEnd: string; scope: HandlingScope | null; calculation: Record<string, unknown>;
}

const date = z.string().refine(isIsoDate, 'Dates must be YYYY-MM-DD');
const historicalSchema = z.object({ kpi: z.enum(KPI_IDS), periodStart: date, periodEnd: date, scope: z.enum(SCOPES).nullish() });
export type HistoricalInput = z.input<typeof historicalSchema>;

const parse = <T extends z.ZodType>(schema: T, input: unknown): z.output<T> => {
  const r = schema.safeParse(input);
  if (!r.success) throw new ValidationError(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
};

/** Calculate a baseline from a completed period with the validated KPI services. Read-only. */
export function historicalMeasurement(db: DB, input: HistoricalInput, actor: Actor): HistoricalMeasurement {
  requireCapability(actor, 'configure.performance', 'Calculating a historical baseline');
  const v = parse(historicalSchema, input);
  if (v.periodEnd < v.periodStart) throw new ValidationError('The baseline period ends before it starts');
  if (v.periodEnd >= simToday(db)) throw new ValidationError(`A historical baseline needs a completed period (ending before the operational date ${simToday(db)})`);
  const ctx = kpiContext(db, { period: customPeriod(v.periodStart, v.periodEnd) });
  const done = (value: number, sampleSize: number, scope: HandlingScope | null, definition: string, extra: Record<string, unknown>): HistoricalMeasurement => ({
    value, sampleSize, scope, periodStart: v.periodStart, periodEnd: v.periodEnd, calculation: { definition, asOf: ctx.asOf, ...extra },
  });
  const unavailable = (reason: string) => new ValidationError(`No baseline can be calculated for that period: ${reason}`);

  if (v.kpi === 'readiness_time') {
    const k = readinessTimeKpi(db, ctx);
    if (!k.medianBusinessDays.available) throw unavailable(k.medianBusinessDays.reason);
    return done(k.medianBusinessDays.value, k.ordersIncluded, null, k.definition, { ordersIncluded: k.ordersIncluded, ordersExcluded: k.ordersExcluded });
  }
  if (v.kpi === 'handling_time') {
    if (v.scope !== 'total_recorded' && v.scope !== 'application_only') throw new ValidationError('Choose which recorded handling measure to use (total recorded, or application only)');
    const k = handlingKpi(db, ctx);
    const m = v.scope === 'total_recorded' ? k.totalRecorded : k.measuredApplication;
    if (!m.averageMinutesPerMeasuredOrder.available) throw unavailable(m.averageMinutesPerMeasuredOrder.reason);
    return done(m.averageMinutesPerMeasuredOrder.value, m.measuredOrders, v.scope, k.definition, { measure: m.label, measuredOrders: m.measuredOrders, eligibleOrders: k.eligibleOrders });
  }
  const k = disruptionKpi(db, ctx);
  if (!k.rate.available) throw unavailable(k.rate.reason);
  if (k.provisional) throw unavailable('the booking cohort is still provisional (some bookings have not reached their scheduled time)');
  return done(k.rate.value, k.bookings, null, k.definition, { bookings: k.bookings, qualifyingDisruptions: k.qualifyingDisruptions });
}

const value = z.number({ message: 'Enter a number' }).finite().min(0, 'Values cannot be negative');
const optionalDate = date.nullish();
const saveSchema = z.object({
  kpi: z.enum(KPI_IDS),
  baseline: z
    .discriminatedUnion('method', [
      z.object({ method: z.literal('manual'), value, source: z.string().trim().min(3, 'Describe the baseline source').max(500), periodStart: optionalDate, periodEnd: optionalDate }),
      z.object({ method: z.literal('historical'), periodStart: date, periodEnd: date }),
      /** Carry the baseline of the version in use forward unchanged. */
      z.object({ method: z.literal('keep') }),
    ])
    .nullable(),
  target: value.nullable(),
  /** Handling time only: what the baseline and target measure. */
  scope: z.enum(SCOPES).nullish(),
  effectiveDate: date,
  notes: z.string().trim().max(1000).nullish(),
});
export type SaveInput = z.input<typeof saveSchema>;

const LIMIT: Record<KpiId, [number, string]> = {
  readiness_time: [1000, 'Business days must be 1000 or less'],
  handling_time: [10_000, 'Minutes must be 10,000 or less'],
  disruption_rate: [1, 'A rate must be between 0% and 100%'],
};

type NewRow = Omit<Row, 'id' | 'version' | 'actor' | 'actor_role' | 'sim_at' | 'created_at'>;

function insert(db: DB, row: NewRow, actor: Actor): Benchmark {
  const previous = db.prepare('SELECT * FROM kpi_benchmarks WHERE kpi=? ORDER BY version DESC LIMIT 1').get(row.kpi) as Row | undefined;
  const full: Row = { ...row, id: uuid(), version: (previous?.version ?? 0) + 1, actor: actor.name, actor_role: actor.role, sim_at: simNow(db), created_at: nowIso() };
  db.prepare(
    `INSERT INTO kpi_benchmarks(id,kpi,version,baseline_value,target_value,baseline_method,measurement_scope,baseline_source,period_start,period_end,sample_size,calculation_json,effective_date,notes,actor,actor_role,sim_at,created_at)
     VALUES (@id,@kpi,@version,@baseline_value,@target_value,@baseline_method,@measurement_scope,@baseline_source,@period_start,@period_end,@sample_size,@calculation_json,@effective_date,@notes,@actor,@actor_role,@sim_at,@created_at)`,
  ).run(full);
  audit(db, { referralId: null, actor: actor.name, entityType: 'kpi_benchmark', entityId: full.id, action: 'kpi_benchmark.saved', before: previous ? view(previous) : undefined, after: view(full), reason: full.notes });
  return view(full);
}

export function saveBenchmark(db: DB, input: SaveInput, actor: Actor): Benchmark {
  requireCapability(actor, 'configure.performance', 'Changing KPI baselines and targets');
  const v = parse(saveSchema, input);
  const [max, message] = LIMIT[v.kpi];
  if ((v.target ?? 0) > max || (v.baseline?.method === 'manual' && v.baseline.value > max)) throw new ValidationError(message);

  return db.transaction(() => {
    const inUse = currentBenchmarks(db)[v.kpi];
    let scope: HandlingScope | null = v.kpi === 'handling_time' ? v.scope ?? null : null;
    const none = { baseline_value: null, baseline_method: null, baseline_source: null, period_start: null, period_end: null, sample_size: null, calculation_json: null };
    let base: Pick<Row, keyof typeof none> = none;
    const b = v.baseline;
    if (b?.method === 'manual') {
      if (!b.periodStart !== !b.periodEnd) throw new ValidationError('Give both ends of the baseline measurement period, or neither');
      if (b.periodStart && b.periodEnd! < b.periodStart) throw new ValidationError('The baseline period ends before it starts');
      base = { ...none, baseline_value: b.value, baseline_method: 'manual', baseline_source: b.source, period_start: b.periodStart ?? null, period_end: b.periodEnd ?? null };
    } else if (b?.method === 'historical') {
      const m = historicalMeasurement(db, { kpi: v.kpi, periodStart: b.periodStart, periodEnd: b.periodEnd, scope }, actor);
      scope = m.scope;
      base = {
        baseline_value: m.value, baseline_method: 'historical', baseline_source: `Calculated by the application KPI service for ${m.periodStart} to ${m.periodEnd}`,
        period_start: m.periodStart, period_end: m.periodEnd, sample_size: m.sampleSize, calculation_json: JSON.stringify(m.calculation),
      };
    } else if (b?.method === 'keep') {
      if (!inUse || inUse.baselineValue === null) throw new ValidationError('There is no baseline in use to keep');
      if (v.kpi === 'handling_time' && scope !== inUse.scope) throw new ValidationError('The measurement scope of a kept baseline cannot change; enter a new baseline');
      base = {
        baseline_value: inUse.baselineValue, baseline_method: inUse.method, baseline_source: inUse.source, period_start: inUse.periodStart, period_end: inUse.periodEnd,
        sample_size: inUse.sampleSize, calculation_json: inUse.calculation ? JSON.stringify(inUse.calculation) : null,
      };
    }
    if (v.kpi === 'handling_time' && !scope && (base.baseline_value !== null || v.target !== null)) throw new ValidationError('Choose what the handling-time baseline and target measure');
    return insert(db, { kpi: v.kpi, ...base, target_value: v.target, measurement_scope: scope, effective_date: v.effectiveDate, notes: v.notes || null }, actor);
  })();
}

/** Explicit action: write the Prospect Profile assumptions as new, clearly labeled versions. */
export function populateIllustrativeAssumptions(db: DB, actor: Actor): Benchmark[] {
  requireCapability(actor, 'configure.performance', 'Loading illustrative assumptions');
  return db.transaction(() =>
    KPI_IDS.map((kpi) => {
      const a = PROFILE_ASSUMPTIONS.kpis[kpi];
      return insert(db, {
        kpi, baseline_value: a.baseline, target_value: a.target, baseline_method: 'illustrative_profile', measurement_scope: a.scope, baseline_source: PROFILE_SOURCE,
        period_start: PROFILE_ASSUMPTIONS.period.start, period_end: PROFILE_ASSUMPTIONS.period.end, sample_size: null, calculation_json: null,
        effective_date: simToday(db), notes: 'Loaded with the "illustrative Prospect Profile assumptions" action',
      }, actor);
    }),
  )();
}
