'use client';
/**
 * IT-only simulator for inbound Epic appointment messages (D19). It asks the server to generate a
 * simulated SIU message and process it through the inbound integration service; it never edits
 * appointment fields directly. Raw submission allows replays and deliberately invalid messages.
 */
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { REASON_LABEL, formatStart } from '@/lib/appointments';

export interface SimReferral {
  referralId: string;
  fixtureKey: string;
  patient: string | null;
  externalOrderId: string;
  appointments: { id: string; external_appointment_id: string; status: string; scheduled_start: string }[];
}

interface Result { status: string; ackCode: string; ack: string; error: string | null; controlId: string | null; raw?: string }

async function post(url: string, body: unknown): Promise<{ ok: boolean; error?: string; result?: Result }> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
}

export function InboundSimulator({ referrals, simulationDate }: { referrals: SimReferral[]; simulationDate: string }) {
  const router = useRouter();
  const [referralId, setReferralId] = useState(referrals[0]?.referralId ?? '');
  const [eventType, setEventType] = useState<'scheduled' | 'rescheduled' | 'cancelled'>('scheduled');
  const [appointmentId, setAppointmentId] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('09:00');
  const [reasonCategory, setReasonCategory] = useState('');
  const [reasonText, setReasonText] = useState('');
  const [rationale, setRationale] = useState('');
  const [eventAt, setEventAt] = useState('');
  const [raw, setRaw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const ref = referrals.find((r) => r.referralId === referralId);
  const active = (ref?.appointments ?? []).filter((a) => a.status !== 'cancelled');
  const chosenAppt = active.find((a) => a.id === appointmentId) ?? active[0];

  const run = async (url: string, body: unknown) => {
    setBusy(true);
    setErr(null);
    const r = await post(url, body);
    setBusy(false);
    if (!r.ok) return setErr(r.error ?? 'Failed');
    setResult(r.result!);
    if (r.result?.raw) setRaw(r.result.raw.split('\r').join('\n'));
    router.refresh();
  };

  if (!referrals.length) return <div className="card small" data-testid="inbound-sim">No referral has been successfully transmitted to the simulated Epic receiver yet, so there is nothing Epic could schedule.</div>;

  return (
    <div className="card" data-testid="inbound-sim">
      <h3>Simulate an appointment message from Epic <span className="mocktag">SIMULATED</span></h3>
      <p className="small">Generates an SIU-style message as if Epic had booked, moved or cancelled a visit, then processes it through the inbound integration service. This does not book anything, and an appointment never changes Northpoint readiness, authorization, clearance or priority. Operational simulation date: <strong>{simulationDate}</strong>.</p>
      <div className="formgrid">
        <label>Referral (transmitted to Epic)
          <select value={referralId} onChange={(e) => { setReferralId(e.target.value); setAppointmentId(''); }} data-testid="sim-referral">
            {referrals.map((r) => <option key={r.referralId} value={r.referralId}>{r.patient ?? '(unverified)'} · {r.fixtureKey} · {r.externalOrderId}</option>)}
          </select>
        </label>
        <label>Event
          <select value={eventType} onChange={(e) => setEventType(e.target.value as typeof eventType)} data-testid="sim-event">
            <option value="scheduled">Scheduled (SIU^S12)</option>
            <option value="rescheduled" disabled={!active.length}>Rescheduled (SIU^S13)</option>
            <option value="cancelled" disabled={!active.length}>Cancelled (SIU^S15)</option>
          </select>
        </label>
        {eventType !== 'scheduled' && (
          <label>Existing appointment
            <select value={chosenAppt?.id ?? ''} onChange={(e) => setAppointmentId(e.target.value)} data-testid="sim-appointment">
              {active.map((a) => <option key={a.id} value={a.id}>{a.external_appointment_id} · {formatStart(a.scheduled_start)} · {a.status}</option>)}
            </select>
          </label>
        )}
        {eventType !== 'cancelled' && (
          <>
            <label>Appointment date<input type="date" value={date} min={simulationDate} onChange={(e) => setDate(e.target.value)} data-testid="sim-date" /></label>
            <label>Appointment time<input type="time" value={time} onChange={(e) => setTime(e.target.value)} data-testid="sim-time" /></label>
          </>
        )}
        {eventType !== 'scheduled' && (
          <>
            <label title="Sent only if chosen. A change counts as readiness-related only when the source explicitly says so.">Reason category (as sent by Epic) ⓘ
              <select value={reasonCategory} onChange={(e) => setReasonCategory(e.target.value)} data-testid="sim-reason-category">
                <option value="">Not stated</option>
                {Object.entries(REASON_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label>Reason text (optional)<input value={reasonText} onChange={(e) => setReasonText(e.target.value)} data-testid="sim-reason-text" /></label>
          </>
        )}
        <label>Simulation rationale (optional)<input value={rationale} onChange={(e) => setRationale(e.target.value)} placeholder="Why this event is being simulated" data-testid="sim-rationale" /></label>
        <details>
          <summary className="small">Advanced: source event timestamp</summary>
          <label className="small">Override EVN-2 source occurrence time (Northpoint local, e.g. 2026-10-05T09:00; default = operational clock) to simulate late or out-of-order delivery
            <input value={eventAt} onChange={(e) => setEventAt(e.target.value)} data-testid="sim-event-at" />
          </label>
        </details>
      </div>
      <button
        className="btn"
        disabled={busy}
        data-testid="sim-submit"
        onClick={() => run('/api/epic/inbound/simulate', { referralId, eventType, appointmentId: eventType === 'scheduled' ? null : chosenAppt?.id, date: date || null, time: time || null, reasonCategory: reasonCategory || null, reasonText: reasonText || null, rationale: rationale || null, eventAt: eventAt || null })}
      >
        {busy ? 'Working…' : 'Generate and process message'}
      </button>
      {err && <span className="err" role="alert"> {err}</span>}
      {result && (
        <div className="card" data-testid="sim-result" data-status={result.status}>
          <div><strong>Processing outcome: {result.status}</strong> · ACK {result.ackCode} · control ID {result.controlId ?? '—'}</div>
          {result.error && <div className="err">{result.error}</div>}
          <pre>{result.ack.split('\r').join('\n')}</pre>
        </div>
      )}
      <details>
        <summary className="small">Submit raw message (replay a message, or edit one to test validation)</summary>
        <textarea rows={8} style={{ width: '100%', fontFamily: 'monospace' }} value={raw} onChange={(e) => setRaw(e.target.value)} data-testid="sim-raw" />
        <button className="btn secondary" disabled={busy || !raw.trim()} onClick={() => run('/api/epic/inbound/raw', { raw: raw.split('\n').join('\r'), rationale: rationale || null })} data-testid="sim-raw-submit">Submit raw message</button>
      </details>
    </div>
  );
}
