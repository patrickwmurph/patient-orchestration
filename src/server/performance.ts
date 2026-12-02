/**
 * Operational Performance Dashboard read model (D23). Read-only assembly of the validated services:
 * KPI values come from server/kpi.ts, workload and issue counts from the Workflow Dashboard model.
 * Nothing here redefines a KPI or decides a gate. Records are identified by packet reference only:
 * no patient names, source appointment reason text or technical payloads are returned.
 */
import type { DB } from './db';
import { kpiReport, kpiContext, readinessTimeKpi, handlingKpi, disruptionKpi } from './kpi';
import { analyticsProjection } from './kpi-projection';
import { workflowDashboard } from './workflow-dashboard';
import { queueRows } from './queue-view';
import { currentBenchmarks } from './services/benchmarks';
import { handlingSegments } from './services/handling';
import { simNow } from './services/sim-clock';
import { config } from './config';
import { compare, KPI_IDS, SMALL_SAMPLE, type Benchmark, type Comparison, type KpiId } from '../lib/benchmarks';
import { resolvePeriod, trendBuckets, type TrendBucket } from '../lib/performance-period';
import { MANUAL_ACTIVITY_LABEL, msToMinutes, type ManualActivity } from '../lib/handling';
import { holdLabel, PRIORITY_LABEL, QUEUE_LABEL } from '../lib/labels';
import { isQueueWork } from '../lib/queues';
import type { ReportingPeriod } from '../lib/calendar';

/** Backlog aging buckets shown on the dashboard: 0–1, 2–3, 4–5, 6+ business days. */
export const AGING_BUCKETS = [0, 2, 4, 6] as const;

export interface TrendPoint extends TrendBucket {
  /** null = no measurement in the bucket; never plotted as zero. */
  value: number | null;
  sample: number;
  note: string;
}

export interface PrimaryKpi {
  id: KpiId;
  value: number | null;
  unavailableReason: string | null;
  sample: number;
  smallSample: boolean;
  benchmark: Benchmark | null;
  comparison: Comparison;
}

function benchmarkComparison(kpi: KpiId, value: number | null, b: Benchmark | null, notComparable: string | null = null): Comparison {
  const c = compare({ current: value, baseline: b?.baselineValue ?? null, target: b?.targetValue ?? null, notComparable });
  // The full reason is shown once (under Change); target progress just points to it.
  return notComparable && c.targetNote === notComparable ? { ...c, targetNote: 'Not assessable' } : c;
}

function trends(db: DB, period: ReportingPeriod, today: string, handlingMeasure: 'totalRecorded' | 'measuredApplication') {
  const { granularity, buckets } = trendBuckets(period, today);
  const series: Record<KpiId, TrendPoint[]> = { readiness_time: [], handling_time: [], disruption_rate: [] };
  for (const b of buckets) {
    const ctx = kpiContext(db, { period: b });
    const r = readinessTimeKpi(db, ctx);
    const h = handlingKpi(db, ctx);
    const m = h[handlingMeasure];
    const d = disruptionKpi(db, ctx);
    series.readiness_time.push({ ...b, value: r.medianBusinessDays.value, sample: r.ordersIncluded, note: `${r.ordersIncluded} order(s)` });
    series.handling_time.push({ ...b, value: m.averageMinutesPerMeasuredOrder.value, sample: m.measuredOrders, note: `${m.measuredOrders} of ${h.eligibleOrders} eligible order(s) measured` });
    series.disruption_rate.push({
      ...b, value: d.rate.value, sample: d.bookings, incomplete: b.incomplete || (d.bookings > 0 && d.provisional),
      note: `${d.qualifyingDisruptions} of ${d.bookings} booking(s)${d.bookings > 0 && d.provisional ? ', provisional' : ''}`,
    });
  }
  return { granularity, series };
}

/** Recorded administrative time in the period by activity (all orders, not only the readiness cohort). */
function handlingByActivity(db: DB, period: ReportingPeriod, asOfDate: string) {
  const rows = new Map<string, { ms: number; sessions: Set<string>; orders: Set<string> }>();
  for (const s of handlingSegments(db)) {
    if (s.work_class !== 'administrative' || s.active_ms <= 0 || s.sim_date < period.start || s.sim_date > period.end || s.sim_date > asOfDate) continue;
    const label = s.source === 'auto' ? 'Measured application activity' : `External: ${MANUAL_ACTIVITY_LABEL[s.activity as ManualActivity] ?? 'Other'}`;
    const r = rows.get(label) ?? { ms: 0, sessions: new Set<string>(), orders: new Set<string>() };
    r.ms += s.active_ms;
    r.sessions.add(s.session_id ?? s.id);
    r.orders.add(s.referral_id);
    rows.set(label, r);
  }
  return [...rows.entries()]
    .map(([label, r]) => ({ label, minutes: msToMinutes(r.ms), sessions: r.sessions.size, orders: r.orders.size }))
    .sort((a, b) => b.minutes - a.minutes);
}

export function performanceDashboard(db: DB, query: { period?: string; start?: string; end?: string; threshold?: string } = {}) {
  const now = simNow(db);
  const today = now.slice(0, 10);
  const selection = resolvePeriod({ kind: query.period, start: query.start, end: query.end }, today);
  const threshold = /^\d{1,3}$/.test(query.threshold ?? '') ? Number(query.threshold) : config.kpi.backlogComparisonThresholdBusinessDays;

  const report = analyticsProjection(kpiReport(db, { period: selection.period, backlogThresholdBusinessDays: threshold, backlogBucketEdges: AGING_BUCKETS }));
  const benchmarks = currentBenchmarks(db);
  const { administrativeReadinessTime: readiness, handlingTime: handling, lateDisruptions: disruption, administrativeBacklog: backlog, upcomingAppointmentRisk: risk } = report;

  const primary = (id: KpiId, value: number | null, reason: string | null, sample: number, notComparable: string | null = null): PrimaryKpi => ({
    id, value, unavailableReason: reason, sample, smallSample: value !== null && sample < SMALL_SAMPLE, benchmark: benchmarks[id], comparison: benchmarkComparison(id, value, benchmarks[id], notComparable),
  });

  // D23-A: a comparison is made only when the benchmark scope is one of the recorded measures.
  const scope = benchmarks.handling_time?.scope ?? null;
  const measureKey = scope === 'application_only' ? 'measuredApplication' : 'totalRecorded';
  const total = handling.totalRecorded.averageMinutesPerMeasuredOrder;
  const compared = handling[measureKey].averageMinutesPerMeasuredOrder;
  const handlingKpiCard: PrimaryKpi = {
    ...primary('handling_time', total.value, total.available ? null : total.reason, handling.totalRecorded.measuredOrders),
    comparison: benchmarkComparison(
      'handling_time', compared.value, benchmarks.handling_time,
      scope === 'complete_handling' ? 'Not directly comparable (complete-handling benchmark)' : null,
    ),
  };

  const cards: Record<KpiId, PrimaryKpi> = {
    readiness_time: primary('readiness_time', readiness.medianBusinessDays.value, readiness.medianBusinessDays.available ? null : readiness.medianBusinessDays.reason, readiness.ordersIncluded),
    handling_time: handlingKpiCard,
    disruption_rate: primary('disruption_rate', disruption.rate.value, disruption.rate.available ? null : disruption.rate.reason, disruption.bookings),
  };

  const workflow = workflowDashboard(db);
  const referrals = queueRows(db, 'referrals');
  const byId = new Map(referrals.map((r) => [r.id, r]));
  const ref = (id: string | null, fixtureKey: string) => ({ ref: fixtureKey, packetId: (id && byId.get(id)?.packetId) || '' });

  const unresolved = workflow.outstanding.filter((o) => !o.resolved);
  const ages = unresolved.map((o) => o.age).filter((a): a is number => a !== null);
  const workRows = unresolved.map((o) => {
    const r = byId.get(o.id)!;
    const tasks = r.tasks.filter(isQueueWork);
    return {
      ...ref(r.id, r.fixtureKey), procedure: r.procedure, priority: PRIORITY_LABEL[r.priority] ?? r.priority, age: o.age,
      queues: [...new Set(tasks.map((t) => QUEUE_LABEL[t.queue]))].join(', ') || 'None actionable',
      tasks: tasks.length, unassignedTasks: tasks.filter((t) => !t.assignedTo).length, blockers: r.blockers.map((b) => b.label),
    };
  });

  const owners = new Map([...workflow.risk.atRisk, ...workflow.risk.otherBlocked].map((x) => [`${x.referralId}|${x.start}`, x.owner]));
  const appointments = risk.items.map((i) => {
    const r = byId.get(i.referralId)!;
    return {
      key: i.externalAppointmentId, ...ref(i.referralId, i.fixtureKey), procedure: r.procedure, start: i.start,
      calendarDays: i.calendarDaysUntil, businessDays: i.businessDaysUntil, atRisk: i.atRisk, withinWindow: i.withinWindow,
      riskBlockers: i.riskBlockers.map(holdLabel),
      otherBlockers: i.schedulingBlockers.filter((c) => !i.riskBlockers.includes(c)).map(holdLabel),
      owner: owners.get(`${i.referralId}|${i.start}`) ?? '—',
      adminReady: i.administrativelyReady, schedulingReady: i.schedulingReady,
    };
  });

  const category = (key: string) => workflow.exceptions.find((e) => e.key === key) ?? { referrals: 0, holds: 0 };
  const queue = (key: string) => workflow.queues.find((q) => q.key === key)!;
  const bucket = (key: string) => workflow.authorization.find((a) => a.key === key)!.referrals;

  return {
    time: { now, today, policyDate: config.asOfDate },
    selection,
    threshold,
    cards,
    benchmarkConfigured: KPI_IDS.some((k) => benchmarks[k]),
    readiness: {
      included: readiness.ordersIncluded, excluded: readiness.ordersExcluded, lost: readiness.regressions.events, restored: readiness.regressions.restorations,
      orders: readiness.orders.map((o) => ({ ...ref(o.referralId, o.fixtureKey), received: o.receivedAt?.slice(0, 10) ?? null, firstReady: o.firstReadyAt, businessDays: o.businessDays, excludedReason: o.excludedReason })),
    },
    handling: {
      eligible: handling.eligibleOrders,
      total: { average: handling.totalRecorded.averageMinutesPerMeasuredOrder.value, measured: handling.totalRecorded.measuredOrders, coverage: handling.totalRecorded.coverage.value, automaticMinutes: handling.totalRecorded.automaticMinutes, manualMinutes: handling.totalRecorded.manualMinutes },
      application: { average: handling.measuredApplication.averageMinutesPerMeasuredOrder.value, measured: handling.measuredApplication.measuredOrders, coverage: handling.measuredApplication.coverage.value },
      comparedMeasure: measureKey,
      excluded: handling.excluded,
      orders: handling.orders.map((o) => ({ ...ref(o.referralId, o.fixtureKey), applicationMinutes: o.applicationMinutes, manualMinutes: o.manualMinutes, totalMinutes: o.totalMinutes, measured: o.measuredTotal })),
      byActivity: handlingByActivity(db, selection.period, today),
    },
    disruption: {
      bookings: disruption.bookings, qualifying: disruption.qualifyingDisruptions, provisional: disruption.provisional, dataQualityFlags: disruption.dataQuality.length,
      detail: disruption.detail.map((b) => ({ ...ref(b.referralId, b.fixtureKey), key: b.externalAppointmentId, originalStart: b.originalStart, currentStart: b.currentStart, status: b.status, qualifies: b.qualifies })),
    },
    trends: trends(db, selection.period, today, measureKey),
    risk: {
      windowBusinessDays: risk.windowBusinessDays, upcoming: risk.upcoming, withinWindow: risk.withinWindow, atRisk: risk.atRisk,
      pendingPa: risk.allUpcomingPendingPa, pendingPaWithin: risk.withinWindowPendingPa,
      unresolvedDocs: risk.allUpcomingUnresolvedDocumentation, unresolvedDocsWithin: risk.withinWindowUnresolvedDocumentation,
      startPassed: risk.startPassedStillActive, appointments,
    },
    workload: {
      incoming: workflow.summary.incomingPackets,
      inventory: workflow.inventory,
      outstanding: unresolved.length,
      queues: (['intake', 'clinical', 'authorization'] as const).map((k) => ({ key: k, label: QUEUE_LABEL[k], referrals: queue(k).active, unassigned: queue(k).unassigned ?? 0, oldest: queue(k).oldestAge })),
      unassignedReferrals: workflow.summary.unassignedReferrals,
      unassignedTasks: workRows.reduce((n, r) => n + r.unassignedTasks, 0),
      oldestAge: ages.length ? Math.max(...ages) : null,
      rows: workRows,
    },
    backlog: {
      count: backlog.count, median: backlog.medianAgeBusinessDays.value, oldest: backlog.oldestAgeBusinessDays.value, notYetProcessed: backlog.notYetProcessed,
      readinessLost: backlog.readinessLost, ageUnavailable: backlog.countAgeUnavailable, exceeding: backlog.comparison.exceeding, distribution: backlog.distribution,
      items: backlog.items.map((i) => ({
        ...ref(i.referralId, i.fixtureKey), received: i.receivedAt?.slice(0, 10) ?? null, age: i.ageBusinessDays,
        state: { not_yet_processed: 'Not yet processed', not_ready: 'Not yet ready', readiness_lost: 'Readiness lost' }[i.state],
        blockers: i.blockers.map((c) => (c === 'NOT_YET_PROCESSED' ? 'Packet not yet processed' : holdLabel(c))),
      })),
    },
    bottlenecks: {
      administrative: [
        { label: 'Identity exceptions', ...category('identity') },
        { label: 'Coverage or exact-plan exceptions', ...category('coverage') },
        { label: 'Missing or insufficient documentation', ...category('documentation') },
        { label: 'Criteria not met', ...category('criteria') },
      ].sort((a, b) => b.referrals - a.referrals),
      authorization: [
        { label: 'PA required, blocked upstream', referrals: bucket('blocked') },
        { label: 'Ready to prepare / awaiting payer decision', referrals: bucket('actionable') },
        { label: 'PA denied (manual review)', referrals: bucket('denied') },
      ],
      clinical: { pending: category('clinical_review'), held: category('clinical_hold'), queue: queue('clinical').active },
    },
  };
}

export type PerformanceModel = ReturnType<typeof performanceDashboard>;
