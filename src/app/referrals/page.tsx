import { dbStatus } from '@/server/queries';
import { queueRows } from '@/server/queue-view';
import { SetupError } from '@/components/SetupError';
import { QueueHeader } from '@/components/QueueHeader';
import { ReferralQueue } from '@/components/ReferralQueue';
import { QUEUE_HELP } from '@/lib/queues';
import { requirePage } from '@/server/session';

export default async function AllReferrals({ searchParams }: { searchParams: Promise<{ q?: string; priority?: string; scheduling?: string; focus?: string }> }) {
  const actor = await requirePage('view.operations');
  const s = dbStatus();
  if (!s.ok) return <SetupError error={s.error} />;
  const sp = await searchParams;
  const rows = queueRows(s.db, 'referrals');
  return (
    <>
      <QueueHeader title={`All Referrals (${rows.length})`} help={QUEUE_HELP.referrals} />
      <ReferralQueue
        key={`${sp.q}|${sp.priority}|${sp.scheduling}|${sp.focus}`}
        kind="referrals"
        rows={rows}
        role={actor.role}
        initialFilters={{ q: sp.q ?? '', priority: sp.priority ?? '', ready: sp.scheduling === 'eligible' ? 'eligible' : '', focus: sp.focus ?? '' }}
      />
    </>
  );
}
