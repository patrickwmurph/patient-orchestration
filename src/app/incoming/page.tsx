import Link from 'next/link';
import { businessDaysBetween, dbStatus, incomingPackets } from '@/server/queries';
import { simToday } from '@/server/services/sim-clock';
import { config } from '@/server/config';
import { SetupError } from '@/components/SetupError';
import { ActionButton } from '@/components/ActionButton';
import { IncomingTable } from '@/components/IncomingTable';
import { QueueHeader } from '@/components/QueueHeader';
import { requirePage } from '@/server/session';
import { can } from '@/lib/permissions';
import { QUEUE_HELP } from '@/lib/queues';

export default async function Incoming() {
  const actor = await requirePage('view.operations');
  const s = dbStatus();
  if (!s.ok) return <SetupError error={s.error} />;
  const { rows, active, processed, setupErrors, expected } = incomingPackets(s.db);
  const technical = can(actor.role, 'view.technical');
  return (
    <>
      <QueueHeader title={`Incoming Documents (${active.length} waiting)`} help={QUEUE_HELP.incoming} />
      {(setupErrors.length > 0 || rows.length !== expected) && (
        <div className="setup" data-testid="fixture-errors"><strong>Fixture setup errors:</strong><ul>{setupErrors.map((e) => <li key={e}>{e}</li>)}{rows.length !== expected && <li>{rows.length} of {expected} packets staged. Run <code>npm run db:stage</code>.</li>}</ul></div>
      )}
      <div className="row" style={{ marginBottom: 8 }}>
        {active.length > 0 && <ActionButton url="/api/packets/load-all" label={`Process remaining (${active.length})`} testId="load-all" />}
      </div>
      <IncomingTable
        rows={active.map((r) => ({
          id: r.id,
          fixtureKey: r.fixture_key,
          receivedAt: r.received_at,
          age: r.received_at ? businessDaysBetween(r.received_at, simToday(s.db)) : null,
          status: r.status,
          technical: technical ? { pdf: r.pdf_path.split('/').pop()!, manifest: r.json_path.split('/').pop()!, pdfHash: r.pdf_hash, jsonHash: r.json_hash, error: r.last_error } : null,
        }))}
      />
      <details className="card" data-testid="processed-packets" style={{ marginTop: 12 }}>
        <summary>Already processed ({processed.length}) — history, not active work</summary>
        <table><tbody>{processed.map((r) => (
          <tr key={r.id}><td>{r.fixture_key}</td><td className="small">processed {r.loaded_at}</td><td>{r.referral_id && <Link href={`/referrals/${r.referral_id}`}>Open referral</Link>}</td></tr>
        ))}</tbody></table>
      </details>
    </>
  );
}
