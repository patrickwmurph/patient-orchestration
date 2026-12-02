/**
 * Reusable KPI calculation services (D20). Read-only; deterministic for a given database state,
 * reporting period and "as of" operational time. Definitions follow the Northpoint prospect
 * profile (sources/03) and the conventions approved in docs/07 D20 (A–H). No baselines or targets
 * are built in: thresholds and windows are parameters.
 *
 * Every metric that can be undefined returns { available:false, reason } rather than 0:
 * an empty cohort is "unavailable", never "0 days", "0 minutes" or "0%".
 *
 * Time: cohorts and aging use the operational simulation clock (sim_at / sim_date); handling time
 * uses real elapsed time recorded by the tracker; the fixed policy date is never used here.
 */
import { config } from './config';
import type { DB } from './db';
import { ValidationError } from './db';
import { simNow } from './services/sim-clock';
import { deriveTransitions, historyRows, type ReadinessHistoryRow, type ReadinessTransition } from './services/readiness';
import { handlingSegments, totalsOf, type HandlingSegment } from './services/handling';
import { isClinicalBlocker, isDocumentationBlocker, isPaUnresolvedBlocker } from '../lib/blockers';
import { msToMinutes } from '../lib/handling';
import { businessDaysBetween, calendarDaysBetween, inPeriod, isLocalMinute, localMs, median, monthPeriod, type BusinessCalendar, type ReportingPeriod } from '../lib/calendar';

export type Metric<T = number> = { available: true; value: T } | { available: false; value: null; reason: string };
const ok = <T>(value: T): Metric<T> => ({ available: true, value });
const na = (reason: string): Metric<never> => ({ available: false, value: null, reason });
const ratio = (num: number, den: number, why: string): Metric => (den > 0 ? ok(Math.round((num / den) * 10_000) / 10_000) : na(why));

export interface KpiContext {
  period: ReportingPeriod;
  /** Operational time the calculation is "as of" (≤ the clock). Default: the clock. */
  asOf: string;
  calendar: BusinessCalendar;
}

export function kpiContext(db: DB, opts: { period?: ReportingPeriod; asOf?: string | null; calendar?: BusinessCalendar } = {}): KpiContext {
  const now = simNow(db);
  const asOf = opts.asOf ?? now;
  if (!isLocalMinute(asOf)) throw new ValidationError('asOf must be YYYY-MM-DDTHH:MM (Northpoint local)');
  if (asOf > now) throw new ValidationError(`asOf ${asOf} is later than the operational clock (${now}); future periods cannot be measured`);
  return { period: opts.period ?? monthPeriod(asOf.slice(0, 7)), asOf, calendar: opts.calendar ?? config.calendar };
}

interface OrderRow { referral_id: string | null; packet_id: string; fixture_key: string; received_at: string | null; patient: string | null; priority: string | null }

/** Every received order (loaded referral or not-yet-processed packet). */
function orders(db: DB): OrderRow[] {
  return db
    .prepare(
      `SELECT r.id referral_id, p.id packet_id, p.fixture_key, COALESCE(r.received_at, p.received_at) received_at, a.priority,
              json_extract(rr.details_json, '$.identity.name') patient
       FROM incoming_packets p LEFT JOIN referrals r ON r.packet_id=p.id LEFT JOIN assessment a ON a.referral_id=r.id
       LEFT JOIN rule_results rr ON rr.evaluation_id=a.evaluation_id AND rr.rule_code='SNAPSHOT' ORDER BY p.fixture_key`,
    )
    .all() as OrderRow[];
}

function historyByReferral(db: DB, asOf: string): Map<string, ReadinessHistoryRow[]> {
  const m = new Map<string, ReadinessHistoryRow[]>();
  for (const r of historyRows(db)) if (r.sim_at <= asOf) m.set(r.referral_id, [...(m.get(r.referral_id) ?? []), r]);
  return m;
}

// ---- 1. Administrative readiness time --------------------------------------------------------

export interface ReadinessCohortOrder {
  referralId: string; fixtureKey: string; patient: string | null; priority: string | null;
  receivedAt: string | null; firstReadyAt: string; businessDays: number | null; excludedReason: string | null;
}

/** Orders whose FIRST administrative readiness falls in the period (each order once). */
function readinessCohort(db: DB, ctx: KpiContext): ReadinessCohortOrder[] {
  const hist = historyByReferral(db, ctx.asOf);
  const out: ReadinessCohortOrder[] = [];
  for (const o of orders(db)) {
    if (!o.referral_id) continue;
    const first = deriveTransitions(hist.get(o.referral_id) ?? []).find((t) => t.readiness === 'administrative' && t.transition === 'achieved');
    if (!first || !inPeriod(first.simAt, ctx.period)) continue;
    let bd: number | null = null;
    let excluded: string | null = null;
    if (!o.received_at) excluded = 'Original receipt date not available in the source';
    else if (o.received_at.slice(0, 10) > first.simAt.slice(0, 10)) excluded = 'Receipt date is after the readiness date (data issue)';
    else bd = businessDaysBetween(o.received_at, first.simAt, ctx.calendar);
    out.push({ referralId: o.referral_id, fixtureKey: o.fixture_key, patient: o.patient, priority: o.priority, receivedAt: o.received_at, firstReadyAt: first.simAt, businessDays: bd, excludedReason: excluded });
  }
  return out;
}

export function readinessTimeKpi(db: DB, ctx: KpiContext) {
  const cohort = readinessCohort(db, ctx);
  const included = cohort.filter((c) => c.businessDays !== null);
  const days = included.map((c) => c.businessDays!);
  const hist = historyByReferral(db, ctx.asOf);
  const regressions: (ReadinessTransition & { referralId: string; fixtureKey: string })[] = [];
  const restorations: (ReadinessTransition & { referralId: string; fixtureKey: string })[] = [];
  for (const o of orders(db)) {
    if (!o.referral_id) continue;
    for (const t of deriveTransitions(hist.get(o.referral_id) ?? [])) {
      if (t.readiness !== 'administrative' || !inPeriod(t.simAt, ctx.period)) continue;
      if (t.transition === 'lost') regressions.push({ ...t, referralId: o.referral_id, fixtureKey: o.fixture_key });
      if (t.transition === 'restored') restorations.push({ ...t, referralId: o.referral_id, fixtureKey: o.fixture_key });
    }
  }
  const none = 'No orders first reached administrative readiness in this period';
  return {
    definition: 'Business days from original order receipt (source receipt date) to FIRST administrative readiness, for orders first reaching administrative readiness in the reporting period. Counted over [receipt, ready). Clinical clearance excluded.',
    ordersIncluded: included.length,
    ordersExcluded: cohort.filter((c) => c.businessDays === null).length,
    medianBusinessDays: days.length ? ok(median(days)!) : na(none),
    minBusinessDays: days.length ? ok(Math.min(...days)) : na(none),
    maxBusinessDays: days.length ? ok(Math.max(...days)) : na(none),
    orders: cohort,
    /** Readiness regressions are tracked separately and never re-enter the readiness-time cohort. */
    regressions: { events: regressions.length, orders: new Set(regressions.map((r) => r.referralId)).size, restorations: restorations.length, detail: [...regressions, ...restorations].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt)) },
  };
}

// ---- 2. Administrative backlog ---------------------------------------------------------------

export interface BacklogOptions { thresholdBusinessDays: number; bucketEdges?: readonly number[] }

export function backlogKpi(db: DB, ctx: KpiContext, opts: BacklogOptions) {
  if (!Number.isInteger(opts.thresholdBusinessDays) || opts.thresholdBusinessDays < 0) throw new ValidationError('Backlog comparison threshold must be a non-negative whole number of business days');
  const edges = [...(opts.bucketEdges ?? config.kpi.backlogBucketEdges)].sort((a, b) => a - b);
  const asOfDate = ctx.asOf.slice(0, 10);
  const hist = historyByReferral(db, ctx.asOf);
  const items: { referralId: string | null; fixtureKey: string; patient: string | null; priority: string | null; receivedAt: string | null; ageBusinessDays: number | null; state: 'not_yet_processed' | 'not_ready' | 'readiness_lost'; blockers: string[] }[] = [];
  for (const o of orders(db)) {
    if (o.received_at && o.received_at.slice(0, 10) > asOfDate) continue; // not yet received at asOf
    const rows = o.referral_id ? hist.get(o.referral_id) ?? [] : [];
    const last = rows[rows.length - 1];
    if (last?.admin_ready) continue;
    const everReady = rows.some((r) => r.admin_ready);
    items.push({
      referralId: o.referral_id, fixtureKey: o.fixture_key, patient: o.patient, priority: last ? o.priority : null, receivedAt: o.received_at,
      ageBusinessDays: o.received_at ? businessDaysBetween(o.received_at, asOfDate, ctx.calendar) : null,
      state: !last ? 'not_yet_processed' : everReady ? 'readiness_lost' : 'not_ready',
      blockers: last ? (JSON.parse(last.admin_blockers_json) as string[]) : ['NOT_YET_PROCESSED'],
    });
  }
  const ages = items.map((i) => i.ageBusinessDays).filter((x): x is number => x !== null);
  const empty = items.length ? 'Receipt date unavailable for every backlog order' : 'No unresolved administrative backlog at this time';
  const buckets = edges.map((min, i) => {
    const max = i + 1 < edges.length ? edges[i + 1] - 1 : null;
    return { label: max === null ? `${min}+` : min === max ? `${min}` : `${min}–${max}`, minBusinessDays: min, maxBusinessDays: max, count: ages.filter((a) => a >= min && (max === null || a <= max)).length };
  });
  return {
    definition: 'Received orders not administratively ready at the as-of time (including not-yet-processed packets and orders that lost readiness), aged in business days from original receipt to the as-of operational date.',
    asOf: ctx.asOf,
    count: items.length,
    countAgeUnavailable: items.length - ages.length,
    notYetProcessed: items.filter((i) => i.state === 'not_yet_processed').length,
    readinessLost: items.filter((i) => i.state === 'readiness_lost').length,
    medianAgeBusinessDays: ages.length ? ok(median(ages)!) : na(empty),
    oldestAgeBusinessDays: ages.length ? ok(Math.max(...ages)) : na(empty),
    distribution: buckets,
    /** Comparison only — not an individual-order SLA. */
    comparison: { thresholdBusinessDays: opts.thresholdBusinessDays, exceeding: ages.filter((a) => a > opts.thresholdBusinessDays).length },
    items: items.sort((a, b) => (b.ageBusinessDays ?? -1) - (a.ageBusinessDays ?? -1) || a.fixtureKey.localeCompare(b.fixtureKey)),
  };
}

// ---- 3. Active administrative handling time --------------------------------------------------

export function handlingKpi(db: DB, ctx: KpiContext) {
  const cohort = readinessCohort(db, ctx);
  const until = [ctx.period.end, ctx.asOf.slice(0, 10)].sort()[0];
  const segs = handlingSegments(db);
  const byRef = new Map<string, HandlingSegment[]>();
  for (const s of segs) byRef.set(s.referral_id, [...(byRef.get(s.referral_id) ?? []), s]);
  const detail = cohort.map((c) => {
    const t = totalsOf(byRef.get(c.referralId) ?? [], until);
    return {
      referralId: c.referralId, fixtureKey: c.fixtureKey, patient: c.patient, firstReadyAt: c.firstReadyAt,
      measuredApplication: t.administrativeAutoMeasured, measuredTotal: t.administrativeMeasured,
      applicationMinutes: msToMinutes(t.administrativeAutoMs), manualMinutes: msToMinutes(t.administrativeManualMs),
      totalMinutes: msToMinutes(t.administrativeAutoMs + t.administrativeManualMs),
      excludedClinicalMinutes: msToMinutes(t.clinicalMs), excludedItMinutes: msToMinutes(t.itMs), contributors: t.contributors,
    };
  });
  const eligible = detail.length;
  const app = detail.filter((d) => d.measuredApplication);
  const tot = detail.filter((d) => d.measuredTotal);
  const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;
  const noEligible = 'No orders first reached administrative readiness in this period';
  return {
    definition:
      'Cohort: orders first reaching administrative readiness in the reporting period. Administrative work only (clinical review and IT troubleshooting excluded; administrative work by clinical users included). Time recorded for the order through the period end. Unmeasured orders are excluded from averages and reported as coverage.',
    eligibleOrders: eligible,
    /** Automatically measured, active, non-idle time in the application workspace only. */
    measuredApplication: {
      label: 'Measured application handling time',
      totalMinutes: sum(app.map((d) => d.applicationMinutes)),
      measuredOrders: app.length,
      averageMinutesPerMeasuredOrder: app.length ? ok(Math.round((sum(app.map((d) => d.applicationMinutes)) / app.length) * 100) / 100) : na(eligible ? 'No eligible order has measured application activity' : noEligible),
      coverage: ratio(app.length, eligible, noEligible),
    },
    /** Application time plus manually recorded external administrative work. */
    totalRecorded: {
      label: 'Total recorded administrative handling time (application + manually recorded external work)',
      totalMinutes: sum(tot.map((d) => d.totalMinutes)),
      automaticMinutes: sum(tot.map((d) => d.applicationMinutes)),
      manualMinutes: sum(tot.map((d) => d.manualMinutes)),
      measuredOrders: tot.length,
      averageMinutesPerMeasuredOrder: tot.length ? ok(Math.round((sum(tot.map((d) => d.totalMinutes)) / tot.length) * 100) / 100) : na(eligible ? 'No eligible order has recorded administrative time' : noEligible),
      coverage: ratio(tot.length, eligible, noEligible),
    },
    excluded: { clinicalMinutes: sum(detail.map((d) => d.excludedClinicalMinutes)), itMinutes: sum(detail.map((d) => d.excludedItMinutes)) },
    orders: detail,
  };
}

// ---- 4. Late readiness-related disruptions ---------------------------------------------------

const READINESS_REASONS = new Set(['authorization_unresolved', 'documents_unresolved']);

interface ApptRow { id: string; referral_id: string; external_appointment_id: string; status: string; scheduled_start: string; original_start: string; fixture_key: string }
interface ApptEventRow {
  id: string; appointment_id: string; seq: number; event_type: string; start_before: string | null; start_after: string; reason_category: string | null; reason_text: string | null;
  source_event_at: string; sim_at: string; recorded_at: string; open_blockers_json: string; scheduling_ready: number;
}

export interface DisruptionEventAssessment {
  seq: number; eventType: string; affectedStart: string; newStart: string | null; occurredAt: string; receivedAt: string;
  reasonCategory: string | null; reasonText: string | null; businessDaysBefore: number; withinWindow: boolean; readinessReason: boolean; qualifies: boolean;
  blockersAtEvent: string[]; dataQuality: string[];
}

/** Assess one rescheduling or cancellation against the window and the explicit reason. Pure. */
export function assessDisruptionEvent(e: ApptEventRow, windowDays: number, cal: BusinessCalendar): DisruptionEventAssessment {
  const affected = e.start_before ?? e.start_after;
  const occurred = e.source_event_at;
  const before = businessDaysBetween(occurred, affected, cal);
  const withinWindow = localMs(occurred) <= localMs(affected) && before <= windowDays;
  const readinessReason = !!e.reason_category && READINESS_REASONS.has(e.reason_category);
  const blockers = JSON.parse(e.open_blockers_json) as string[];
  const dq: string[] = [];
  if (localMs(occurred) > localMs(e.sim_at) + 59_999) dq.push('occurrence_after_receipt');
  if (e.reason_category === 'authorization_unresolved' && !blockers.some(isPaUnresolvedBlocker)) dq.push('reason_without_matching_blocker');
  if (e.reason_category === 'documents_unresolved' && !blockers.some(isDocumentationBlocker)) dq.push('reason_without_matching_blocker');
  return {
    seq: e.seq, eventType: e.event_type, affectedStart: affected, newStart: e.event_type === 'rescheduled' ? e.start_after : null, occurredAt: occurred, receivedAt: e.sim_at,
    reasonCategory: e.reason_category, reasonText: e.reason_text, businessDaysBefore: before, withinWindow, readinessReason, qualifies: withinWindow && readinessReason,
    blockersAtEvent: blockers, dataQuality: dq,
  };
}

export function disruptionKpi(db: DB, ctx: KpiContext, opts: { windowBusinessDays?: number } = {}) {
  const windowDays = opts.windowBusinessDays ?? config.kpi.disruptionWindowBusinessDays;
  const appts = db.prepare('SELECT a.*, p.fixture_key FROM appointments a JOIN referrals r ON r.id=a.referral_id JOIN incoming_packets p ON p.id=r.packet_id ORDER BY a.rowid').all() as ApptRow[];
  const events = db.prepare('SELECT * FROM appointment_events ORDER BY appointment_id, seq').all() as ApptEventRow[];
  const bookings = appts
    .map((a) => ({ a, ev: events.filter((e) => e.appointment_id === a.id && e.sim_at <= ctx.asOf) }))
    .filter(({ a, ev }) => ev.length > 0 && ev[0].event_type === 'scheduled' && inPeriod(a.original_start, ctx.period))
    .map(({ a, ev }) => {
      const changes = ev.filter((e) => e.event_type !== 'scheduled').map((e) => assessDisruptionEvent(e, windowDays, ctx.calendar));
      const last = ev[ev.length - 1];
      const status = last.event_type === 'cancelled' ? 'cancelled' : ev.some((e) => e.event_type === 'rescheduled') ? 'rescheduled' : 'scheduled';
      const currentStart = last.event_type === 'cancelled' ? (last.start_before ?? last.start_after) : last.start_after;
      return { externalAppointmentId: a.external_appointment_id, referralId: a.referral_id, fixtureKey: a.fixture_key, originalStart: a.original_start, currentStart, status, qualifies: changes.some((c) => c.qualifies), events: changes };
    });
  const qualifying = bookings.filter((b) => b.qualifies);
  const changes = bookings.flatMap((b) => b.events);
  const byReason = (list: DisruptionEventAssessment[]) => {
    const out: Record<string, number> = { authorization_unresolved: 0, documents_unresolved: 0, patient_request: 0, provider_or_clinic: 0, other: 0, unknown: 0, not_stated: 0 };
    for (const c of list) out[c.reasonCategory ?? 'not_stated']++;
    return out;
  };
  const provisional = ctx.asOf.slice(0, 10) <= ctx.period.end || bookings.some((b) => b.status !== 'cancelled' && localMs(b.currentStart) > localMs(ctx.asOf));
  return {
    definition: `A booking (original external appointment ID, counted once) qualifies when it was cancelled or rescheduled, with an explicit source reason of PA unresolved or required documents unresolved, at a source occurrence time no later than the affected scheduled start and within ${windowDays} business days of it. Cohort: bookings whose ORIGINAL scheduled date falls in the period.`,
    windowBusinessDays: windowDays,
    bookings: bookings.length,
    qualifyingDisruptions: qualifying.length,
    rate: ratio(qualifying.length, bookings.length, 'No bookings with an original scheduled date in this period'),
    /** True while bookings in this cohort can still be created or changed. */
    provisional,
    changeEvents: changes.length,
    lateChangesByReason: byReason(changes.filter((c) => c.withinWindow)),
    allChangesByReason: byReason(changes),
    dataQuality: changes.filter((c) => c.dataQuality.length).map((c) => ({ seq: c.seq, flags: c.dataQuality, occurredAt: c.occurredAt, receivedAt: c.receivedAt })),
    detail: bookings,
  };
}

// ---- 5. Upcoming appointment risk (leading indicator; current state only) ---------------------

export function upcomingRiskKpi(db: DB, opts: { now?: string; windowBusinessDays?: number; calendar?: BusinessCalendar } = {}) {
  const now = opts.now ?? simNow(db);
  const windowDays = opts.windowBusinessDays ?? config.kpi.disruptionWindowBusinessDays;
  const cal = opts.calendar ?? config.calendar;
  const appts = db.prepare("SELECT a.*, p.fixture_key, ass.scheduling_eligible, ass.admin_ready, ass.pa_requirement, ass.pa_state FROM appointments a JOIN referrals r ON r.id=a.referral_id JOIN incoming_packets p ON p.id=r.packet_id JOIN assessment ass ON ass.referral_id=a.referral_id WHERE a.status<>'cancelled' ORDER BY a.scheduled_start").all() as (ApptRow & { scheduling_eligible: number; admin_ready: number; pa_requirement: string; pa_state: string })[];
  const holds = db.prepare('SELECT referral_id, code FROM holds WHERE closed_at IS NULL AND blocks_scheduling=1 ORDER BY code').all() as { referral_id: string; code: string }[];
  const upcoming = appts.filter((a) => localMs(a.scheduled_start) >= localMs(now));
  const items = upcoming.map((a) => {
    const blockers = holds.filter((h) => h.referral_id === a.referral_id).map((h) => h.code);
    const bd = businessDaysBetween(now, a.scheduled_start, cal);
    const pa = blockers.filter(isPaUnresolvedBlocker);
    const docs = blockers.filter(isDocumentationBlocker);
    const within = bd <= windowDays;
    return {
      externalAppointmentId: a.external_appointment_id, referralId: a.referral_id, fixtureKey: a.fixture_key, start: a.scheduled_start, status: a.status,
      calendarDaysUntil: calendarDaysBetween(now, a.scheduled_start), businessDaysUntil: bd, withinWindow: within,
      pendingRequiredPa: pa.length > 0, unresolvedRequiredDocumentation: docs.length > 0, atRisk: within && (pa.length > 0 || docs.length > 0),
      riskBlockers: [...pa, ...docs],
      schedulingReady: !!a.scheduling_eligible, administrativelyReady: !!a.admin_ready,
      /** Broader scheduling-readiness blockers, kept separate from the PA/documentation risk definition. */
      schedulingBlockers: blockers, clinicalBlockers: blockers.filter(isClinicalBlocker),
      otherAdministrativeBlockers: blockers.filter((b) => !isClinicalBlocker(b) && !isPaUnresolvedBlocker(b) && !isDocumentationBlocker(b)),
    };
  });
  const w = items.filter((i) => i.withinWindow);
  return {
    definition: `Active (not cancelled) appointments whose start is at or after the operational time. At risk: within ${windowDays} business days of the start with required PA unresolved (pending or denied) or required documentation unresolved (evidence-insufficient holds). Current state; distinct from confirmed historical disruptions.`,
    now,
    windowBusinessDays: windowDays,
    upcoming: items.length,
    withinWindow: w.length,
    atRisk: w.filter((i) => i.atRisk).length,
    withinWindowPendingPa: w.filter((i) => i.pendingRequiredPa).length,
    withinWindowUnresolvedDocumentation: w.filter((i) => i.unresolvedRequiredDocumentation).length,
    withinWindowNotSchedulingReady: w.filter((i) => !i.schedulingReady).length,
    allUpcomingPendingPa: items.filter((i) => i.pendingRequiredPa).length,
    allUpcomingUnresolvedDocumentation: items.filter((i) => i.unresolvedRequiredDocumentation).length,
    allUpcomingNotSchedulingReady: items.filter((i) => !i.schedulingReady).length,
    /** Active appointments whose start has passed (no visit-completion data exists in the mock). */
    startPassedStillActive: appts.length - upcoming.length,
    items,
  };
}

// ---- Report ----------------------------------------------------------------------------------

export interface KpiReportOptions {
  period?: ReportingPeriod;
  asOf?: string | null;
  backlogThresholdBusinessDays?: number;
  backlogBucketEdges?: readonly number[];
  calendar?: BusinessCalendar;
}

/** All KPI calculations for one reporting period, plus the current operational snapshot. */
export function kpiReport(db: DB, opts: KpiReportOptions = {}) {
  const ctx = kpiContext(db, opts);
  return {
    contract: 'northpoint-kpi/D20-v1',
    time: { policyEvaluationDate: config.asOfDate, operationalNow: simNow(db), asOf: ctx.asOf, generatedAtReal: new Date().toISOString(), timezone: 'America/Detroit (wall-clock)' },
    period: ctx.period,
    calendar: { businessDays: 'Monday–Friday', holidays: ctx.calendar.holidays, elapsedConvention: '[start, end)' },
    administrativeReadinessTime: readinessTimeKpi(db, ctx),
    administrativeBacklog: backlogKpi(db, ctx, { thresholdBusinessDays: opts.backlogThresholdBusinessDays ?? config.kpi.backlogComparisonThresholdBusinessDays, bucketEdges: opts.backlogBucketEdges }),
    handlingTime: handlingKpi(db, ctx),
    lateDisruptions: disruptionKpi(db, ctx),
    upcomingAppointmentRisk: upcomingRiskKpi(db, { calendar: ctx.calendar }),
    notes: [
      'Synthetic demo data: counts illustrate workflow behavior, not Northpoint performance.',
      'Bookings and orders are different populations; no rate divides one by the other.',
      'Handling time shown is what was recorded in this mock; it is not complete administrative effort unless coverage is complete.',
    ],
  };
}
