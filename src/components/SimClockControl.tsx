'use client';
/** IT-only control for the operational simulation clock (D20). Forward-only; every change needs a reason. */
import { useState } from 'react';
import { useRouter } from 'next/navigation';

export function SimClockControl({ now, history }: { now: string; history: { from_at: string | null; to_at: string; actor: string; reason: string; real_at: string }[] }) {
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [target, setTarget] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async (body: Record<string, unknown>) => {
    setErr(null);
    setBusy(true);
    const res = await fetch('/api/sim-clock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, reason }) });
    const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    setBusy(false);
    if (!j.ok) return setErr(j.error);
    setReason('');
    router.refresh();
  };
  const disabled = busy || reason.trim().length < 3;
  return (
    <div className="card" data-testid="sim-clock">
      <h3>Operational simulation clock <span className="mocktag">simulated</span></h3>
      <p className="small">Current operational time: <strong data-testid="sim-clock-now">{now.replace('T', ' ')}</strong> (Northpoint local). Drives readiness event times, appointment proximity, aging and reporting periods. It does not change the fixed policy evaluation date (2026-10-01), never re-runs rules and never adds handling time. Forward only; a demo reset restarts it.</p>
      <div className="row">
        <label className="small">Reason <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Demo: next business morning" data-testid="sim-clock-reason" /></label>
        <button className="btn secondary" disabled={disabled} onClick={() => go({ minutes: 60 })} data-testid="sim-clock-hour">+1 hour</button>
        <button className="btn secondary" disabled={disabled} onClick={() => go({ businessDays: 1 })} data-testid="sim-clock-bday">+1 business day</button>
        <label className="small">To <input type="datetime-local" value={target} onChange={(e) => setTarget(e.target.value)} data-testid="sim-clock-target" /></label>
        <button className="btn secondary" disabled={disabled || !target} onClick={() => go({ to: target.slice(0, 16) })} data-testid="sim-clock-to">Advance to</button>
        {err && <span className="err" role="alert">{err}</span>}
      </div>
      <details><summary className="small">Clock history ({history.length})</summary>
        <table><tbody>{history.map((h, i) => <tr key={i} className="small"><td>{h.from_at?.replace('T', ' ') ?? '—'} → {h.to_at.replace('T', ' ')}</td><td>{h.actor}</td><td>{h.reason}</td><td className="muted">real {h.real_at}</td></tr>)}</tbody></table>
      </details>
    </div>
  );
}
