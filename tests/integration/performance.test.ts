/**
 * D23 Operational Performance Dashboard: benchmark settings, comparisons, historical baselines,
 * reporting periods, read model and projected-impact arithmetic. Appointment messages and handling
 * entries created here are TEST FIXTURES and are never written to the demo database.
 */
import { describe, expect, it } from 'vitest';
import { benchmarkHistory, currentBenchmarks, historicalMeasurement, populateIllustrativeAssumptions, saveBenchmark, type SaveInput } from '../../src/server/services/benchmarks';
import { performanceDashboard } from '../../src/server/performance';
import { kpiReport } from '../../src/server/kpi';
import { advanceClock } from '../../src/server/services/sim-clock';
import { recordHeartbeat, recordManualHandling } from '../../src/server/services/handling';
import { simulateInboundAppointment } from '../../src/server/epic/inbound';
import { runWorker } from '../../src/server/epic/worker';
import { openDb, ForbiddenError, ValidationError, type DB } from '../../src/server/db';
import { changeText, compare, formatValue, KPI_IDS } from '../../src/lib/benchmarks';
import { resolvePeriod, trendBuckets } from '../../src/lib/performance-period';
import { monthPeriod } from '../../src/lib/calendar';
import { parseImpact, projectImpact, type ImpactInputs } from '../../src/lib/impact';
import { can } from '../../src/lib/permissions';
import type { Actor } from '../../src/server/services/audit';
import { AUTH, CLINICAL, INTAKE, IT, loadedDb, referralFor } from '../helpers/testdb';

const OPS: Actor = { name: 'ops.test', role: 'ops' };
const tick = (db: DB, to: string) => advanceClock(db, { to, reason: 'TEST FIXTURE: advance operational clock' }, IT);
const count = (db: DB, table: string) => (db.prepare(`SELECT COUNT(*) c FROM ${table}`).get() as { c: number }).c;
const manual = (over: Partial<SaveInput> = {}): SaveInput => ({
  kpi: 'readiness_time', baseline: { method: 'manual', value: 5, source: 'TEST external study' }, target: 3, effectiveDate: '2026-10-01', ...over,
});
const measurements = (db: DB) => {
  const r = kpiReport(db, { period: monthPeriod('2026-10') });
  return JSON.stringify({ ...r, time: { ...r.time, generatedAtReal: '' } });
};

describe('permissions', () => {
  it('only the Operations manager and IT may see or configure the performance dashboard', () => {
    for (const cap of ['view.performanceDashboard', 'configure.performance'] as const) {
      expect((['intake', 'clinical', 'auth', 'ops', 'it'] as const).filter((r) => can(r, cap))).toEqual(['ops', 'it']);
    }
    expect(can('ops', 'view.operations')).toBe(false);
    expect(can('ops', 'view.technical')).toBe(false);
    const db = loadedDb();
    for (const actor of [INTAKE, CLINICAL, AUTH]) {
      expect(() => saveBenchmark(db, manual(), actor)).toThrow(ForbiddenError);
      expect(() => populateIllustrativeAssumptions(db, actor)).toThrow(ForbiddenError);
      expect(() => historicalMeasurement(db, { kpi: 'readiness_time', periodStart: '2026-09-01', periodEnd: '2026-09-30' }, actor)).toThrow(ForbiddenError);
    }
    expect(count(db, 'kpi_benchmarks')).toBe(0);
    expect(saveBenchmark(db, manual(), IT).version).toBe(1);
  });
});

describe('benchmark persistence and audit', () => {
  it('starts unconfigured, persists across reopening, versions every change and is immutable', () => {
    const db = loadedDb();
    expect(Object.values(currentBenchmarks(db))).toEqual([null, null, null]);
    saveBenchmark(db, manual({ notes: 'first' }), OPS);
    saveBenchmark(db, manual({ baseline: { method: 'keep' }, target: 2, notes: 'tighter' }), OPS);
    const reopened = openDb(db.name); // a new process sees the same settings
    expect(currentBenchmarks(reopened).readiness_time).toMatchObject({ version: 2, baselineValue: 5, targetValue: 2, source: 'TEST external study', actor: 'ops.test', actorRole: 'ops', effectiveDate: '2026-10-01' });
    reopened.close();
    expect(benchmarkHistory(db).map((b) => [b.version, b.targetValue])).toEqual([[2, 2], [1, 3]]);
    const audits = db.prepare("SELECT actor, before_json, after_json FROM audit_events WHERE entity_type='kpi_benchmark' ORDER BY rowid").all() as { actor: string; before_json: string | null; after_json: string }[];
    expect(audits).toHaveLength(2);
    expect(JSON.parse(audits[1].before_json!).targetValue).toBe(3);
    expect(JSON.parse(audits[1].after_json).targetValue).toBe(2);
    expect(() => db.prepare('UPDATE kpi_benchmarks SET target_value=1').run()).toThrow(/immutable/);
    expect(() => db.prepare('DELETE FROM kpi_benchmarks').run()).toThrow(/immutable/);
  });

  it('a version effective in the future is not used until the operational date reaches it', () => {
    const db = loadedDb();
    saveBenchmark(db, manual(), OPS);
    saveBenchmark(db, manual({ target: 1, effectiveDate: '2026-11-01' }), OPS);
    expect(currentBenchmarks(db).readiness_time!.version).toBe(1);
    tick(db, '2026-11-02T08:00');
    expect(currentBenchmarks(db).readiness_time!.version).toBe(2);
  });

  it('keeps zero distinct from not configured and validates input', () => {
    const db = loadedDb();
    saveBenchmark(db, manual({ kpi: 'disruption_rate', baseline: { method: 'manual', value: 0, source: 'TEST zero' }, target: null }), OPS);
    expect(currentBenchmarks(db).disruption_rate).toMatchObject({ baselineValue: 0, targetValue: null });
    expect(() => saveBenchmark(db, manual({ kpi: 'disruption_rate', target: 5 }), OPS)).toThrow(ValidationError); // 500%
    expect(() => saveBenchmark(db, manual({ target: -1 }), OPS)).toThrow(ValidationError);
    expect(() => saveBenchmark(db, manual({ baseline: { method: 'manual', value: Number.NaN, source: 'x y z' } }), OPS)).toThrow(ValidationError);
    expect(() => saveBenchmark(db, manual({ baseline: { method: 'manual', value: 1, source: '' } }), OPS)).toThrow(/source/);
    expect(() => saveBenchmark(db, manual({ kpi: 'handling_time' }), OPS)).toThrow(/measure/);
    expect(() => saveBenchmark(db, manual({ baseline: { method: 'keep' } }), OPS)).toThrow(/no baseline/);
    expect(count(db, 'kpi_benchmarks')).toBe(1);
  });

  it('the illustrative assumptions are written only on request and are labeled as unmeasured', () => {
    const db = loadedDb();
    performanceDashboard(db);
    expect(count(db, 'kpi_benchmarks')).toBe(0);
    populateIllustrativeAssumptions(db, OPS);
    const b = currentBenchmarks(db);
    expect(KPI_IDS.map((k) => [b[k]!.baselineValue, b[k]!.targetValue, b[k]!.method])).toEqual([
      [5, 3, 'illustrative_profile'], [18, 12, 'illustrative_profile'], [0.1, 0.05, 'illustrative_profile'],
    ]);
    expect(b.handling_time!.scope).toBe('complete_handling');
    expect(b.readiness_time!.source).toMatch(/not measured/);
  });

  it('changing benchmarks never changes operational measurements', () => {
    const db = loadedDb();
    const before = measurements(db);
    populateIllustrativeAssumptions(db, OPS);
    saveBenchmark(db, manual({ target: 1 }), OPS);
    expect(measurements(db)).toBe(before);
  });
});

describe('historical baselines', () => {
  it('refuses unavailable and incomplete periods instead of storing zero', () => {
    const db = loadedDb();
    const sept = { periodStart: '2026-09-01', periodEnd: '2026-09-30' };
    for (const input of [{ kpi: 'readiness_time' as const }, { kpi: 'disruption_rate' as const }, { kpi: 'handling_time' as const, scope: 'total_recorded' as const }]) {
      expect(() => historicalMeasurement(db, { ...input, ...sept }, OPS)).toThrow(/No baseline can be calculated/);
    }
    expect(() => historicalMeasurement(db, { kpi: 'readiness_time', periodStart: '2026-10-01', periodEnd: '2026-10-31' }, OPS)).toThrow(/completed period/);
    expect(() => saveBenchmark(db, manual({ baseline: { method: 'historical', ...sept } }), OPS)).toThrow(ValidationError);
    expect(count(db, 'kpi_benchmarks')).toBe(0);
  });

  it('stores the value, period, scope and sample size calculated by the KPI services', () => {
    const db = loadedDb();
    const dalia = referralFor(db, 'packet-05').id;
    recordManualHandling(db, dalia, { minutes: 7, activity: 'telephone', note: 'TEST FIXTURE call' }, INTAKE);
    tick(db, '2026-11-02T08:00');
    const oct = { periodStart: '2026-10-01', periodEnd: '2026-10-31' };
    const readiness = saveBenchmark(db, manual({ baseline: { method: 'historical', ...oct }, effectiveDate: '2026-11-02' }), OPS);
    expect(readiness).toMatchObject({ baselineValue: 2, sampleSize: 1, method: 'historical', periodStart: '2026-10-01', periodEnd: '2026-10-31' });
    const handling = saveBenchmark(db, manual({ kpi: 'handling_time', scope: 'total_recorded', baseline: { method: 'historical', ...oct }, target: 5, effectiveDate: '2026-11-02' }), OPS);
    expect(handling).toMatchObject({ baselineValue: 7, sampleSize: 1, scope: 'total_recorded' });
    expect(handling.calculation).toMatchObject({ eligibleOrders: 1, measuredOrders: 1 });
    expect(() => historicalMeasurement(db, { kpi: 'handling_time', scope: 'complete_handling', ...oct }, OPS)).toThrow(/recorded handling measure/);
  });
});

describe('historical disruption baseline', () => {
  it('is refused while the cohort is provisional and calculated once it is final', () => {
    const db = loadedDb();
    runWorker(db);
    const ada = referralFor(db, 'packet-02').id;
    const event = (input: Record<string, unknown>) =>
      expect(simulateInboundAppointment(db, { referralId: ada, rationale: 'TEST FIXTURE', ...input } as never, IT).status).toBe('accepted');
    event({ eventType: 'scheduled', date: '2026-10-06', time: '10:30' });
    const input = { kpi: 'disruption_rate' as const, periodStart: '2026-10-01', periodEnd: '2026-10-31' };
    tick(db, '2026-11-02T08:00');
    const appointmentId = (db.prepare('SELECT id FROM appointments').get() as { id: string }).id;
    expect(historicalMeasurement(db, input, OPS)).toMatchObject({ value: 0, sampleSize: 1 }); // measured zero, not "unavailable"
    event({ eventType: 'rescheduled', appointmentId, date: '2026-11-09', time: '10:30', reasonCategory: 'patient_request', reasonText: 'TEST FIXTURE' });
    expect(() => historicalMeasurement(db, input, OPS)).toThrow(/provisional/);
    event({ eventType: 'cancelled', appointmentId, reasonCategory: 'patient_request', reasonText: 'TEST FIXTURE' });
    const saved = saveBenchmark(db, manual({ kpi: 'disruption_rate', baseline: { method: 'historical', periodStart: input.periodStart, periodEnd: input.periodEnd }, target: 0, effectiveDate: '2026-11-02' }), OPS);
    expect(saved).toMatchObject({ baselineValue: 0, sampleSize: 1 });
  });
});

describe('comparisons', () => {
  it('distinguishes percentage points from relative change for rates', () => {
    const c = compare({ current: 0.05, baseline: 0.1, target: 0.05 });
    expect(c).toMatchObject({ absolute: -0.05, relative: -0.5, direction: 'improved', target: 'achieved', progress: 1 });
    expect(changeText('disruption_rate', c)).toBe('5 percentage points lower than baseline (50% relative)');
  });

  it('shows deterioration, partial progress and unchanged values', () => {
    expect(compare({ current: 6, baseline: 5, target: 3 })).toMatchObject({ absolute: 1, relative: 0.2, direction: 'deteriorated', target: 'not_achieved', progress: -0.5 });
    expect(compare({ current: 4, baseline: 5, target: 3 })).toMatchObject({ direction: 'improved', target: 'not_achieved', progress: 0.5 });
    expect(compare({ current: 5, baseline: 5, target: null })).toMatchObject({ direction: 'unchanged', target: 'not_configured' });
  });

  it('handles zero baselines, missing data, missing settings and non-comparable scope', () => {
    const zero = compare({ current: 0.1, baseline: 0, target: 0 });
    expect(zero).toMatchObject({ absolute: 0.1, relative: null, direction: 'deteriorated', progress: null });
    expect(changeText('disruption_rate', zero)).toContain('zero baseline');
    expect(compare({ current: null, baseline: 5, target: 3 })).toMatchObject({ absolute: null, direction: null, target: 'not_assessable', baselineNote: 'Insufficient measurement data' });
    expect(compare({ current: 4, baseline: null, target: null })).toMatchObject({ baselineNote: 'Baseline not configured', target: 'not_configured' });
    expect(compare({ current: 4, baseline: 5, target: 3, notComparable: 'scope differs' })).toMatchObject({ absolute: null, progress: null, target: 'not_assessable', baselineNote: 'scope differs' });
    expect(formatValue('disruption_rate', null)).toBe('—');
    expect(formatValue('disruption_rate', 0)).toBe('0%');
  });
});

describe('reporting periods', () => {
  it('interprets periods against the operational date', () => {
    const today = '2026-11-17';
    expect(resolvePeriod({}, today).period).toMatchObject({ start: '2026-11-01', end: '2026-11-30' });
    expect(resolvePeriod({ kind: 'previous_month' }, today).period).toMatchObject({ start: '2026-10-01', end: '2026-10-31' });
    expect(resolvePeriod({ kind: 'previous_month' }, '2026-01-05').period).toMatchObject({ start: '2025-12-01', end: '2025-12-31' });
    expect(resolvePeriod({ kind: 'current_quarter' }, today).period).toEqual({ start: '2026-10-01', end: '2026-12-31', label: '2026-Q4' });
    expect(resolvePeriod({ kind: 'custom', start: '2026-10-05', end: '2026-10-09' }, today).period).toMatchObject({ start: '2026-10-05', end: '2026-10-09' });
    for (const bad of [{ start: '2026-10-09', end: '2026-10-05' }, { start: '', end: '' }, { start: '2027-01-01', end: '2027-02-01' }, { start: '2000-01-01', end: '2026-01-01' }]) {
      const r = resolvePeriod({ kind: 'custom', ...bad }, today);
      expect(r.error).toBeTruthy();
      expect(r.kind).toBe('current_month');
    }
  });

  it('chooses daily, weekly or monthly buckets and omits the future', () => {
    expect(trendBuckets({ start: '2026-10-01', end: '2026-10-07', label: 'x' }, '2026-11-17').buckets.map((b) => b.start)).toEqual(['2026-10-01', '2026-10-02', '2026-10-05', '2026-10-06', '2026-10-07']);
    const weekly = trendBuckets(monthPeriod('2026-11'), '2026-11-17');
    expect(weekly.granularity).toBe('weekly');
    expect(weekly.buckets.map((b) => [b.start, b.end, b.incomplete])).toEqual([['2026-11-01', '2026-11-01', false], ['2026-11-02', '2026-11-08', false], ['2026-11-09', '2026-11-15', false], ['2026-11-16', '2026-11-22', true]]);
    const monthly = trendBuckets({ start: '2026-07-01', end: '2026-12-31', label: 'x' }, '2026-11-17');
    expect(monthly.granularity).toBe('monthly');
    expect(monthly.buckets.map((b) => b.label)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
  });
});

describe('dashboard read model', () => {
  it('uses the KPI services, leaves unavailable values null and writes nothing', () => {
    const db = loadedDb();
    const tables = ['audit_events', 'evaluations', 'holds', 'tasks', 'epic_events', 'readiness_history', 'handling_segments', 'kpi_benchmarks'];
    const before = tables.map((t) => count(db, t));
    const m = performanceDashboard(db);
    expect(tables.map((t) => count(db, t))).toEqual(before);
    const k = kpiReport(db);
    expect(m.cards.readiness_time.value).toBe(k.administrativeReadinessTime.medianBusinessDays.value);
    expect(m.cards.readiness_time).toMatchObject({ value: 2, sample: 1, smallSample: true }); // Dalia; clearance still pending
    expect(m.cards.handling_time.value).toBeNull();
    expect(m.cards.disruption_rate.value).toBeNull();
    expect(m.trends.series.readiness_time.map((p) => p.value)).toEqual([2]);
    expect(m.trends.series.disruption_rate.map((p) => p.value)).toEqual([null]);
    expect(m.backlog).toMatchObject({ count: 9, median: 3, oldest: 8, exceeding: 2 });
    expect(m.backlog.distribution.map((b) => [b.label, b.count])).toEqual([['0–1', 2], ['2–3', 5], ['4–5', 0], ['6+', 2]]);
    expect(performanceDashboard(db, { threshold: '2' }).backlog.exceeding).toBeGreaterThan(2);
    // A historical period does not filter current-state figures.
    const prev = performanceDashboard(db, { period: 'previous_month' });
    expect(prev.cards.readiness_time.value).toBeNull();
    expect(prev.backlog.count).toBe(9);
    expect(prev.workload).toEqual(m.workload);
  });

  it('counts unique referrals separately from overlapping queue rows and returns no patient names', () => {
    const db = loadedDb();
    const m = performanceDashboard(db);
    expect(m.workload.inventory).toBe(10);
    expect(m.workload.outstanding).toBe(m.workload.rows.length);
    expect(m.workload.outstanding).toBeLessThanOrEqual(10);
    expect(m.workload.queues.reduce((n, q) => n + q.referrals, 0)).toBeGreaterThan(m.workload.outstanding);
    expect(m.workload.queues.map((q) => q.key)).toEqual(['intake', 'clinical', 'authorization']);
    expect(JSON.stringify(m)).not.toMatch(/Lornwell|Merrin|Solas|Venn|Kest|Brinn|Quill|Hale|Orrel|Voss|MSH\||contributors|evaluationId/);
  });

  it('keeps upcoming risk separate from actual disruption', () => {
    const db = loadedDb();
    runWorker(db);
    const ada = referralFor(db, 'packet-02').id;
    expect(simulateInboundAppointment(db, { referralId: ada, eventType: 'scheduled', date: '2026-10-06', time: '10:30', rationale: 'TEST FIXTURE booking' }, IT).status).toBe('accepted');
    tick(db, '2026-10-02T08:00');
    let m = performanceDashboard(db);
    expect(m.risk).toMatchObject({ upcoming: 1, withinWindow: 1, atRisk: 1, pendingPa: 1 });
    expect(m.risk.appointments[0]).toMatchObject({ ref: 'packet-02', atRisk: true, adminReady: false, schedulingReady: false, owner: 'Authorization specialist' });
    expect(m.disruption).toMatchObject({ qualifying: 0, bookings: 1 });
    expect(m.cards.disruption_rate.value).toBe(0); // a measured zero, provisional
    const appointmentId = (db.prepare('SELECT id FROM appointments').get() as { id: string }).id;
    expect(simulateInboundAppointment(db, { referralId: ada, eventType: 'cancelled', appointmentId, reasonCategory: 'authorization_unresolved', reasonText: 'TEST FIXTURE', rationale: 'TEST FIXTURE' }, IT).status).toBe('accepted');
    m = performanceDashboard(db);
    expect(m.risk).toMatchObject({ upcoming: 0, atRisk: 0 });
    expect(m.cards.disruption_rate).toMatchObject({ value: 1, sample: 1 });
  });

  it('compares handling time only with a benchmark of the same recorded scope', () => {
    const db = loadedDb();
    const dalia = referralFor(db, 'packet-05').id;
    recordHeartbeat(db, dalia, { sessionId: 'test-session-1', workClass: 'administrative', activeMs: 30_000 }, INTAKE, Date.now() - 3_600_000);
    recordManualHandling(db, dalia, { minutes: 6, activity: 'fax_or_mail', note: 'TEST FIXTURE fax' }, INTAKE);
    populateIllustrativeAssumptions(db, OPS);
    let h = performanceDashboard(db).cards.handling_time;
    expect(h.value).toBe(6.5);
    expect(h.comparison).toMatchObject({ absolute: null, progress: null, target: 'not_assessable' });
    expect(h.comparison.baselineNote).toMatch(/Not directly comparable/);

    saveBenchmark(db, manual({ kpi: 'handling_time', scope: 'application_only', baseline: { method: 'manual', value: 1, source: 'TEST study' }, target: 0.5 }), OPS);
    const m = performanceDashboard(db);
    h = m.cards.handling_time;
    expect(h.value).toBe(6.5); // headline stays total recorded
    expect(m.handling.comparedMeasure).toBe('measuredApplication');
    expect(h.comparison).toMatchObject({ absolute: -0.5, direction: 'improved', target: 'achieved' });
    expect(m.handling.byActivity.map((a) => [a.label, a.minutes, a.sessions])).toEqual([['External: Fax or mail handling', 6, 1], ['Measured application activity', 0.5, 1]]);
  });
});

describe('projected operational impact', () => {
  const inputs: ImpactInputs = { monthlyOrders: '600', monthlyBookings: '480', baselineMinutes: '18', projectedMinutes: '12', baselineRatePct: '10', projectedRatePct: '5' };
  const run = (over: Partial<ImpactInputs> = {}) => projectImpact(parseImpact({ ...inputs, ...over }).values);

  it('matches the Prospect Profile illustrative arithmetic', () => {
    expect(run()).toEqual({ monthlyHours: 60, annualHours: 720, monthlyAvoided: 24, annualAvoided: 288, capacityOrders: 900 });
  });

  it('reports deterioration as negative and keeps unavailable distinct from zero', () => {
    expect(run({ projectedMinutes: '24', projectedRatePct: '12' })).toMatchObject({ monthlyHours: -60, monthlyAvoided: -9.6, capacityOrders: 450 });
    expect(run({ monthlyOrders: '' })).toMatchObject({ monthlyHours: null, capacityOrders: null, monthlyAvoided: 24 });
    expect(run({ monthlyOrders: '0', projectedMinutes: '0' })).toMatchObject({ monthlyHours: 0, capacityOrders: null });
  });

  it('validates ranges without converting between orders and bookings', () => {
    const bad = parseImpact({ ...inputs, monthlyOrders: '1.5', baselineRatePct: '101', projectedMinutes: '-1' });
    expect(Object.keys(bad.errors).sort()).toEqual(['baselineRatePct', 'monthlyOrders', 'projectedMinutes']);
    expect(run({ monthlyBookings: '' }).monthlyAvoided).toBeNull(); // never derived from orders
    expect(run({ monthlyOrders: '9999' }).monthlyAvoided).toBe(24);
  });
});
