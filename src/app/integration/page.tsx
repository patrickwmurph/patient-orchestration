import Link from 'next/link';
import { dbStatus, integrationLog } from '@/server/queries';
import { queueRows } from '@/server/queue-view';
import { SetupError } from '@/components/SetupError';
import { ActionButton } from '@/components/ActionButton';
import { Badge } from '@/components/Badge';
import { getFault } from '@/server/epic/receiver';
import { requirePage } from '@/server/session';
import { InboundSimulator } from '@/components/InboundSimulator';
import { transmittedReferrals } from '@/server/epic/inbound';
import { clockHistory, simNow } from '@/server/services/sim-clock';
import { SimClockControl } from '@/components/SimClockControl';
import { REASON_LABEL, formatStart } from '@/lib/appointments';

type OutboundCategory = 'referral' | 'readiness' | 'hold';
const OUTBOUND_LABEL: Record<OutboundCategory, string> = { referral: 'Referral (initial EHR work item)', readiness: 'Authorization / readiness update', hold: 'Hold update' };
/** Display grouping only; event types, keys and behavior are unchanged. A hold release restores readiness. */
function outboundCategory(e: Record<string, string | null>): OutboundCategory {
  if (e.event_type === 'initial') return 'referral';
  if (e.event_type === 'auth_approved') return 'readiness';
  return (JSON.parse(String(e.payload_json)) as { hold_action: string | null }).hold_action === 'release' ? 'readiness' : 'hold';
}

export default async function Integration() {
  await requirePage('view.technical');
  const s = dbStatus();
  if (!s.ok) return <SetupError error={s.error} />;
  const log = integrationLog(s.db);
  return (
    <>
      <h1>IT Integration Hub — mock Epic interface (outbound and inbound)</h1>
      <p className="small">Not an operational queue. IT owns delivery failures; the authorization team keeps outstanding PA work. The worker auto-sends eligible events every few seconds; dispatched payloads are immutable.</p>
      <div className="card row">
        <ActionButton url="/api/epic/run" label="Run outbox worker now" testId="epic-run" />
        <span className="small">Fault injection (armed: <strong data-testid="fault-state">{getFault()}</strong>):</span>
        <ActionButton url="/api/epic/fault" body={{ fault: 'fail_next' }} label="Fail next delivery" className="btn secondary" testId="fault-fail" />
        <ActionButton url="/api/epic/fault" body={{ fault: 'timeout_after_accept_next' }} label="Timeout after accept (next)" className="btn secondary" testId="fault-timeout" />
        <ActionButton url="/api/epic/fault" body={{ fault: 'none' }} label="Clear fault" className="btn secondary" />
      </div>
      <SimClockControl now={simNow(s.db)} history={clockHistory(s.db)} />
      <p className="small" data-testid="epic-stats">
        Outbound events — acknowledged {log.events.filter((e) => e.status === 'acknowledged').length} · failed {log.events.filter((e) => e.status === 'failed').length} · held {log.events.filter((e) => e.status === 'held').length} · queued {log.events.filter((e) => e.status === 'queued').length} · failed delivery attempts {log.attempts.filter((a) => a.outcome === 'error' || a.outcome === 'timeout').length}
      </p>
      <h2>Referral readiness and transmission</h2>
      <table data-testid="epic-readiness">
        <thead><tr><th>Referral</th><th>Authorization</th><th>Ready to Schedule</th><th>EHR transmission</th><th title="What the most recent accepted message told the receiver">Receiver last told ⓘ</th></tr></thead>
        <tbody>
          {queueRows(s.db, 'referrals').map((r) => {
            const last = log.receipts.map((x) => JSON.parse(x.received_payload) as { referral_id: string; scheduling_hold: boolean }).find((x) => x.referral_id === r.id);
            return (
              <tr key={r.id} data-fixture={r.fixtureKey}>
                <td><Link href={`/referrals/${r.id}`}>{r.patient}</Link> <span className="small">{r.fixtureKey}</span></td>
                <td className="small">{r.authorization.label}</td>
                <td>{r.ready ? 'Yes' : 'No'}</td>
                <td className="small">{r.ehrStatus}</td>
                <td className="small">{last ? (last.scheduling_hold ? 'Hold scheduling' : 'May schedule') : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <h2>Outbound messages (Northpoint → Epic) — outbox events</h2>
      <table data-testid="epic-events">
        <thead><tr><th>Created</th><th>Referral</th><th>Category</th><th>Type</th><th>Key</th><th>Status</th><th>External ID</th><th>Last error</th><th></th></tr></thead>
        <tbody>
          {log.events.map((e) => (
            <tr key={String(e.id)} data-category={outboundCategory(e)}>
              <td className="small">{e.created_at}</td>
              <td><Link href={`/referrals/${e.referral_id}`}>{e.fixture_key}</Link></td>
              <td className="small">{OUTBOUND_LABEL[outboundCategory(e)]}</td>
              <td>{e.event_type}</td>
              <td className="small">{e.idempotency_key}</td>
              <td><Badge v={String(e.status)} /></td>
              <td>{e.external_id ?? '—'}</td>
              <td className="err">{e.last_error}</td>
              <td>{e.status === 'failed' && <ActionButton url={`/api/epic/retry/${e.id}`} label="Manual retry" testId="epic-retry" />}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Delivery attempts</h2>
      <table><thead><tr><th>Started</th><th>Event</th><th>#</th><th>Outcome</th><th>Error</th></tr></thead>
        <tbody>{log.attempts.map((a) => <tr key={String(a.id)}><td className="small">{a.started_at}</td><td className="small">{String(a.event_id).slice(0, 8)}</td><td>{a.attempt_no}</td><td>{a.outcome ?? 'in flight'}</td><td className="small">{a.error}</td></tr>)}</tbody>
      </table>
      <h2>Receiver records (mock Epic work items, deduplicated by key)</h2>
      <table><thead><tr><th>Received</th><th>Key</th><th>External ID</th><th>Scheduling hold</th><th>ACK</th></tr></thead>
        <tbody>{log.receipts.map((r) => { const p = JSON.parse(r.received_payload); return <tr key={r.idempotency_key}><td className="small">{r.received_at}</td><td className="small">{r.idempotency_key}</td><td>{r.external_id}</td><td>{String(p.receiver_work_item.scheduling_hold)}</td><td className="small"><pre>{r.ack_message.split('\r').join('\n')}</pre></td></tr>; })}</tbody>
      </table>
      <h2>Inbound messages (Epic → Northpoint) — appointment scheduling events <span className="mocktag">simulated</span></h2>
      <p className="small">Epic is the simulated downstream scheduling system. An inbound appointment is visibility only: it never establishes readiness, authorization, clearance, identity or coverage, and it does not trigger reevaluation or outbound messages.</p>
      <InboundSimulator
        simulationDate={simNow(s.db).slice(0, 10)}
        referrals={transmittedReferrals(s.db).map((r) => ({ referralId: r.referralId, fixtureKey: r.fixtureKey, patient: r.patient, externalOrderId: r.externalOrderId, appointments: r.appointments.map((a) => ({ id: a.id, external_appointment_id: a.external_appointment_id, status: a.status, scheduled_start: a.scheduled_start })) }))}
      />
      <h3>Inbound message log</h3>
      <table data-testid="inbound-messages">
        <thead><tr><th>Received</th><th>Control ID</th><th>Type</th><th>Referral</th><th>Appointment</th><th>Correlation</th><th>Outcome</th><th>ACK</th><th>Error</th><th>Message</th></tr></thead>
        <tbody>
          {log.inbound.length === 0 && <tr><td colSpan={10} className="small">No inbound messages yet.</td></tr>}
          {log.inbound.map((m) => (
            <tr key={String(m.id)} data-status={m.status} data-control={m.message_control_id ?? ''}>
              <td className="small">{m.received_at}<div className="muted">event {m.source_event_at ?? '—'} · sim {m.sim_date}</div></td>
              <td className="small">{m.message_control_id ?? '—'}</td>
              <td className="small">{m.message_type ?? '—'}{m.event_type ? ` (${m.event_type})` : ''}</td>
              <td>{m.referral_id ? <Link href={`/referrals/${m.referral_id}`}>{m.fixture_key}</Link> : <span className="muted">unmatched</span>}</td>
              <td className="small">{m.external_appointment_id ?? '—'}</td>
              <td className="small">{m.correlation_id ?? '—'}</td>
              <td><Badge v={String(m.status)} label={String(m.status).replace('_', ' ')} tone={m.status === 'accepted' ? 'good' : m.status === 'rejected' ? 'bad' : 'warn'} /></td>
              <td className="small">{m.ack_code}</td>
              <td className="err small">{m.error}</td>
              <td className="small"><details><summary>raw · {m.actor} ({m.actor_role})</summary>{m.rationale && <div>Rationale: {m.rationale}</div>}<pre>{String(m.raw_message).split('\r').join('\n')}</pre><div>ACK:</div><pre>{String(m.ack_message).split('\r').join('\n')}</pre></details></td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>Appointments (current state per external appointment ID)</h3>
      <table data-testid="inbound-appointments">
        <thead><tr><th>External appointment</th><th>Referral</th><th>Status</th><th>Current start</th><th>Original start</th><th>Reschedules</th><th>First scheduled</th></tr></thead>
        <tbody>
          {log.appointments.length === 0 && <tr><td colSpan={7} className="small">No appointments recorded.</td></tr>}
          {log.appointments.map((a) => (
            <tr key={String(a.id)}>
              <td className="small">{a.external_appointment_id}</td>
              <td><Link href={`/referrals/${a.referral_id}`}>{a.fixture_key}</Link></td>
              <td><Badge v={String(a.status)} label={String(a.status)} tone={a.status === 'cancelled' ? 'muted' : 'info'} /></td>
              <td>{formatStart(String(a.scheduled_start))}</td>
              <td className="small">{formatStart(String(a.original_start))}</td>
              <td>{a.reschedule_count}</td>
              <td className="small">{a.first_scheduled_at} (sim {a.first_scheduled_sim_date})</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>Appointment event history (append-only, with readiness at the time of each event)</h3>
      <table data-testid="inbound-appointment-events">
        <thead><tr><th>Recorded</th><th>Appointment</th><th>Event</th><th>Start before → after</th><th>Reason (as sent)</th><th>Ready at event</th><th>Blockers at event</th><th>Message</th></tr></thead>
        <tbody>
          {log.appointmentEvents.length === 0 && <tr><td colSpan={8} className="small">No appointment events.</td></tr>}
          {log.appointmentEvents.map((e) => (
            <tr key={String(e.id)}>
              <td className="small">{e.recorded_at}<div className="muted">sim {e.sim_date}</div></td>
              <td className="small">{e.external_appointment_id} · {e.fixture_key}</td>
              <td>{e.event_type}</td>
              <td className="small">{e.start_before ? formatStart(String(e.start_before)) : '—'} → {formatStart(String(e.start_after))}</td>
              <td className="small">{e.reason_category ? REASON_LABEL[String(e.reason_category)] : <span className="muted">not stated</span>}{e.reason_text ? ` — ${e.reason_text}` : ''}</td>
              <td>{e.scheduling_ready ? 'Yes' : 'No'}</td>
              <td className="small">{(JSON.parse(String(e.open_blockers_json)) as string[]).join(', ') || 'None'}</td>
              <td className="small">{e.message_control_id}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Failures, holds and retries (audit)</h2>
      <table><tbody>{log.failures.map((f) => <tr key={String(f.id)}><td className="small">{f.created_at}</td><td>{f.fixture_key ?? '—'}</td><td>{f.action}</td><td className="small">{f.reason ?? f.after_json}</td></tr>)}</tbody></table>
    </>
  );
}
