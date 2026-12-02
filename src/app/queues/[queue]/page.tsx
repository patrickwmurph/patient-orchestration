import { notFound } from 'next/navigation';
import { dbStatus } from '@/server/queries';
import { queueRows } from '@/server/queue-view';
import { SetupError } from '@/components/SetupError';
import { QueueHeader } from '@/components/QueueHeader';
import { ReferralQueue } from '@/components/ReferralQueue';
import { QUEUE_LABEL } from '@/lib/labels';
import { QUEUE_HELP } from '@/lib/queues';
import { requirePage } from '@/server/session';

export default async function Queue({ params, searchParams }: { params: Promise<{ queue: string }>; searchParams: Promise<{ priority?: string; assignment?: string; auth?: string }> }) {
  const actor = await requirePage('view.operations');
  const sp = await searchParams;
  const { queue } = await params;
  if (!QUEUE_LABEL[queue]) notFound();
  const kind = queue as 'intake' | 'clinical' | 'authorization';
  const s = dbStatus();
  if (!s.ok) return <SetupError error={s.error} />;
  const rows = queueRows(s.db, kind);
  return (
    <>
      <QueueHeader title={`${QUEUE_LABEL[kind]} (${rows.length} referral${rows.length === 1 ? '' : 's'})`} help={QUEUE_HELP[kind]} />
      <ReferralQueue key={`${kind}|${sp.priority}|${sp.assignment}|${sp.auth}`} kind={kind} rows={rows} role={actor.role} initialFilters={{ priority: sp.priority ?? '', assignment: sp.assignment ?? '', auth: sp.auth ?? '' }} />
    </>
  );
}
