'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge } from './Badge';
import { AddEvidencePanel, DecisionForm, FieldRow, type SubmitFn, type PageFn } from './forms';
import { IssueList } from './Issues';
import { TechnicalIntegration, TechnicalRules } from './Technical';
import { HandlingTracker } from './HandlingTracker';
import { PRIORITY_LABEL, PRIORITY_RULE, ROLE_OWNER, holdLabel, human, stateLabel, taskTitle, authorizationStatus } from '@/lib/labels';
import { KIND_LABEL } from '@/lib/fields';
import { can } from '@/lib/permissions';
import type { WorkbenchProps } from '@/lib/view-types';
import { DISPLAY_LABEL, DISPLAY_TONE, REASON_LABEL, daysUntilLabel, formatStart } from '@/lib/appointments';

const KIND_ORDER = ['referral', 'order', 'consult', 'order_signature', 'assessment', 'test', 'history', 'context', 'registration', 'card', 'benefits', 'transfer_log', 'auth_event', 'review_event', 'appointment_event'];

async function post(url: string, body: unknown): Promise<{ ok: boolean; error?: string; result?: { diff?: unknown } }> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
}

type Tab = 'tasks' | 'evidence' | 'add' | 'decisions' | 'timeline' | 'rules' | 'epic';

export function Workbench(p: WorkbenchProps) {
  const router = useRouter();
  const [page, setPage] = useState(1);
  const [diff, setDiff] = useState<Record<string, unknown> | null>(null);
  const [tab, setTab] = useState<Tab>('tasks');
  useEffect(() => {
    const d = sessionStorage.getItem('npw-last-diff');
    if (d) {
      setDiff(JSON.parse(d));
      sessionStorage.removeItem('npw-last-diff');
    }
  }, [p.referral.revision, p.timeline.length]);

  const submit: SubmitFn = async (url, body) => {
    const r = await post(url, { ...body, revision: p.referral.revision });
    if (r.ok) {
      if (r.result?.diff) {
        sessionStorage.setItem('npw-last-diff', JSON.stringify(r.result.diff));
        setDiff(r.result.diff as Record<string, unknown>);
      }
      router.refresh();
    }
    return r;
  };

  const Page: PageFn = ({ n }) => (n ? <button className="pagelink" onClick={() => setPage(n)} data-testid={`page-link-${n}`}>p.{n}</button> : <span className="mocktag">no PDF page</span>);
  const a = p.assessment;
  const auth = authorizationStatus(String(a.pa_requirement), String(a.pa_state), p.flags.paPrepReady);
  const tabs: [Tab, string][] = [
    ['tasks', `Tasks (${p.issues.length})`],
    ['evidence', 'Evidence'],
    ['add', 'Add evidence'],
    ['decisions', 'Decisions & notes'],
    ['timeline', 'Timeline'],
    ...(p.technical ? ([['rules', 'Rule results'], ['epic', 'Integration messages']] as [Tab, string][]) : []),
  ];
  const active = tabs.some(([t]) => t === tab) ? tab : 'tasks'; // a role switch can remove a tab

  return (
    <div className="split">
      <div className="pdfpane">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <strong>Source PDF: {p.referral.pdfName}</strong>
          <span className="row">
            <button className="btn secondary" onClick={() => setPage(Math.max(1, page - 1))}>‹</button>
            <span data-testid="pdf-page">Page {page} / {p.referral.pageCount}</span>
            <button className="btn secondary" onClick={() => setPage(Math.min(p.referral.pageCount, page + 1))}>›</button>
          </span>
        </div>
        <div className="small">{p.pagesText.find((x) => x.page_number === page)?.document_type.replace(/_/g, ' ')} · original document is immutable; corrections never modify it</div>
        <iframe key={page} src={`/api/packets/${p.referral.packetId}/pdf#page=${page}&view=FitH`} title="Source PDF" data-testid="pdf-frame" />
        <details>
          <summary className="small">Page {page} extracted text</summary>
          <pre>{p.pagesText.find((x) => x.page_number === page)?.raw_text}</pre>
        </details>
      </div>

      <div>
        <h1 data-testid="patient-heading">{p.identity.name ?? '(identity unverified)'} <span className="small">{p.referral.fixtureKey}</span></h1>
        {diff && <ChangeBanner diff={diff} onClose={() => setDiff(null)} />}
        <div className="card" data-testid="summary">
          <div className="kv">
            <div>Clinical priority</div><div><Badge v={String(a.priority)} label={PRIORITY_LABEL[String(a.priority)]} /> <span className="small">{PRIORITY_RULE[String(a.priority)]} · clinical clearance </span><Badge v={String(a.clinical_clearance)} /></div>
            <div>Identity</div><div><Badge v={String(a.identity_state)} /> {p.identity.dob && <span className="small">DOB {p.identity.dob}</span>} {p.identity.mrn && <span className="small">· MRN {p.identity.mrn}</span>}</div>
            <div>Coverage</div><div><Badge v={String(a.coverage_state)} /> <span className="small">member {p.identity.memberId ?? '—'}</span></div>
            <div>Exact plan</div><div>{a.exact_plan ?? <Badge v="unknown" label="cannot confirm" />} <span className="small">{p.flags.planRule}</span></div>
            <div>Requested procedure</div><div>{a.procedure ?? '—'}</div>
            <div>Prior authorization</div><div data-testid="pa-status"><Badge v={auth.label} label={auth.label} tone={auth.tone} /> {auth.detail && <span className="small">{auth.detail.toLowerCase()}</span>}</div>
            <div>Criteria evidence</div><div><Badge v={String(a.evidence_state)} /> <span className="small">(supported ≠ payer approval; not met ≠ payer denial)</span></div>
            <div>Ready to Schedule</div><div data-testid="ready-status"><Badge v={a.scheduling_eligible ? 'yes' : 'no'} label={a.scheduling_eligible ? 'Yes' : 'No'} tone={a.scheduling_eligible ? 'good' : 'muted'} /> <span className="small">administratively ready: {a.admin_ready ? 'yes' : 'no'}</span></div>
            <div>EHR transmission (mock)</div><div>{p.ehrStatus}</div>
          </div>
          {p.flags.staleDecisions.map((s) => <div key={s} className="err">{s}</div>)}
        </div>

        <div className="card" data-testid="holds">
          <h3>Outstanding blockers ({p.holds.length})</h3>
          {p.holds.length === 0 && <div className="small">Nothing is blocking this referral.</div>}
          {p.holds.map((h) => (
            <details className="hold" key={h.id} data-hold={h.code}>
              <summary>{holdLabel(h.code)} <span className="small">· {ROLE_OWNER[h.ownerRole]} · blocks {h.blocks.join(', ') || '—'}{p.technical && ` · ${h.code}`}</span></summary>
              <div className="small">{h.reason}</div>
            </details>
          ))}
        </div>

        <AppointmentCard p={p} />

        <HandlingTracker key={p.referral.id} referralId={p.referral.id} role={p.role} idleMs={p.handling.idleThresholdMs} heartbeatMs={p.handling.heartbeatMs} totals={p.handling.totals} forcedClass={active === 'rules' || active === 'epic' ? 'it' : null} />

        <div className="row" style={{ marginBottom: 8 }}>
          {tabs.map(([t, label]) => <button key={t} className={active === t ? 'btn' : 'btn secondary'} onClick={() => setTab(t)} data-testid={`tab-${t}`}>{label}</button>)}
        </div>

        {active === 'tasks' && <IssueList p={p} submit={submit} Page={Page} />}
        {active === 'evidence' && <EvidencePanel p={p} Page={Page} submit={submit} />}
        {active === 'add' && <AddEvidencePanel p={p} submit={submit} />}
        {active === 'decisions' && <DecisionsPanel p={p} submit={submit} />}
        {active === 'timeline' && <Timeline p={p} />}
        {active === 'rules' && p.technical && <TechnicalRules t={p.technical} Page={Page} />}
        {active === 'epic' && p.technical && <TechnicalIntegration t={p.technical} />}
      </div>
    </div>
  );
}

function ChangeBanner({ diff, onClose }: { diff: Record<string, unknown>; onClose: () => void }) {
  const d = diff as { assessment: Record<string, { before: unknown; after: unknown }>; holdsOpened: string[]; holdsClosed: string[]; tasksOpened: string[]; tasksClosed: string[]; epic: string[] };
  const shown = Object.entries(d.assessment ?? {}).filter(([k]) => !['non_pa_gates_pass', 'early_ehr_policy_reference'].includes(k));
  const flag = (k: string, v: unknown) => (['admin_ready', 'scheduling_eligible'].includes(k) ? (v ? 'yes' : 'no') : human(v === null ? 'none' : String(v)));
  const name = (k: string) => (k === 'scheduling_eligible' ? 'Ready to Schedule' : human(k));
  return (
    <div className="diff" data-testid="change-banner">
      <div className="row" style={{ justifyContent: 'space-between' }}><strong>Saved and re-evaluated. What changed:</strong><button className="pagelink" onClick={onClose}>dismiss</button></div>
      <ul className="small">
        {shown.map(([k, v]) => <li key={k}>{name(k)}: {flag(k, v.before)} → <strong>{flag(k, v.after)}</strong></li>)}
        {d.tasksClosed?.length > 0 && <li>Tasks closed: {d.tasksClosed.map(taskTitle).join(', ')}</li>}
        {d.tasksOpened?.length > 0 && <li>Tasks opened: {d.tasksOpened.map(taskTitle).join(', ')}</li>}
        {d.holdsClosed?.length > 0 && <li>Blockers cleared: {d.holdsClosed.map(holdLabel).join(', ')}</li>}
        {d.holdsOpened?.length > 0 && <li>New blockers: {d.holdsOpened.map(holdLabel).join(', ')}</li>}
        {d.epic?.length > 0 && <li>Epic: {d.epic.join('; ')}</li>}
        {!shown.length && !d.holdsOpened?.length && !d.holdsClosed?.length && !d.tasksOpened?.length && !d.tasksClosed?.length && <li>No change to status, tasks or blockers.</li>}
      </ul>
    </div>
  );
}

function EvidencePanel({ p, Page, submit }: { p: WorkbenchProps; Page: PageFn; submit: SubmitFn }) {
  const sorted = [...p.groups].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.groupKey.localeCompare(b.groupKey));
  const identity = sorted.filter((g) => g.kind === 'identity');
  const row = (g: (typeof sorted)[number], f: (typeof sorted)[number]['fields'][number]) => <FieldRow key={g.groupKey + f.fieldKey} g={g} f={f} role={p.role} rid={p.referral.id} submit={submit} Page={Page} />;
  return (
    <div className="card" data-testid="evidence">
      <h3>Evidence — extracted and current values</h3>
      <p className="small">Each record is separate; facts are never joined across reports. “Not documented” is never treated as “No”. Correcting a value keeps the original. Values were pre-extracted (no live OCR).</p>
      {sorted.filter((g) => g.kind !== 'identity').map((g) => (
        <details key={g.groupKey} open={['order', 'assessment', 'test', 'history', 'benefits'].includes(g.kind)} className={g.isSupplement ? 'card mock' : 'card'} data-group-key={g.groupKey}>
          <summary>{KIND_LABEL[g.kind] ?? g.kind} {p.technical && <span className="small">{g.groupKey}</span>} {g.pages.map((n) => <Page key={n} n={n} />)} {g.isSupplement && <span className="mocktag">supplemental mock — not from PDF</span>}</summary>
          <table><tbody>{g.fields.map((f) => row(g, f))}</tbody></table>
        </details>
      ))}
      <details className="card">
        <summary>Identity records ({identity.length}, each kept independently)</summary>
        <table><tbody>{identity.flatMap((g) => g.fields.filter((f) => !f.fieldKey.startsWith('identity.')).map((f) => row(g, f)))}</tbody></table>
      </details>
    </div>
  );
}

function DecisionsPanel({ p, submit }: { p: WorkbenchProps; submit: SubmitFn }) {
  const [note, setNote] = useState('');
  const a = p.assessment;
  const payerReason = !can(p.role, 'decision.payer')
    ? 'Payer decisions are recorded by an authorization specialist or IT user.'
    : p.flags.paPrepReady ? null : `Blocked until: ${p.holds.filter((h) => h.blocks.includes('PA')).map((h) => holdLabel(h.code)).join('; ')}.`;
  return (
    <>
      {can(p.role, 'decision.clinical') && (
        p.flags.clinicalClearanceRequired
          ? <><DecisionForm p={p} kind="clinical" disabledReason={null} submit={submit} /><p className="small">Current: {stateLabel(String(a.clinical_clearance)).toLowerCase()}. Clearance never overrides unmet or insufficient criteria.</p></>
          : <div className="card" data-testid="clearance-not-required">Clinical clearance is not required: priority is routine (PRI-3).</div>
      )}
      {a.pa_requirement === 'required'
        ? <DecisionForm p={p} kind="payer" disabledReason={payerReason} submit={submit} />
        : <div className="card small">Prior authorization: {a.pa_requirement === 'not_required' ? 'not required for this plan.' : 'requirement unknown until the exact plan is confirmed.'}</div>}
      <div className="card" data-testid="decision-history">
        <h3>Decision history (simulated)</h3>
        {p.decisions.length === 0 && <div className="small">No decisions recorded.</div>}
        {p.decisions.map((d, i) => <div key={i} className="small">{d.at} · {d.kind} <strong>{d.decision}</strong> by {d.actor}: {d.rationale}{d.reference ? ` (ref ${d.reference})` : ''}</div>)}
      </div>
      <div className="card">
        <h3>Notes</h3>
        {p.notes.map((n, i) => <div key={i} className="small"><strong>{n.actor}</strong> {n.created_at}: {n.body}</div>)}
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
        <button className="btn secondary" onClick={async () => { const r = await submit(`/api/referrals/${p.referral.id}/notes`, { body: note }); if (r.ok) setNote(''); }}>Add note</button>
      </div>
    </>
  );
}

function Timeline({ p }: { p: WorkbenchProps }) {
  return (
    <div className="card" data-testid="timeline">
      <h3>Timeline (append-only audit history, newest first)</h3>
      <ol className="timeline">
        {p.timeline.map((e) => (
          <li key={e.id}>
            <strong>{e.headline}</strong>
            <div className="small">{e.at} · {e.actor}</div>
            {e.reason && <div className="small">Rationale: {e.reason}</div>}
            {e.details.length > 0 && <ul className="small">{e.details.map((x, i) => <li key={i}>{x}</li>)}</ul>}
            {e.raw && <details><summary className="small">Technical audit records ({e.raw.length})</summary><pre>{e.raw.map((r) => `${r.action} ${r.entity}${r.reason ? `\n  reason: ${r.reason}` : ''}${r.before ? `\n  before: ${r.before}` : ''}${r.after ? `\n  after: ${r.after}` : ''}`).join('\n')}</pre></details>}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Simulated Epic appointment(s) next to current readiness (D19). Raw messages are IT-only (Integration messages tab). */
function AppointmentCard({ p }: { p: WorkbenchProps }) {
  const list = p.appointments.slice().reverse(); // newest first
  const current = list.find((a) => a.status !== 'cancelled') ?? list[0];
  const ready = !!p.assessment.scheduling_eligible;
  return (
    <div className="card" data-testid="appointment">
      <h3>Epic appointment <span className="mocktag">simulated</span></h3>
      {!current && <div className="small" data-appointment="not_scheduled"><Badge v="not_scheduled" label={DISPLAY_LABEL.not_scheduled} tone="muted" /> No appointment message has been received from Epic.</div>}
      {current && (
        <div className="kv" data-appointment={current.display}>
          <div>Appointment status</div><div><Badge v={current.display} label={DISPLAY_LABEL[current.display]} tone={DISPLAY_TONE[current.display]} /> <span className="small">{current.externalId}</span></div>
          <div>{current.status === 'cancelled' ? 'Cancelled slot' : 'Date and time'}</div><div data-testid="appointment-start">{formatStart(current.start)}{current.rescheduleCount > 0 && <span className="small"> · originally {formatStart(current.originalStart)}</span>}</div>
          {current.status !== 'cancelled' && <><div>Days until appointment</div><div>{daysUntilLabel(current)} <span className="small">from operational time {p.simulationDate.replace('T', ' ')}</span></div></>}
          <div>Ready to Schedule (Northpoint)</div><div><Badge v={ready ? 'yes' : 'no'} label={ready ? 'Yes' : 'No'} tone={ready ? 'good' : 'muted'} /></div>
          <div>Outstanding blockers</div><div className="small">{p.holds.length ? p.holds.map((h) => holdLabel(h.code)).join(' · ') : 'None'}</div>
        </div>
      )}
      {current && <div className="small">An Epic appointment does not establish readiness, authorization or clinical clearance; those are decided here.</div>}
      {list.length > 0 && (
        <details>
          <summary className="small">Appointment history ({((n) => `${n} event${n === 1 ? '' : 's'}`)(list.reduce((n, a) => n + a.history.length, 0))})</summary>
          <table data-testid="appointment-history">
            <thead><tr><th>Recorded</th><th>Appointment</th><th>Event</th><th>Date and time</th><th>Reason (as sent by Epic)</th><th>Ready at the time</th></tr></thead>
            <tbody>
              {list.flatMap((a) => a.history.slice().reverse().map((e) => (
                <tr key={`${a.externalId}-${e.seq}`} data-event={e.eventType}>
                  <td className="small">{e.recordedAt.slice(0, 16).replace('T', ' ')} UTC<div className="muted">sim {e.simDate}</div></td>
                  <td className="small">{a.externalId}</td>
                  <td>{e.eventType}</td>
                  <td className="small">{e.startBefore && e.startBefore !== e.startAfter ? `${formatStart(e.startBefore)} → ` : ''}{formatStart(e.startAfter)}</td>
                  <td className="small">{e.reasonCategory ? REASON_LABEL[e.reasonCategory] : <span className="muted">not stated</span>}{e.reasonText ? ` — ${e.reasonText}` : ''}</td>
                  <td className="small">{e.readyAtEvent ? 'Yes' : `No (${e.blockersAtEvent.map(holdLabel).join(', ') || 'not ready'})`}</td>
                </tr>
              )))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  );
}
