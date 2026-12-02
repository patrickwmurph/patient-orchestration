import Link from 'next/link';
import { dbStatus } from '@/server/queries';
import { workflowDashboard, type AppointmentRiskRow } from '@/server/workflow-dashboard';
import { SetupError } from '@/components/SetupError';
import { ClickRow } from '@/components/ClickRow';
import { OutstandingTable } from '@/components/OutstandingTable';
import { QUEUE_META } from '@/lib/queues';
import { formatStart } from '@/lib/appointments';
import { simToday } from '@/server/services/sim-clock';
import { requirePage } from '@/server/session';

const n = (v: number | null) => (v === null ? '—' : v);
const focusHref = (focus: string) => `/referrals?focus=${focus}`;
/** Actionable authorization opens its workqueue, where it can be claimed; other buckets are not queue work. */
const authHref = (bucket: string) => (bucket === 'actionable' ? '/queues/authorization?auth=PA%20pending' : focusHref(`pa:${bucket}`));
const Bar = ({ value, max }: { value: number; max: number }) => <span className="bar" aria-hidden style={{ width: `${max ? Math.round((value / max) * 100) : 0}%` }} />;

/** Workflow Dashboard (D21): daily operational workload. Not the leadership performance view. */
export default async function WorkflowDashboard() {
  await requirePage('view.workflowDashboard'); // every role with this dashboard may open its drilldowns
  const s = dbStatus();
  if (!s.ok) return <SetupError error={s.error} />;
  const d = workflowDashboard(s.db);
  const m = d.summary;
  const tiles = [
    { id: 'active', label: 'Referrals with actionable work', value: m.activeReferrals, href: focusHref('work:actionable'), note: `of ${d.inventory} processed referrals` },
    { id: 'urgent', label: 'Urgent clinical reviews awaiting action', value: m.urgentAwaitingReview, href: '/queues/clinical?priority=urgent', note: 'Clinical Review queue' },
    { id: 'authorization', label: 'Referrals actionable for authorization', value: m.authorizationActionable, href: '/queues/authorization', note: 'Authorization & Readiness queue' },
    { id: 'risk', label: 'Appointments at readiness risk', value: m.appointmentsAtRisk, href: '#appointment-risk', note: `within ${d.risk.windowBusinessDays} business days, PA or documents unresolved` },
  ];
  const maxIssue = Math.max(0, ...d.exceptions.map((e) => e.referrals));
  const maxPriority = Math.max(0, ...d.priorities.map((p) => p.total));
  return (
    <>
      <h1>Workflow Dashboard</h1>
      {d.inventory === 0 && <div className="setup">No referrals loaded yet. Go to <Link href="/incoming">Incoming Documents</Link> to load the staged packets.</div>}
      {d.deliveryFailures.length > 0 && (
        <div className="setup" data-testid="delivery-failures">
          EHR delivery failed (IT follow-up) for: {d.deliveryFailures.map((f, i) => <span key={f.id}>{i > 0 && ', '}<Link href={`/referrals/${f.id}?from=dashboard`}>{f.patient}</Link></span>)}
        </div>
      )}
      <div className="cards headline" data-testid="workload-summary">
        {tiles.map((t) => (
          <Link className="card tile" key={t.id} href={t.href} data-tile={t.id}>
            <div className="label">{t.label}</div><div className="stat">{t.value}</div><div className="small">{t.note}</div>
          </Link>
        ))}
      </div>
      <p className="small" data-testid="workload-secondary">
        <Link href={focusHref('work:unassigned')}>Actionable and unassigned: {m.unassignedReferrals}</Link>
        {' · '}<Link href={focusHref('work:waiting')}>Waiting with nothing actionable: {m.waitingReferrals}</Link>
        {' · '}<Link href="/incoming">Packets not yet processed: {m.incomingPackets}</Link>
        {' · '}<Link href="/referrals">Total referral inventory: {d.inventory}</Link>
      </p>

      <h2>Workqueues</h2>
      <table data-testid="dashboard-queues">
        <thead><tr><th>Workqueue</th><th>Responsible role</th><th title="Unique referrals; Incoming Documents counts packets">Referrals / documents</th><th>Urgent</th><th>Expedited</th><th title="No task claimed in that queue">Unassigned</th><th title="Business days from receipt to the operational date">Oldest (business days)</th></tr></thead>
        <tbody>
          {d.queues.map((q) => {
            const meta = QUEUE_META[q.key];
            return (
              <ClickRow key={q.key} data-queue={q.key} href={meta.href}>
                <td><Link href={meta.href}>{meta.name}</Link></td>
                <td className="small">{meta.owner}</td>
                <td data-col="active">{q.active}</td>
                <td className={q.urgent ? 'urgentcount' : undefined}>{n(q.urgent)}</td>
                <td>{n(q.expedited)}</td>
                <td>{q.unassigned ? <Link href={`${meta.href}?assignment=unassigned`}>{q.unassigned}</Link> : n(q.unassigned)}</td>
                <td>{n(q.oldestAge)}</td>
              </ClickRow>
            );
          })}
        </tbody>
      </table>
      <p className="small">Queues overlap: one referral can need work in several, so queue counts do not add up to a referral total.</p>

      <div className="panels">
        <section>
          <h2>Authorization (referrals)</h2>
          <table data-testid="authorization-breakdown">
            <tbody>
              {d.authorization.map((a) => (
                <ClickRow key={a.key} data-bucket={a.key} href={authHref(a.key)}>
                  <td><Link href={authHref(a.key)}>{a.label}</Link>{a.unclaimed !== null && a.referrals > 0 && <div className="small">{a.unclaimed} unclaimed · {a.referrals - a.unclaimed} claimed</div>}</td>
                  <td data-col="count">{a.referrals}</td>
                </ClickRow>
              ))}
            </tbody>
          </table>
          <p className="small">No PA submission is recorded, so preparation and awaiting-decision cannot be separated. Blocked referrals are not in the authorization queue.</p>
        </section>
        <section>
          <h2>Readiness and EHR (referrals)</h2>
          <table data-testid="readiness-breakdown">
            <tbody>
              {d.readiness.map((r) => (
                <ClickRow key={r.key} data-stage={r.key} href={focusHref(`stage:${r.key}`)}>
                  <td><Link href={focusHref(`stage:${r.key}`)}>{r.label}</Link></td>
                  <td data-col="count">{r.referrals}</td>
                </ClickRow>
              ))}
            </tbody>
          </table>
          <p className="small">Four independent statuses, not stages of one count. Administrative readiness excludes clinical clearance; none of these books an appointment.</p>
        </section>
        <section>
          <h2>Open exceptions</h2>
          <table data-testid="exception-breakdown">
            <thead><tr><th>Category</th><th>Referrals</th><th>Holds</th></tr></thead>
            <tbody>
              {d.exceptions.length === 0 && <tr><td colSpan={3} className="small">No open holds.</td></tr>}
              {d.exceptions.map((e) => (
                <ClickRow key={e.key} data-category={e.key} href={focusHref(`issue:${e.key}`)}>
                  <td><Link href={focusHref(`issue:${e.key}`)}>{e.label}</Link><Bar value={e.referrals} max={maxIssue} /></td>
                  <td data-col="referrals">{e.referrals}</td>
                  <td data-col="holds">{e.holds}</td>
                </ClickRow>
              ))}
            </tbody>
          </table>
          <p className="small">A referral can appear in several categories.</p>
        </section>
        <section>
          <h2>Clinical priority (referrals)</h2>
          <table data-testid="priority-breakdown">
            <thead><tr><th>Priority</th><th>All</th><th>Awaiting clinical review</th></tr></thead>
            <tbody>
              {d.priorities.map((p) => (
                <ClickRow key={p.key} data-priority={p.key} href={`/referrals?priority=${p.key}`}>
                  <td><Link href={`/referrals?priority=${p.key}`}>{p.label}</Link><Bar value={p.total} max={maxPriority} /></td>
                  <td data-col="total">{p.total}</td>
                  <td data-col="awaiting">{n(p.awaitingReview)}</td>
                </ClickRow>
              ))}
            </tbody>
          </table>
        </section>
      </div>

      <h2 id="appointment-risk">Upcoming appointments: readiness risk</h2>
      <RiskTable testId="risk-table" rows={d.risk.atRisk} empty={`No appointment within ${d.risk.windowBusinessDays} business days has unresolved required PA or documentation.`} />
      <details className="card" data-testid="other-appointment-blockers">
        <summary>Other upcoming appointments with scheduling blockers ({d.risk.otherBlocked.length}) — not counted as readiness risk</summary>
        <RiskTable testId="other-risk-table" rows={d.risk.otherBlocked} empty="None." />
      </details>
      {d.risk.startPassedStillActive > 0 && <p className="small">{d.risk.startPassedStillActive} appointment(s) with a start time already passed are not listed (no visit-completion data).</p>}

      <h2>Outstanding work and ageing</h2>
      <p className="small">Age is business days from receipt to the operational date {simToday(s.db)}.</p>
      <OutstandingTable rows={d.outstanding} />
    </>
  );
}

function RiskTable({ rows, empty, testId }: { rows: AppointmentRiskRow[]; empty: string; testId: string }) {
  return (
    <table data-testid={testId}>
      <thead><tr><th>Referral</th><th>Procedure</th><th>Epic appointment</th><th>Days until</th><th>Outstanding blockers</th><th>Owner</th><th>Next action</th></tr></thead>
      <tbody>
        {rows.length === 0 && <tr><td colSpan={7} className="small">{empty}</td></tr>}
        {rows.map((r) => (
          <ClickRow key={`${r.referralId}-${r.start}`} data-fixture={r.fixtureKey} href={`/referrals/${r.referralId}?from=dashboard`}>
            <td><Link href={`/referrals/${r.referralId}?from=dashboard`}>{r.patient}</Link> <span className="small">{r.fixtureKey}</span></td>
            <td className="small">{r.procedure}</td>
            <td>{formatStart(r.start)}</td>
            <td className="small">{r.calendarDays === 0 ? 'today' : `${r.calendarDays} calendar`} ({r.businessDays} business)</td>
            <td className="small">{r.blockers.join(' · ')}</td>
            <td className="small">{r.owner}</td>
            <td className="small">{r.nextAction}{r.moreActions > 0 && <span className="muted"> (+{r.moreActions} more)</span>}</td>
          </ClickRow>
        ))}
      </tbody>
    </table>
  );
}
