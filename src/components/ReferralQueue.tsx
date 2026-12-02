'use client';
/**
 * Referral workqueue table with a preview sidebar. Single click previews; double click (or
 * "Open Referral") opens the referral workspace. Sort, filters, selection and scroll are
 * restored on return.
 */
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge } from './Badge';
import { ClaimButton } from './ClaimButton';
import { SortHeader, sortRows, type Sort, type SortValue } from './SortHeader';
import { PRIORITY_LABEL, QUEUE_LABEL, ROLE_OWNER } from '@/lib/labels';
import { FOCUS_GROUPS } from '@/lib/focus';
import { canClaim, canRelease, type Role } from '@/lib/permissions';
import type { QueueKind, ReferralRowView, TaskView } from '@/lib/queue-types';
import { DISPLAY_LABEL, DISPLAY_TONE, daysUntilLabel, formatStart } from '@/lib/appointments';

export interface Filters { q: string; priority: string; assignment: string; auth: string; ready: string; focus: string }
const NO_FILTERS: Filters = { q: '', priority: '', assignment: '', auth: '', ready: '', focus: '' };
const CONTROLS = 'a,button,input,select,textarea,label,summary';

interface Column { id: string; label: string; value: (r: ReferralRowView) => SortValue; cell: (r: ReferralRowView) => React.ReactNode; title?: string; className?: string }

export function ReferralQueue({ kind, rows, role, initialFilters }: { kind: QueueKind; rows: ReferralRowView[]; role: Role; initialFilters?: Partial<Filters> }) {
  const router = useRouter();
  const path = kind === 'referrals' ? '/referrals' : `/queues/${kind}`;
  const [sort, setSort] = useState<Sort | null>(null);
  const [filters, setFilters] = useState<Filters>({ ...NO_FILTERS, ...initialFilters });
  const [selected, setSelected] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const lastClick = useRef<{ id: string; at: number } | null>(null);

  // Restore the view when returning from a referral.
  useEffect(() => {
    const saved = sessionStorage.getItem(`npw-view:${path}`);
    if (!saved) return;
    sessionStorage.removeItem(`npw-view:${path}`);
    const v = JSON.parse(saved) as { sort: Sort | null; filters: Filters; selected: string | null; y: number; x: number; search?: string };
    // A filtered drilldown link wins over a view saved from a different one.
    if (window.location.search && window.location.search !== v.search) return;
    setSort(v.sort);
    setFilters(v.filters);
    setSelected(v.selected);
    setTimeout(() => {
      window.scrollTo(0, v.y);
      if (wrap.current) wrap.current.scrollLeft = v.x;
    }, 50);
  }, [path]);

  const open = (id: string, task?: string) => {
    sessionStorage.setItem(`npw-view:${path}`, JSON.stringify({ sort, filters, selected: id, y: window.scrollY, x: wrap.current?.scrollLeft ?? 0, search: window.location.search }));
    const qs = new URLSearchParams({ from: kind, ...(task ? { task } : {}) });
    router.push(`/referrals/${id}?${qs}`);
  };
  const openRef = useRef(open);
  openRef.current = open;

  // The preview can reflow the table between the two clicks of a double click, so the second
  // click is matched to the row of the first wherever it lands.
  useEffect(() => {
    const second = (e: MouseEvent) => {
      const first = lastClick.current;
      if (e.detail !== 2 || !first || Date.now() - first.at > 800) return;
      e.preventDefault();
      e.stopPropagation();
      lastClick.current = null;
      openRef.current(first.id);
    };
    document.addEventListener('click', second, true);
    return () => document.removeEventListener('click', second, true);
  }, []);

  const queueTasks = (r: ReferralRowView) => (kind === 'referrals' ? r.tasks.filter((t) => t.status !== 'blocked') : r.tasks.filter((t) => t.queue === kind && t.status !== 'blocked'));
  const assignedTo = (r: ReferralRowView) => [...new Set(queueTasks(r).map((t) => t.assignedTo).filter(Boolean))].join(', ');

  const ownerCell = (r: ReferralRowView) => {
    const tasks = queueTasks(r);
    const claimed = tasks.filter((t) => t.assignedTo).length;
    const claimable = tasks.filter((t) => t.status === 'open' && !t.assignedTo && canClaim(role, t.queue));
    const releasable = tasks.filter((t) => canRelease(role, t.queue, t.assignedTo));
    return (
      <>
        <div>{claimed === 0 ? <span className="muted">Unassigned</span> : `${assignedTo(r)}${claimed < tasks.length ? ` (${claimed} of ${tasks.length})` : ''}`}</div>
        {claimable.length > 0 && <ClaimButton key="claim" taskIds={claimable.map((t) => t.id)} label={claimable.length > 1 ? `Claim ${claimable.length}` : 'Claim'} />}
        {releasable.length > 0 && <div><ClaimButton key="release" action="release" taskIds={releasable.map((t) => t.id)} label={releasable.length > 1 ? `Release ${releasable.length}` : 'Release'} /></div>}
      </>
    );
  };

  const patient: Column = {
    id: 'patient', label: 'Patient', value: (r) => r.patient,
    cell: (r) => (
      <>
        <div className="strong">{r.patient}</div>
        <div className="small">{kind === 'referrals' ? `${r.packetId} · ` : ''}{r.fixtureKey}</div>
        {r.identityConflict && <span title={r.identityConflict}><Badge v="conflicting" label="Identity conflict" /></span>}
      </>
    ),
  };
  const priority: Column = { id: 'priority', label: 'Priority', value: (r) => r.priorityRank, cell: (r) => <Badge v={r.priority} label={PRIORITY_LABEL[r.priority]} /> };
  const procedure: Column = { id: 'procedure', label: 'Procedure', value: (r) => r.procedure, cell: (r) => r.procedure, className: 'small' };
  const plan: Column = { id: 'plan', label: 'Payer / plan', value: (r) => r.plan, cell: (r) => r.plan, className: 'small' };
  const age: Column = { id: 'age', label: 'Age', title: 'Business days from receipt to the evaluation date', value: (r) => r.age, cell: (r) => r.age ?? '—' };
  const owner: Column = { id: 'owner', label: 'Assigned to', value: (r) => assignedTo(r) || null, cell: ownerCell, className: 'small' };
  const auth: Column = {
    id: 'authorization', label: 'Authorization', value: (r) => r.authorization.rank,
    cell: (r) => (
      <>
        <Badge v={r.authorization.label} label={r.authorization.label} tone={r.authorization.tone} />
        {r.authorization.detail && <div className="small">{r.authorization.detail}</div>}
      </>
    ),
  };
  // Simulated Epic appointment (D19). Sorts by current start; cancelled and unscheduled sort last.
  const appointment: Column = {
    id: 'appointment', label: 'Epic appointment', title: 'Current simulated Epic appointment. Days are counted from the operational simulation date. Appointment status is separate from Ready to Schedule.',
    value: (r) => (r.appointment && r.appointment.status !== 'cancelled' ? r.appointment.start : null),
    cell: (r) => <AppointmentCell r={r} />,
    className: 'small',
  };
  const blockerList = (list: ReferralRowView['blockers']) =>
    list.length ? <span title={list.map((b) => b.label).join('\n')}>{list.map((b) => b.short).join(' · ')}</span> : <span className="muted">None</span>;

  const COLUMNS: Record<QueueKind, Column[]> = {
    referrals: [
      patient, priority, procedure, plan,
      { id: 'status', label: 'Workflow status', value: (r) => r.workflowStatus, cell: (r) => r.workflowStatus, className: 'small' },
      { id: 'blockers', label: 'Blockers', value: (r) => r.blockers.length, cell: (r) => <>{r.blockers.length > 0 && <strong>{r.blockers.length}: </strong>}{blockerList(r.blockers)}</>, className: 'small' },
      { id: 'next', label: 'Next action · owner', value: (r) => `${r.owner}|${r.nextAction}`, cell: (r) => <><div className="clamp two" title={r.nextAction}>{r.nextAction}</div><div className="muted">{r.owner}</div></>, className: 'small' },
      age, auth,
      { id: 'ready', label: 'Ready to Schedule', value: (r) => (r.ready ? 0 : 1), cell: (r) => <Badge v={r.ready ? 'yes' : 'no'} label={r.ready ? 'Yes' : 'No'} tone={r.ready ? 'good' : 'muted'} /> },
      { id: 'ehr', label: 'EHR transmission', value: (r) => r.ehrStatus, cell: (r) => r.ehrStatus, className: 'small' },
      appointment,
    ],
    intake: [
      patient, priority, owner, procedure,
      {
        id: 'issues', label: 'Outstanding issues', value: (r) => queueTasks(r).length,
        cell: (r) => {
          const t = queueTasks(r);
          return (
            <>
              <strong>{t.length} issue{t.length === 1 ? '' : 's'}</strong>
              <ul className="compact">{t.map((x) => <li key={x.id} data-task={x.key} title={x.explanation}>{x.title}</li>)}</ul>
            </>
          );
        },
      },
      plan, age, appointment,
    ],
    clinical: [
      patient, priority, owner, procedure,
      { id: 'reason', label: 'Reason for review', value: (r) => r.clinicalReason, cell: (r) => <div className="clamp" title={r.clinicalReason ?? ''}>{r.clinicalReason}</div>, className: 'small' },
      { id: 'clearance', label: 'Clinical clearance', value: (r) => r.clearance, cell: (r) => <Badge v={r.clearance} /> },
      { id: 'other', label: 'Other blockers', value: (r) => r.blockers.filter((b) => !b.code.startsWith('CLINICAL')).length, cell: (r) => blockerList(r.blockers.filter((b) => !b.code.startsWith('CLINICAL'))), className: 'small' },
      age, appointment,
    ],
    authorization: [
      patient, priority, owner, procedure, plan,
      { ...auth, label: 'Authorization status' },
      { id: 'next', label: 'Next action', value: (r) => queueTasks(r)[0]?.nextAction ?? null, cell: (r) => <div className="clamp" data-task={queueTasks(r)[0]?.key}>{queueTasks(r)[0]?.nextAction}</div>, className: 'small' },
      age, appointment,
    ],
  };
  const columns = COLUMNS[kind];

  const q = filters.q.trim().toLowerCase();
  const filtered = rows.filter(
    (r) =>
      (!q || `${r.patient} ${r.fixtureKey} ${r.packetId} ${r.plan} ${r.procedure}`.toLowerCase().includes(q)) &&
      (!filters.priority || r.priority === filters.priority) &&
      (!filters.assignment || (filters.assignment === 'unassigned') === !queueTasks(r).some((t) => t.assignedTo)) &&
      (!filters.auth || r.authorization.label === filters.auth) &&
      (!filters.ready || r.ready === (filters.ready === 'eligible')) &&
      (!filters.focus || r.focus.includes(filters.focus)),
  );
  const visible = sortRows(filtered, sort, columns.find((c) => c.id === sort?.key)?.value);
  const preview = visible.find((r) => r.id === selected) ?? null;
  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const authOptions = [...new Set(rows.map((r) => r.authorization.label))].sort();
  const dirty = sort !== null || Object.values(filters).some(Boolean);

  const onKey = (e: React.KeyboardEvent<HTMLTableRowElement>, r: ReferralRowView) => {
    if (e.target !== e.currentTarget) return; // keys pressed on a button inside the row
    if (e.key === 'Enter') {
      e.preventDefault();
      if (selected === r.id || e.metaKey || e.ctrlKey) open(r.id);
      else setSelected(r.id);
    } else if (e.key === ' ') {
      e.preventDefault();
      setSelected(r.id);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (e.key === 'ArrowDown' ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling) as HTMLElement | null;
      next?.focus();
    } else if (e.key === 'Escape') setSelected(null);
  };

  return (
    <>
      <div className="filters">
        <input aria-label="Search" placeholder="Search patient, packet, plan, procedure" value={filters.q} onChange={(e) => set({ q: e.target.value })} data-testid="filter-search" />
        <select aria-label="Priority" value={filters.priority} onChange={(e) => set({ priority: e.target.value })} data-testid="filter-priority">
          <option value="">All priorities</option>
          {(kind === 'clinical' ? ['urgent', 'expedited', 'unable_to_determine'] : ['urgent', 'expedited', 'unable_to_determine', 'routine']).map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
        </select>
        {kind !== 'referrals' && (
          <select aria-label="Assignment" value={filters.assignment} onChange={(e) => set({ assignment: e.target.value })} data-testid="filter-assignment">
            <option value="">Any assignment</option><option value="unassigned">Unassigned</option><option value="claimed">Claimed</option>
          </select>
        )}
        {(kind === 'referrals' || kind === 'authorization') && (
          <select aria-label="Authorization status" value={filters.auth} onChange={(e) => set({ auth: e.target.value })} data-testid="filter-auth">
            <option value="">Any authorization status</option>
            {authOptions.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        )}
        {kind === 'referrals' && (
          <select aria-label="Ready to Schedule" value={filters.ready} onChange={(e) => set({ ready: e.target.value })} data-testid="scheduling-filter">
            <option value="">Ready to Schedule: any</option><option value="eligible">Ready to Schedule: yes</option><option value="not">Ready to Schedule: no</option>
          </select>
        )}
        {kind === 'referrals' && (
          <select aria-label="Dashboard filter" value={filters.focus} onChange={(e) => set({ focus: e.target.value })} data-testid="filter-focus">
            <option value="">Any status</option>
            {FOCUS_GROUPS.map((g) => <optgroup key={g.label} label={g.label}>{g.options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}</optgroup>)}
          </select>
        )}
        {dirty && <button className="pagelink" onClick={() => { setFilters(NO_FILTERS); setSort(null); }} data-testid="reset-view">Reset view</button>}
        <span className="small" title="Single click or Enter previews. Double click, or Enter again, opens the referral. Arrow keys move between rows; Escape closes the preview. Default order: priority, then oldest.">
          {visible.length} of {rows.length} · click to preview, double-click to open ⓘ
        </span>
      </div>
      <div className="queuelayout">
        <div className="tablewrap" ref={wrap}>
          <table className="queue" data-testid={kind === 'referrals' ? 'referral-table' : 'queue-table'}>
            <thead>
              <tr>{columns.map((c) => <SortHeader key={c.id} id={c.id} label={c.label} title={c.title} sort={sort} onSort={setSort} />)}</tr>
            </thead>
            <tbody>
              {visible.length === 0 && (
                <tr><td colSpan={columns.length} className="small">{rows.length ? 'No referrals match these filters.' : kind === 'referrals' ? 'No referrals have been processed yet.' : `No referrals have actionable work in ${QUEUE_LABEL[kind]}.`}</td></tr>
              )}
              {visible.map((r) => (
                <tr
                  key={r.id}
                  data-fixture={r.fixtureKey}
                  tabIndex={0}
                  aria-selected={selected === r.id}
                  onMouseDown={(e) => { if (e.detail > 1) e.preventDefault(); }}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest(CONTROLS)) { lastClick.current = null; return; }
                    lastClick.current = { id: r.id, at: Date.now() };
                    setSelected(r.id);
                  }}
                  onKeyDown={(e) => onKey(e, r)}
                >
                  {columns.map((c) => <td key={c.id} className={c.className} data-col={c.id}>{c.cell(r)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {preview && <Preview r={preview} kind={kind} role={role} open={open} close={() => setSelected(null)} />}
      </div>
    </>
  );
}

function Preview({ r, kind, role, open, close }: { r: ReferralRowView; kind: QueueKind; role: Role; open: (id: string, task?: string) => void; close: () => void }) {
  const mine = kind === 'referrals' ? [] : r.tasks.filter((t) => t.queue === kind && t.status !== 'blocked');
  const others = r.tasks.filter((t) => !mine.includes(t));
  const task = (t: TaskView) => (
    <li key={t.id} className="previewtask" data-preview-task={t.key}>
      <div><strong>{t.title}</strong> {t.status !== 'open' && <Badge v={t.status} />}</div>
      <div className="small">{t.rule ? `Rule ${t.rule} · ` : ''}{QUEUE_LABEL[t.queue]} · {ROLE_OWNER[t.ownerRole]} · {t.assignedTo ?? 'unassigned'}</div>
      <div className="small">{t.explanation}</div>
      <div className="small"><strong>Next:</strong> {t.nextAction}</div>
      <div className="row small">
        <button className="pagelink" onClick={() => open(r.id, t.key)}>Open task</button>
        {t.status === 'open' && !t.assignedTo && canClaim(role, t.queue) && <ClaimButton key="claim" taskIds={[t.id]} testId="preview-claim" />}
        {canRelease(role, t.queue, t.assignedTo) && <ClaimButton key="release" action="release" taskIds={[t.id]} testId="preview-release" />}
      </div>
    </li>
  );
  return (
    <aside className="preview card" data-testid="preview" aria-label={`Preview of ${r.patient}`} onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <strong>{r.patient}</strong>
        <button className="pagelink" onClick={close} data-testid="preview-close">Close</button>
      </div>
      <div className="small">{r.packetId} · {r.fixtureKey}</div>
      <button className="btn" onClick={() => open(r.id)} data-testid="open-referral">Open Referral</button>
      <dl className="facts">
        <dt>Priority</dt><dd><Badge v={r.priority} label={PRIORITY_LABEL[r.priority]} /></dd>
        <dt>Procedure</dt><dd>{r.procedure}</dd>
        <dt>Referral age</dt><dd>{r.age ?? '—'} business days</dd>
        <dt>Payer / plan</dt><dd>{r.plan}</dd>
        <dt>Authorization</dt><dd data-testid="preview-auth">{r.authorization.label}{r.authorization.detail ? ` — ${r.authorization.detail}` : ''}</dd>
        <dt>Clinical clearance</dt><dd><Badge v={r.clearance} /></dd>
        <dt>Ready to Schedule</dt><dd data-testid="preview-ready">{r.ready ? 'Yes' : 'No'}</dd>
        <dt>EHR transmission</dt><dd>{r.ehrStatus}</dd>
        <dt>Epic appointment</dt><dd data-testid="preview-appointment"><AppointmentCell r={r} /></dd>
      </dl>
      {r.identityConflict && <div className="small err">Identity conflict — {r.identityConflict}</div>}
      <div className="small"><strong>{r.tasks.length} outstanding task{r.tasks.length === 1 ? '' : 's'} · {r.blockers.length} blocker{r.blockers.length === 1 ? '' : 's'}</strong></div>
      {kind !== 'referrals' && (
        <section data-testid="preview-mine">
          <h3>Your queue: {QUEUE_LABEL[kind]} ({mine.length})</h3>
          <ul className="plain">{mine.map(task)}</ul>
        </section>
      )}
      <section data-testid="preview-others">
        <h3>{kind === 'referrals' ? 'Outstanding tasks' : 'Other work on this referral'} ({others.length})</h3>
        {others.length === 0 && <div className="small">None.</div>}
        <ul className="plain">{others.map(task)}</ul>
      </section>
      <section data-testid="preview-blockers">
        <h3>Downstream blockers ({r.blockers.length})</h3>
        {r.blockers.length === 0 && <div className="small">Nothing is blocking this referral.</div>}
        <ul className="plain">{r.blockers.map((b) => <li key={b.code} className="hold"><div className="small"><strong>{b.label}</strong><br />{b.ownerRole} · blocks {b.blocks.join(', ') || '—'}</div></li>)}</ul>
      </section>
    </aside>
  );
}

/** Appointment status next to readiness; never derived from it. Raw message data is not shown here. */
function AppointmentCell({ r }: { r: ReferralRowView }) {
  const a = r.appointment;
  const display = a?.display ?? 'not_scheduled';
  const blocked = display === 'scheduled_blocked' || display === 'rescheduled_blocked';
  return (
    <div data-appointment={display}>
      {a && a.status !== 'cancelled' && <div className="strong">{formatStart(a.start)}</div>}
      <Badge v={display} label={DISPLAY_LABEL[display]} tone={DISPLAY_TONE[display]} />
      {a && a.status !== 'cancelled' && <div className="muted">{daysUntilLabel(a)}</div>}
      {a?.status === 'cancelled' && <div className="muted">was {formatStart(a.start)}</div>}
      {blocked && <div className="err">{r.blockers.length} blocker{r.blockers.length === 1 ? '' : 's'} outstanding</div>}
    </div>
  );
}
