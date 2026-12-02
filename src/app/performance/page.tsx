import Link from 'next/link';
import { requirePage } from '@/server/session';
import { dbStatus } from '@/server/queries';
import { performanceDashboard, type PerformanceModel } from '@/server/performance';
import { SetupError } from '@/components/SetupError';
import { KpiCard } from '@/components/performance/KpiCard';
import { TrendChart } from '@/components/performance/TrendChart';
import { AppointmentTable } from '@/components/performance/AppointmentTable';
import { ImpactCalculator } from '@/components/performance/ImpactCalculator';
import { formatStart } from '@/lib/appointments';
import { formatValue, KPI_IDS, METHOD_LABEL, SCOPE_LABEL, SMALL_SAMPLE } from '@/lib/benchmarks';
import { PERIOD_LABEL, type PeriodKind } from '@/lib/performance-period';
import type { ImpactInputs } from '@/lib/impact';

const pct = (v: number | null) => (v === null ? '—' : `${Math.round(v * 100)}%`);
const dash = (v: number | null) => (v === null ? '—' : v);
const Bar = ({ value, max }: { value: number; max: number }) => <span className="bar" aria-hidden style={{ width: `${max ? (value / max) * 100 : 0}%` }} />;

function impactDefaults(m: PerformanceModel): { defaults: ImpactInputs; note: string } {
  const h = m.cards.handling_time.benchmark;
  const d = m.cards.disruption_rate.benchmark;
  const s = (v: number | null | undefined, scale = 1) => (v === null || v === undefined ? '' : String(Math.round(v * scale * 1000) / 1000));
  const illustrative = [h, d].some((b) => b?.method === 'illustrative_profile');
  const note = h || d
    ? `Handling and disruption values default to the configured benchmarks${illustrative ? ' (illustrative assumptions)' : ''}${h?.scope ? `; handling scope: ${SCOPE_LABEL[h.scope].toLowerCase()}` : ''}. Volumes are entered here.`
    : 'No benchmarks are configured. Enter your own assumptions.';
  return {
    note,
    defaults: { monthlyOrders: '', monthlyBookings: '', baselineMinutes: s(h?.baselineValue), projectedMinutes: s(h?.targetValue), baselineRatePct: s(d?.baselineValue, 100), projectedRatePct: s(d?.targetValue, 100) },
  };
}

/** Operational Performance Dashboard (D23): read-only leadership view. No links into operational screens. */
export default async function Performance({ searchParams }: { searchParams: Promise<{ period?: string; start?: string; end?: string; threshold?: string }> }) {
  await requirePage('view.performanceDashboard');
  const s = dbStatus();
  if (!s.ok) return <SetupError error={s.error} />;
  const sp = await searchParams;
  const m = performanceDashboard(s.db, sp);
  const { cards, selection, handling, risk, workload, backlog, bottlenecks } = m;
  const period = selection.period;
  const complete = cards.handling_time.benchmark?.scope === 'complete_handling';
  const impact = impactDefaults(m);
  const maxAge = Math.max(0, ...backlog.distribution.map((b) => b.count));
  const maxAdmin = Math.max(0, ...bottlenecks.administrative.map((b) => b.referrals));
  const maxAuth = Math.max(0, ...bottlenecks.authorization.map((b) => b.referrals));
  const maxActivity = Math.max(0, ...handling.byActivity.map((b) => b.minutes));

  return (
    <div data-testid="performance-dashboard">
      <div className="row spread">
        <h1>Operational Performance Dashboard</h1>
        <Link className="btn secondary" href="/performance/settings" data-testid="configure-link">Configure baselines and targets</Link>
      </div>

      <form className="filters" method="get" data-testid="period-form">
        <label>Reporting period{' '}
          <select name="period" defaultValue={selection.kind} key={selection.kind} data-testid="period-select">
            {(Object.keys(PERIOD_LABEL) as PeriodKind[]).map((k) => <option key={k} value={k}>{PERIOD_LABEL[k]}</option>)}
          </select>
        </label>
        <label>From <input type="date" name="start" defaultValue={selection.kind === 'custom' ? period.start : ''} data-testid="period-from" /></label>
        <label>to <input type="date" name="end" defaultValue={selection.kind === 'custom' ? period.end : ''} data-testid="period-to" /></label>
        <label title="Backlog comparison threshold. Not an SLA.">Aging threshold <input type="number" name="threshold" min={0} max={365} defaultValue={m.threshold} style={{ width: 70 }} data-testid="threshold" /> business days</label>
        <button className="btn" type="submit" data-testid="period-apply">Apply</button>
      </form>
      {selection.error && <div className="setup" role="alert">{selection.error}</div>}
      <p className="context" data-testid="reporting-context">
        <strong>Reporting period: {period.start} to {period.end}</strong> ({PERIOD_LABEL[selection.kind].toLowerCase()}{period.end >= m.time.today ? ', not yet complete' : ''}) · Operational date (simulated): {m.time.today} · Observed values are mock data from synthetic referrals, not Northpoint performance.
      </p>

      <h2>Primary business measures <span className="tag">Reporting period</span></h2>
      {!m.benchmarkConfigured && <p className="small" data-testid="no-benchmarks">No baselines or targets are configured, so no comparison is shown.</p>}
      <div className="primary" data-testid="primary-kpis">
        <KpiCard
          kpi={cards.readiness_time}
          measure="Median, receipt to first administrative readiness"
          definition="Business days (Monday–Friday) from original order receipt to first administrative readiness, for orders first reaching it in the period. Identity, coverage, required documentation and PA when required. Clinical clearance is excluded. Lower is better. The target is a median aspiration, not a per-order SLA."
        >
          <p className="small" data-testid="readiness-n">{m.readiness.included} order(s) included{m.readiness.excluded ? `, ${m.readiness.excluded} excluded (no usable receipt date)` : ''}.</p>
        </KpiCard>
        <KpiCard
          kpi={cards.handling_time}
          measure="Average recorded administrative time per measured order"
          definition="Administrative work only, for orders first administratively ready in the period; clinical review and IT work are excluded. Orders without recorded time are left out of the average and reduce coverage. Elapsed waiting is never counted. Lower is better."
        >
          <p className="small" data-testid="handling-coverage">
            Measured {handling.total.measured} of {handling.eligible} eligible order(s) (coverage {pct(handling.total.coverage)}).<br />
            Application activity only: <strong>{formatValue('handling_time', handling.application.average)}</strong> ({handling.application.measured} of {handling.eligible} measured).
          </p>
          <p className="caveat" data-testid="handling-caveat">
            Not complete handling time: only workspace activity and external work staff typed in is recorded.
            {complete && ` The benchmark is a complete-handling estimate, so no change or progress is calculated.`}
            {handling.comparedMeasure === 'measuredApplication' && ' The comparison below uses application activity only.'}
          </p>
        </KpiCard>
        <KpiCard
          kpi={cards.disruption_rate}
          provisional={m.disruption.bookings > 0 && m.disruption.provisional}
          measure="Qualifying late disruptions ÷ booked appointments"
          definition="Booked appointments (by original scheduled date in the period, each counted once) cancelled or rescheduled within two business days of the scheduled time with the source reason PA unresolved or required documents unresolved. Appointments only at risk are not counted. Lower is better."
        >
          <p className="small" data-testid="disruption-counts">
            {m.disruption.qualifying} qualifying of {m.disruption.bookings} booked appointment(s).
            {m.disruption.bookings > 0 && m.disruption.provisional && ' Bookings in this period can still be added or changed.'}
          </p>
        </KpiCard>
      </div>
      <details className="card" data-testid="kpi-records">
        <summary>Records behind these three measures (read-only)</summary>
        <h3>Orders first administratively ready in the period</h3>
        <table>
          <thead><tr><th>Referral</th><th>Received</th><th>First ready</th><th>Business days</th><th>Application min</th><th>External min</th><th>Total recorded min</th></tr></thead>
          <tbody>
            {m.readiness.orders.length === 0 && <tr><td colSpan={7} className="small">None in this period.</td></tr>}
            {m.readiness.orders.map((o) => {
              const h = handling.orders.find((x) => x.ref === o.ref);
              return (
                <tr key={o.ref}><td>{o.ref}</td><td>{o.received ?? '—'}</td><td>{formatStart(o.firstReady.slice(0, 16))}</td><td>{o.businessDays ?? o.excludedReason}</td>
                  <td>{h?.measured ? h.applicationMinutes : 'not measured'}</td><td>{h?.measured ? h.manualMinutes : '—'}</td><td>{h?.measured ? h.totalMinutes : '—'}</td></tr>
              );
            })}
          </tbody>
        </table>
        <h3>Booked appointments in the period</h3>
        <table>
          <thead><tr><th>Referral</th><th>Original date</th><th>Current date</th><th>Status</th><th>Qualifying late disruption</th></tr></thead>
          <tbody>
            {m.disruption.detail.length === 0 && <tr><td colSpan={5} className="small">None in this period.</td></tr>}
            {m.disruption.detail.map((d) => (
              <tr key={d.key}><td>{d.ref}</td><td>{formatStart(d.originalStart)}</td><td>{formatStart(d.currentStart)}</td><td>{d.status}</td><td>{d.qualifies ? 'Yes' : 'No'}</td></tr>
            ))}
          </tbody>
        </table>
      </details>

      <h2>Historical trends <span className="tag">Reporting period · {m.trends.granularity}</span></h2>
      <div className="panels" data-testid="trends">
        {KPI_IDS.map((k) => <TrendChart key={k} kpi={k} points={m.trends.series[k]} benchmark={cards[k].benchmark} notComparable={k === 'handling_time' && complete} />)}
      </div>
      <p className="small">Each point applies the same definition to that interval alone, so points need not average to the period value. Reference lines use the benchmark version in force today.{handling.comparedMeasure === 'measuredApplication' ? ' Handling trend: application activity only.' : ' Handling trend: total recorded time.'} Handling points count only time recorded by the end of each interval.</p>

      <h2>Upcoming appointment readiness risk <span className="tag now">Current · {m.time.today}</span></h2>
      <p className="small">Not affected by the reporting period. Risk is a warning, not a disruption that happened. Confirmed late disruptions in the reporting period: <strong data-testid="confirmed-disruptions">{m.disruption.qualifying}</strong>.</p>
      <div className="cards" data-testid="risk-summary">
        <div className="card"><div className="label">Active upcoming appointments</div><div className="stat" data-risk="upcoming">{risk.upcoming}</div></div>
        <div className="card"><div className="label">Within {risk.windowBusinessDays} business days</div><div className="stat" data-risk="within">{risk.withinWindow}</div></div>
        <div className={`card${risk.atRisk ? ' alert' : ''}`}><div className="label">At risk: within window, PA or documents unresolved</div><div className="stat" data-risk="atRisk">{risk.atRisk}</div></div>
        <div className="card"><div className="label">Required PA pending or denied</div><div className="stat" data-risk="pa">{risk.pendingPa}</div><div className="small">{risk.pendingPaWithin} within window</div></div>
        <div className="card"><div className="label">Required documentation unresolved</div><div className="stat" data-risk="docs">{risk.unresolvedDocs}</div><div className="small">{risk.unresolvedDocsWithin} within window</div></div>
      </div>
      <details open={risk.atRisk > 0}>
        <summary>Upcoming appointments ({risk.appointments.length}), read-only</summary>
        <AppointmentTable rows={risk.appointments} />
      </details>
      {risk.startPassed > 0 && <p className="small">{risk.startPassed} appointment(s) whose start has passed are not listed (no visit-completion data).</p>}

      <h2>Operational workload and bottlenecks <span className="tag now">Current · {m.time.today}</span></h2>
      <div className="cards" data-testid="workload-summary">
        <div className="card"><div className="label">Incoming packets awaiting processing</div><div className="stat" data-work="incoming">{workload.incoming}</div></div>
        <div className="card"><div className="label">Processed referral inventory</div><div className="stat" data-work="inventory">{workload.inventory}</div></div>
        <div className="card"><div className="label">Unique referrals with outstanding work</div><div className="stat" data-work="outstanding">{workload.outstanding}</div></div>
        <div className="card"><div className="label">Unassigned</div><div className="stat" data-work="unassigned">{workload.unassignedReferrals} <span className="small">referrals</span></div><div className="small">{workload.unassignedTasks} actionable tasks unclaimed</div></div>
        <div className="card"><div className="label">Oldest outstanding referral</div><div className="stat">{dash(workload.oldestAge)} <span className="small">business days</span></div></div>
      </div>
      <div className="panels">
        <section>
          <h3>Workqueue load</h3>
          <table data-testid="queue-load">
            <thead><tr><th>Queue</th><th>Referrals</th><th title="No task claimed in this queue">Unassigned referrals</th><th>Oldest (business days)</th></tr></thead>
            <tbody>
              {workload.queues.map((q) => (
                <tr key={q.key} data-queue={q.key}><td>{q.key === 'authorization' ? `${q.label} (actionable authorization)` : q.label}</td><td>{q.referrals}</td><td>{q.unassigned}</td><td>{dash(q.oldest)}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="small">One referral can be in several queues, so rows do not add up to the {workload.outstanding} unique referrals.</p>
        </section>
        <section>
          <h3>Administrative obstacles</h3>
          <table data-testid="bottleneck-admin">
            <thead><tr><th>Open exception</th><th>Referrals</th><th>Holds</th></tr></thead>
            <tbody>
              {bottlenecks.administrative.map((b) => (
                <tr key={b.label}><td>{b.label}<Bar value={b.referrals} max={maxAdmin} /></td><td>{b.referrals}</td><td>{b.holds}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="small">A referral can have several.</p>
        </section>
        <section>
          <h3>Authorization flow</h3>
          <table data-testid="bottleneck-auth">
            <thead><tr><th>State</th><th>Referrals</th></tr></thead>
            <tbody>
              {bottlenecks.authorization.map((b) => <tr key={b.label}><td>{b.label}<Bar value={b.referrals} max={maxAuth} /></td><td>{b.referrals}</td></tr>)}
            </tbody>
          </table>
          <p className="small">No PA submission is recorded, so preparation and awaiting-decision are one count.</p>
        </section>
        <section>
          <h3>Clinical review workload (not administrative readiness)</h3>
          <table data-testid="bottleneck-clinical">
            <thead><tr><th>Measure</th><th>Referrals</th></tr></thead>
            <tbody>
              <tr><td>In the Clinical Review queue</td><td>{bottlenecks.clinical.queue}</td></tr>
              <tr><td>Clinical review pending</td><td>{bottlenecks.clinical.pending.referrals}</td></tr>
              <tr><td>Clinical hold</td><td>{bottlenecks.clinical.held.referrals}</td></tr>
            </tbody>
          </table>
        </section>
        <section>
          <h3>Recorded administrative time by activity <span className="tag">Reporting period</span></h3>
          <table data-testid="handling-activity">
            <thead><tr><th>Activity</th><th>Minutes</th><th title="Workspace sessions or manual entries">Sessions / entries</th><th>Referrals</th></tr></thead>
            <tbody>
              {handling.byActivity.length === 0 && <tr><td colSpan={4} className="small">No administrative time recorded in this period.</td></tr>}
              {handling.byActivity.map((a) => <tr key={a.label}><td>{a.label}<Bar value={a.minutes} max={maxActivity} /></td><td>{a.minutes}</td><td>{a.sessions}</td><td>{a.orders}</td></tr>)}
            </tbody>
          </table>
          <p className="small">All orders with recorded time, not only the readiness cohort.</p>
        </section>
      </div>
      <details className="card" data-testid="workload-records">
        <summary>Referrals with outstanding work ({workload.outstanding}), read-only</summary>
        <table>
          <thead><tr><th>Referral</th><th>Procedure</th><th>Priority</th><th>Age (business days)</th><th>Actionable in</th><th>Actionable tasks (unclaimed)</th><th>Open blockers</th></tr></thead>
          <tbody>
            {workload.rows.map((r) => (
              <tr key={r.ref}><td>{r.ref}<div className="small">{r.packetId}</div></td><td className="small">{r.procedure}</td><td>{r.priority}</td><td>{dash(r.age)}</td><td className="small">{r.queues}</td><td>{r.tasks} ({r.unassignedTasks})</td><td className="small">{r.blockers.join(' · ') || '—'}</td></tr>
            ))}
          </tbody>
        </table>
      </details>

      <h3>Administrative backlog aging <span className="tag now">Current · {m.time.today}</span></h3>
      <p className="small">Orders not yet administratively ready (including unprocessed packets), aged from receipt. Reported separately from the completed-order readiness median.</p>
      <div className="panels">
        <div className="cards" data-testid="backlog-summary">
          <div className="card"><div className="label">Awaiting administrative readiness</div><div className="stat" data-backlog="count">{backlog.count}</div><div className="small">{backlog.notYetProcessed} unprocessed · {backlog.readinessLost} lost readiness</div></div>
          <div className="card"><div className="label">Median unresolved age</div><div className="stat" data-backlog="median">{dash(backlog.median)}</div><div className="small">business days</div></div>
          <div className="card"><div className="label">Oldest unresolved</div><div className="stat" data-backlog="oldest">{dash(backlog.oldest)}</div><div className="small">business days</div></div>
          <div className="card"><div className="label">Older than {m.threshold} business days</div><div className="stat" data-backlog="exceeding">{backlog.exceeding}</div><div className="small">comparison threshold, not an SLA</div></div>
        </div>
        <table data-testid="aging-distribution">
          <thead><tr><th>Age (business days)</th><th>Orders</th></tr></thead>
          <tbody>
            {backlog.distribution.map((b) => <tr key={b.label}><td>{b.label}<Bar value={b.count} max={maxAge} /></td><td>{b.count}</td></tr>)}
            {backlog.ageUnavailable > 0 && <tr><td>Receipt date unavailable</td><td>{backlog.ageUnavailable}</td></tr>}
          </tbody>
        </table>
      </div>
      <details className="card" data-testid="backlog-records">
        <summary>Backlog orders ({backlog.count}), read-only</summary>
        <table>
          <thead><tr><th>Referral</th><th>Received</th><th>Age (business days)</th><th>State</th><th>Administrative blockers</th></tr></thead>
          <tbody>
            {backlog.items.map((i) => (
              <tr key={i.ref} data-fixture={i.ref}><td>{i.ref}<div className="small">{i.packetId}</div></td><td>{i.received ?? '—'}</td><td>{dash(i.age)}{i.age !== null && i.age > m.threshold && <> <span className="badge warn">over threshold</span></>}</td><td>{i.state}</td><td className="small">{i.blockers.join(' · ')}</td></tr>
            ))}
          </tbody>
        </table>
      </details>

      <h2>Projected operational impact <span className="tag scenario">Scenario modeling, not measured</span></h2>
      <div className="card scenario">
        <ImpactCalculator key={JSON.stringify(impact.defaults)} defaults={impact.defaults} defaultsNote={impact.note} />
      </div>

      <details className="card" data-testid="data-quality">
        <summary>Data quality and measurement notes</summary>
        <ul className="small">
          <li>Reporting period {period.start} to {period.end}; operational date {m.time.today}; rules are evaluated as of the fixed policy date {m.time.policyDate}.</li>
          <li>Eligible records: readiness {m.readiness.included} order(s) ({m.readiness.excluded} excluded); handling {handling.eligible} order(s), coverage {pct(handling.total.coverage)} total and {pct(handling.application.coverage)} application; disruption {m.disruption.bookings} booking(s), {m.disruption.dataQualityFlags} data-quality flag(s).</li>
          <li>Unavailable now: {KPI_IDS.filter((k) => cards[k].value === null).map((k) => `${k.replace(/_/g, ' ')} (${cards[k].unavailableReason})`).join('; ') || 'none of the primary measures'}.</li>
          <li>Readiness lost {m.readiness.lost} time(s) and restored {m.readiness.restored} time(s) in the period; first readiness is counted once.</li>
          <li>Recorded time excluded from handling: clinical {handling.excluded.clinicalMinutes} min, IT {handling.excluded.itMinutes} min (readiness cohort).</li>
          <li>Business days are Monday–Friday in Northpoint local time. Fewer than {SMALL_SAMPLE} records is labeled a small sample.</li>
          <li>The synthetic referrals demonstrate workflow behavior. They are not a statistical sample, and their exception mix is not extrapolated to Northpoint volumes.</li>
          {KPI_IDS.map((k) => cards[k].benchmark?.method && <li key={k}>{k.replace(/_/g, ' ')} baseline: {METHOD_LABEL[cards[k].benchmark!.method!]}. {cards[k].benchmark!.source}</li>)}
        </ul>
      </details>
    </div>
  );
}
