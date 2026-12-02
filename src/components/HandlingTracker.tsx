'use client';
/**
 * Active handling-time tracker for the referral workspace (D20-F). Counts time only while this tab
 * is visible and focused and the user has interacted within the idle threshold. Pauses when the
 * tab is hidden, the window loses focus or the user is idle; stops when the user leaves the
 * workspace. Accumulated time is sent to the server every heartbeat and on hide/leave
 * (sendBeacon), so it survives navigation and refresh. The server caps and de-overlaps credits.
 */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MANUAL_ACTIVITIES, MANUAL_ACTIVITY_LABEL, WORK_CLASS_LABEL, allowedWorkClasses, defaultWorkClass, msToMinutes, type HandlingTotals, type WorkClass } from '@/lib/handling';
import type { Role } from '@/lib/permissions';

type Status = 'active' | 'idle' | 'hidden';
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll', 'touchstart'] as const;
const fmt = (ms: number) => `${Math.floor(ms / 60_000)}m ${String(Math.floor((ms % 60_000) / 1000)).padStart(2, '0')}s`;

export function HandlingTracker({ referralId, role, idleMs, heartbeatMs, totals, forcedClass }: { referralId: string; role: Role; idleMs: number; heartbeatMs: number; totals: HandlingTotals; forcedClass: WorkClass | null }) {
  const router = useRouter();
  const allowed = allowedWorkClasses(role);
  const [chosen, setChosen] = useState<WorkClass>(defaultWorkClass(role));
  const effective: WorkClass = forcedClass && allowed.includes(forcedClass) ? forcedClass : chosen;
  const [status, setStatus] = useState<Status>('active');
  const [shownMs, setShownMs] = useState(0);
  const sessionId = useRef<string>('');
  const pending = useRef(0);
  const sent = useRef(0);
  const lastInput = useRef(Date.now());
  const lastTick = useRef(Date.now());
  const classRef = useRef<WorkClass>(effective);
  const url = `/api/referrals/${referralId}/handling`;

  const flush = (opts: { beacon?: boolean; force?: boolean } = {}) => {
    const activeMs = Math.round(pending.current);
    if (!activeMs && !opts.force) return;
    pending.current -= activeMs;
    const body = JSON.stringify({ sessionId: sessionId.current, workClass: classRef.current, activeMs });
    if (opts.beacon && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
      sent.current += activeMs;
      return;
    }
    fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true })
      .then((r) => r.json())
      .then((j: { ok: boolean; result?: { creditedMs: number } }) => {
        if (j.ok) sent.current += j.result?.creditedMs ?? 0;
        else pending.current += activeMs; // retry next heartbeat
      })
      .catch(() => { pending.current += activeMs; });
  };

  // Work type change: flush time under the previous type first.
  useEffect(() => {
    if (classRef.current === effective) return;
    flush();
    classRef.current = effective;
    flush({ force: true }); // marks the new work type as measured (zero-duration until active)
  }, [effective]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    sessionId.current ||= crypto.randomUUID();
    flush({ force: true }); // session-start marker: "measured, 0 minutes" so far
    const onInput = () => { lastInput.current = Date.now(); };
    for (const e of INPUT_EVENTS) window.addEventListener(e, onInput, { passive: true, capture: true });
    const tick = window.setInterval(() => {
      const now = Date.now();
      const dt = Math.min(now - lastTick.current, 2000);
      lastTick.current = now;
      const hidden = document.visibilityState !== 'visible' || !document.hasFocus();
      const idle = now - lastInput.current > idleMs;
      const s: Status = hidden ? 'hidden' : idle ? 'idle' : 'active';
      if (s === 'active') pending.current += dt;
      setStatus(s);
      setShownMs(sent.current + pending.current);
    }, 1000);
    const beat = window.setInterval(() => flush(), heartbeatMs);
    const onVis = () => { if (document.visibilityState !== 'visible') flush({ beacon: true }); else lastInput.current = Date.now(); };
    const onHide = () => flush({ beacon: true });
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('blur', onHide);
    return () => {
      for (const e of INPUT_EVENTS) window.removeEventListener(e, onInput, { capture: true });
      window.clearInterval(tick);
      window.clearInterval(beat);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onHide);
      window.removeEventListener('blur', onHide);
      flush({ beacon: true }); // leaving the workspace stops tracking
    };
  }, [referralId, idleMs, heartbeatMs]); // eslint-disable-line react-hooks/exhaustive-deps

  const [open, setOpen] = useState(false);
  const [minutes, setMinutes] = useState('');
  const [activity, setActivity] = useState<string>(MANUAL_ACTIVITIES[0]);
  const [endedAt, setEndedAt] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const recordManual = async () => {
    setErr(null);
    setOkMsg(null);
    flush(); // credit in-app time first so overlap checks see it
    const res = await fetch(`${url}/manual`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ minutes: Number(minutes), activity, note, endedAt: endedAt ? new Date(endedAt).toISOString() : null }),
    });
    const j = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!j.ok) return setErr(j.error);
    setOkMsg(`Recorded ${minutes} min of external work.`);
    setMinutes('');
    setNote('');
    setEndedAt('');
    router.refresh();
  };

  return (
    <div className="card" data-testid="handling-tracker">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span>
          <strong>Active handling time</strong> <span className="mocktag">measured in this mock</span>{' '}
          <span className="small" data-testid="handling-status">{status === 'active' ? '● counting' : status === 'idle' ? `⏸ paused (no activity for ${Math.round(idleMs / 1000)} s)` : '⏸ paused (tab hidden or not focused)'}</span>
        </span>
        <span className="row small">
          This visit: <strong data-testid="handling-visit">{fmt(shownMs)}</strong>
          {allowed.length > 1 ? (
            <label>Work type{' '}
              <select value={effective} disabled={!!forcedClass} onChange={(e) => setChosen(e.target.value as WorkClass)} data-testid="handling-class">
                {allowed.map((c) => <option key={c} value={c}>{WORK_CLASS_LABEL[c]}</option>)}
              </select>
            </label>
          ) : <span>· {WORK_CLASS_LABEL[effective]}</span>}
        </span>
      </div>
      <div className="small" data-testid="handling-totals">
        Recorded on this order — administrative in application: {msToMinutes(totals.administrativeAutoMs)} min · external (manually recorded): {msToMinutes(totals.administrativeManualMs)} min
        {' '}· excluded from the administrative KPI: clinical review {msToMinutes(totals.clinicalMs)} min, IT {msToMinutes(totals.itMs)} min
        {!totals.administrativeMeasured && ' · no administrative time measured yet'}
      </div>
      <details open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
        <summary className="small">Record external administrative work (payer portal, phone, fax)</summary>
        <div className="row" style={{ marginTop: 6 }}>
          <label className="small">Minutes <input type="number" min={1} max={480} value={minutes} onChange={(e) => setMinutes(e.target.value)} style={{ width: 70 }} data-testid="manual-minutes" /></label>
          <label className="small">Activity <select value={activity} onChange={(e) => setActivity(e.target.value)} data-testid="manual-activity">{MANUAL_ACTIVITIES.map((a) => <option key={a} value={a}>{MANUAL_ACTIVITY_LABEL[a]}</option>)}</select></label>
          <label className="small">Ended at (optional; default now) <input type="datetime-local" value={endedAt} onChange={(e) => setEndedAt(e.target.value)} /></label>
        </div>
        <label className="small">What was done <input value={note} onChange={(e) => setNote(e.target.value)} style={{ width: '100%' }} data-testid="manual-note" /></label>
        <div className="row"><button className="btn secondary" onClick={recordManual} disabled={!minutes || note.trim().length < 3} data-testid="manual-submit">Record external work</button>{err && <span className="err" role="alert">{err}</span>}{okMsg && <span className="small">{okMsg}</span>}</div>
        <div className="small">Real elapsed time, not the simulation clock. Rejected if it overlaps time already recorded for you, so nothing is counted twice.</div>
        {totals.manualEntries.length > 0 && <ul className="small">{totals.manualEntries.map((m, i) => <li key={i}>{m.minutes} min · {MANUAL_ACTIVITY_LABEL[m.activity as keyof typeof MANUAL_ACTIVITY_LABEL] ?? m.activity} · {m.actor} · {m.note}</li>)}</ul>}
      </details>
    </div>
  );
}
