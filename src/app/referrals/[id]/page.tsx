import Link from 'next/link';
import { notFound } from 'next/navigation';
import { QUEUE_LABEL } from '@/lib/labels';
import { dbStatus } from '@/server/queries';
import { SetupError } from '@/components/SetupError';
import { requirePage } from '@/server/session';
import { can } from '@/lib/permissions';
import { workbenchView } from '@/server/workbench-view';
import { Workbench } from '@/components/Workbench';

export default async function ReferralPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ task?: string; from?: string }> }) {
  const actor = await requirePage('view.operations');
  const { id } = await params;
  const { task, from } = await searchParams;
  const s = dbStatus();
  if (!s.ok) return <SetupError error={s.error} />;
  const view = workbenchView(s.db, id, actor.role, task ?? null);
  if (!view) notFound();
  const origin = from === 'dashboard' && can(actor.role, 'view.workflowDashboard') ? { href: '/', name: 'Workflow Dashboard' } : from === 'referrals' ? { href: '/referrals', name: 'All Referrals' } : from && QUEUE_LABEL[from] ? { href: `/queues/${from}`, name: QUEUE_LABEL[from] } : { href: '/queues', name: 'Workqueues' };
  return (
    <>
      <div className="small" style={{ marginBottom: 6 }}><Link href={origin.href} data-testid="back-link">← Back to {origin.name}</Link></div>
      <Workbench key={view.referral.id} {...view} />
    </>
  );
}
