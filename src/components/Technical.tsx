'use client';
/** Technical troubleshooting views (IT user only; the server sends this data to no one else). */
import { Badge } from './Badge';
import type { PageFn } from './forms';
import type { TechnicalView } from '@/lib/view-types';

export function TechnicalRules({ t, Page }: { t: TechnicalView; Page: PageFn }) {
  return (
    <div className="card" data-testid="rule-results">
      <h3>Rule results — {t.results.length} rule IDs</h3>
      <div className="small">Evaluation #{t.evaluation.count} · trigger {t.evaluation.trigger} · {t.evaluation.at} · fp {t.evaluation.fingerprint.slice(0, 10)}</div>
      <table><thead><tr><th>Rule</th><th>Outcome</th><th>Reasoning</th><th>Evidence</th></tr></thead>
        <tbody>
          {t.results.map((r) => (
            <tr key={r.code} data-rule={r.code}>
              <td><strong>{r.code}</strong></td>
              <td><Badge v={r.outcome} /></td>
              <td className="small" style={{ maxWidth: 420 }}>{r.explanation}</td>
              <td className="small">
                {[...new Map(r.evidence.map((e) => [`${e.group}|${e.role}`, e])).values()].slice(0, 8).map((e) => (
                  <div key={`${e.obsId}${e.role}`}>{e.role}: {e.group} <Page n={e.page} />{e.origin !== 'pdf' && <span className="mocktag"> {e.origin}</span>}</div>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>Gates checked before any EHR transmission</h3>
      <table><tbody>{t.gatesChecked.map((g) => <tr key={g.gate}><td>{g.gate}</td><td><Badge v={g.pass ? 'verified' : 'blocked'} label={g.pass ? 'pass' : 'blocked'} /></td><td className="small">{g.detail}</td></tr>)}</tbody></table>
      <details><summary className="small">Extractor document-presence summary (display only; not rule evidence)</summary><pre>{JSON.stringify(t.inventory, null, 2)}</pre></details>
    </div>
  );
}

export function TechnicalIntegration({ t }: { t: TechnicalView }) {
  return (
    <div className="card" data-testid="epic-panel">
      <h3>Mock Epic messages (HL7 v2-style illustration; not a certified interface)</h3>
      {t.epicEvents.length === 0 && <div className="small">No EHR work item sent. {t.initialAllowed ? 'Eligible — queued for the worker.' : 'Blocked by the gates listed under Rule results.'}</div>}
      {t.epicEvents.map((e) => {
        const payload = JSON.parse(String(e.payload_json));
        const receipt = t.receipts.find((r) => r.idempotency_key === e.idempotency_key);
        return (
          <div key={String(e.id)} className="card" data-epic={e.event_type}>
            <div className="row"><strong>{e.event_type}</strong><Badge v={String(e.status)} /><span className="small">{e.idempotency_key}</span></div>
            <div className="small">work item: {payload.work_item} · receiving system: {payload.receiving_system} · PA {payload.pa.state} · schedulingEligible={String(payload.scheduling_eligible)} · scheduling hold={String(payload.scheduling_hold)}{payload.hold_action ? ` · ${payload.hold_action}` : ''} · external ID: {e.external_id ?? '—'}</div>
            {e.last_error && <div className="err">{e.last_error}</div>}
            <pre>{String(e.hl7_message).split('\r').join('\n')}</pre>
            <details><summary className="small">Payload JSON and attempts</summary><pre>{JSON.stringify(payload, null, 2)}</pre>
              <table><tbody>{t.attempts.filter((x) => x.event_id === e.id).map((x) => <tr key={String(x.id)}><td>#{x.attempt_no}</td><td>{x.outcome ?? 'in flight'}</td><td className="small">{x.started_at}</td><td className="small">{x.error}</td></tr>)}</tbody></table>
              {receipt && <><div className="small">Receiver ACK:</div><pre>{receipt.ack_message.split('\r').join('\n')}</pre></>}
            </details>
          </div>
        );
      })}
      <h3>Inbound appointment messages (simulated Epic → Northpoint)</h3>
      {t.inbound.length === 0 && <div className="small">No inbound messages correlated to this referral.</div>}
      {t.inbound.map((m) => (
        <div key={String(m.id)} className="card" data-inbound={m.status}>
          <div className="row"><strong>{m.message_type ?? 'unparsed'}</strong><Badge v={String(m.status)} label={String(m.status).replace('_', ' ')} tone={m.status === 'accepted' ? 'good' : m.status === 'rejected' ? 'bad' : 'warn'} /><span className="small">{m.message_control_id} · {m.external_appointment_id} · ACK {m.ack_code} · {m.actor} · received {m.received_at} · event {m.source_event_at}</span></div>
          {m.error && <div className="err">{m.error}</div>}
          <pre>{String(m.raw_message).split('\r').join('\n')}</pre>
          <details><summary className="small">ACK</summary><pre>{String(m.ack_message).split('\r').join('\n')}</pre></details>
        </div>
      ))}
    </div>
  );
}
