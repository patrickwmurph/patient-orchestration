import Link from 'next/link';
import { dbStatus, queueOverview } from '@/server/queries';
import { SetupError } from '@/components/SetupError';
import { ClickRow } from '@/components/ClickRow';
import { QUEUE_HELP, QUEUE_META } from '@/lib/queues';
import { requirePage } from '@/server/session';
import { can } from '@/lib/permissions';

export default async function Workqueues() {
  const actor = await requirePage('view.operations');
  const s = dbStatus();
  if (!s.ok) return <SetupError error={s.error} />;
  const { queues, schedulingEligible } = queueOverview(s.db);
  const n = (v: number | null) => (v === null ? '—' : v);
  return (
    <>
      <h1>Workqueues</h1>
      {can(actor.role, 'view.workflowDashboard') && <p className="small">Workload counts, assignment and ageing are summarised on the <Link href="/">Workflow Dashboard</Link>.</p>}
      <table data-testid="queue-overview">
        <thead>
          <tr>
            <th>Workqueue</th><th>Purpose</th><th>Owner</th>
            <th title="Unique referrals with actionable work (Incoming Documents counts packets). A referral can be in more than one queue.">Active ⓘ</th>
            <th>Urgent</th>
          </tr>
        </thead>
        <tbody>
          {queues.map((q) => {
            const meta = QUEUE_META[q.key];
            return (
              <ClickRow key={q.key} data-queue={q.key} href={meta.href}>
                <td><Link href={meta.href}><strong>{meta.name}</strong></Link></td>
                <td className="small" title={QUEUE_HELP[q.key]}>{meta.purpose} ⓘ</td>
                <td className="small">{meta.owner}</td>
                <td className="stat" data-testid={`active-${q.key}`}>{q.active}</td>
                <td className={q.urgent ? 'urgentcount' : undefined}>{n(q.urgent)}</td>
              </ClickRow>
            );
          })}
        </tbody>
      </table>
      <p>
        <Link href="/referrals?scheduling=eligible" data-testid="scheduling-eligible-link" title="A filter on All Referrals, not a queue. Ready referrals are handed off to Epic; nothing is booked here.">
          Ready to Schedule referrals: {schedulingEligible}
        </Link>
      </p>
    </>
  );
}
