'use client';
import { useEffect, useRef, useState } from 'react';
import { Badge } from './Badge';
import { CorrectionPicker, DecisionForm, IdentityForm, SupplementForm, type PageFn, type SubmitFn } from './forms';
import { QUEUE_LABEL, ROLE_OWNER } from '@/lib/labels';
import { TEMPLATES } from '@/lib/supplements';
import type { IssueAction, IssueView, WorkbenchProps } from '@/lib/view-types';

const actionKey = (a: IssueAction) => (a.type === 'supplement' ? `supplement-${a.template}` : a.type === 'decision' ? `decision-${a.kind}` : a.type);
const actionLabel = (a: IssueAction) =>
  a.type === 'identity' ? 'Resolve issue: verify identity'
    : a.type === 'supplement' ? `Add ${TEMPLATES[a.template].title}`
    : a.type === 'correct' ? 'Correct extracted value'
    : a.kind === 'clinical' ? 'Record clinical decision' : 'Record payer decision';

function IssueCard({ p, issue, submit, Page, focus }: { p: WorkbenchProps; issue: IssueView; submit: SubmitFn; Page: PageFn; focus: boolean }) {
  const [open, setOpen] = useState(focus);
  const [action, setAction] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (focus) ref.current?.scrollIntoView({ block: 'start' }); }, [focus]);
  const chosen = issue.actions.find((a) => actionKey(a) === action);
  return (
    <div className="card issue" ref={ref} data-issue={issue.taskKey}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <strong>{issue.title}</strong> {issue.status !== 'open' && <Badge v={issue.status} />}
          <div className="small">{QUEUE_LABEL[issue.queue]} · next action: <strong>{ROLE_OWNER[issue.ownerRole]}</strong>{issue.assignedTo ? ` — ${issue.assignedTo}` : ''}</div>
          <div className="small">{issue.what}</div>
        </div>
        <button className={open ? 'btn secondary' : 'btn'} onClick={() => setOpen(!open)} data-testid="resolve-issue">{open ? 'Close' : 'Resolve issue'}</button>
      </div>
      {open && (
        <div>
          {issue.why && <><h3>Why</h3><div className="small" data-testid="issue-why">{issue.why}</div></>}
          {issue.documented.length > 0 && (
            <>
              <h3>Currently documented</h3>
              <table data-testid="issue-documented"><tbody>
                {issue.documented.map((f, i) => <tr key={i}><td className="small">{f.label}</td><td>{f.value}</td><td>{f.page ? <Page n={f.page} /> : f.origin === 'system' ? null : <span className="mocktag">{f.origin === 'correction' ? 'corrected' : f.origin === 'mock_supplement' ? 'mock' : ''}</span>}</td></tr>)}
              </tbody></table>
            </>
          )}
          <h3>Needed</h3>
          <ul className="small" data-testid="issue-needed">{issue.needed.map((n) => <li key={n}>{n}</li>)}</ul>
          {issue.pages.length > 0 && <div className="small">Source evidence: {issue.pages.map((n) => <span key={n} style={{ marginRight: 6 }}><Page n={n} /></span>)}</div>}
          <h3>Resolve</h3>
          <div className="row">
            {issue.actions.map((a) => (
              <button key={actionKey(a)} className={action === actionKey(a) ? 'btn' : 'btn secondary'} onClick={() => setAction(action === actionKey(a) ? null : actionKey(a))} data-testid={`action-${actionKey(a)}`}>{actionLabel(a)}</button>
            ))}
          </div>
          {issue.notes.map((n) => <div key={n} className="small">{n}</div>)}
          {chosen?.type === 'identity' && <IdentityForm p={p} submit={submit} Page={Page} />}
          {chosen?.type === 'supplement' && <SupplementForm key={chosen.template} p={p} template={chosen.template} submit={submit} done={() => setAction(null)} />}
          {chosen?.type === 'correct' && <CorrectionPicker p={p} kinds={chosen.kinds} fields={chosen.fields} submit={submit} Page={Page} />}
          {chosen?.type === 'decision' && <DecisionForm p={p} kind={chosen.kind} disabledReason={chosen.disabledReason} submit={submit} />}
        </div>
      )}
    </div>
  );
}

export function IssueList({ p, submit, Page }: { p: WorkbenchProps; submit: SubmitFn; Page: PageFn }) {
  return (
    <div data-testid="tasks">
      {p.issues.length === 0 && <div className="card small">No open tasks.</div>}
      {p.issues.map((i) => <IssueCard key={i.taskId} p={p} issue={i} submit={submit} Page={Page} focus={p.initialTask === i.taskKey} />)}
      {p.resolvedTasks.length > 0 && (
        <details className="card"><summary className="small">Closed tasks ({p.resolvedTasks.length})</summary>
          {p.resolvedTasks.map((t) => <div key={t.id} className="small">{t.title} · closed {t.closedAt}</div>)}
        </details>
      )}
      <p className="small">Tasks close only when evidence or an authorized decision satisfies the rule; a task can never be marked passed by hand.</p>
    </div>
  );
}
