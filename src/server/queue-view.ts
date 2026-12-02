/**
 * Read-side view model for referral workqueue rows and the preview sidebar. Explanations come
 * from the committed evaluation; nothing here decides gates or queue membership.
 */
import type { DB } from './db';
import { listReferrals, workqueue, type ReferralRow } from './queries';
import { priorityRank } from './rules/engine';
import { isQueueWork } from '../lib/queues';
import { PRIORITY_RULE, QUEUE_LABEL, ROLE_OWNER, authorizationStatus, holdLabel, plainText, shortAction, shortHold, taskInfo, taskTitle } from '../lib/labels';
import type { QueueKind, ReferralRowView, TaskView, BlockerView } from '../lib/queue-types';
import { appointmentsByReferral } from './appointments-view';
import { administrativeReadiness, schedulingReadiness } from './services/readiness';
import { issueCategory, paBucket } from '../lib/focus';

/** First sentences of an engine explanation, for previews. The full text is on the task card. */
export function concise(text: string, max = 190): string {
  const sentences = plainText(text).split(/(?<=\.)\s+(?=[A-Z])/);
  let out = sentences[0] ?? '';
  for (const s of sentences.slice(1)) {
    if (out.length + s.length + 1 > max) break;
    out += ` ${s}`;
  }
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out;
}

/** One short reason for clinical review, taken from the triggered priority rule. */
export function clinicalReason(priority: string, explanation: string): string {
  const rule = PRIORITY_RULE[priority];
  const hit = priority === 'urgent' ? /because of (.*?)\. Notify/.exec(explanation) : priority === 'expedited' ? /documents (.*?)\. Route/.exec(explanation) : null;
  const body = (hit ? hit[1] : concise(explanation, 120)).replace(/\s*\((?:p\.|within )[^)]*\)/g, '');
  const prefix = priority === 'urgent' ? 'Urgent request: ' : priority === 'expedited' ? 'Expedited: ' : '';
  return `${rule} · ${prefix}${hit ? body : body.charAt(0).toUpperCase() + body.slice(1)}`;
}

interface TaskRow { id: string; referral_id: string; task_key: string; queue: string; owner_role: string; assigned_to: string | null; action: string; status: string }
interface HoldRow { referral_id: string; code: string; owner_role: string; blocks_pa: number; blocks_ehr: number; blocks_scheduling: number }
interface ResultRow { referral_id: string; rule_code: string; outcome: string; explanation: string; details_json: string | null }

const QUEUE_ORDER = ['clinical', 'intake', 'authorization'];

function toViews(db: DB, referrals: ReferralRow[]): ReferralRowView[] {
  const tasks = db.prepare("SELECT id, referral_id, task_key, queue, owner_role, assigned_to, action, status FROM tasks WHERE status<>'closed' ORDER BY created_at, rowid").all() as TaskRow[];
  const holds = db.prepare('SELECT referral_id, code, owner_role, blocks_pa, blocks_ehr, blocks_scheduling FROM holds WHERE closed_at IS NULL ORDER BY opened_at, rowid').all() as HoldRow[];
  const results = db
    .prepare('SELECT a.referral_id, rr.rule_code, rr.outcome, rr.explanation, rr.details_json FROM rule_results rr JOIN assessment a ON a.evaluation_id=rr.evaluation_id')
    .all() as ResultRow[];
  const appointments = appointmentsByReferral(db, new Map(referrals.map((r) => [r.id, !!r.scheduling_eligible])));

  const transmitted = new Set((db.prepare("SELECT DISTINCT referral_id FROM epic_events WHERE event_type='initial' AND status='acknowledged'").all() as { referral_id: string }[]).map((x) => x.referral_id));

  return referrals.map((r) => {
    const mine = results.filter((x) => x.referral_id === r.id);
    const result = (code: string) => mine.find((x) => x.rule_code === code);
    const snapshot = JSON.parse(result('SNAPSHOT')?.details_json ?? '{}') as { assessment?: { paPrepReady?: boolean; planRule?: string | null } };
    const blockers: BlockerView[] = holds
      .filter((h) => h.referral_id === r.id)
      // Authorization holds depend on the others, so list them last.
      .sort((a, b) => Number(a.code.startsWith('PA_')) - Number(b.code.startsWith('PA_')))
      .map((h) => ({
        code: h.code, short: shortHold(h.code), label: holdLabel(h.code), ownerRole: ROLE_OWNER[h.owner_role],
        blocks: [h.blocks_pa && 'PA', h.blocks_ehr && 'EHR', h.blocks_scheduling && 'scheduling'].filter(Boolean) as string[],
      }));
    const conflict = r.identity_state === 'verified' ? null : r.identity_conflicts.map((c) => `${c.label}: ${c.values.join(' vs ')}`).join('; ') || null;

    const explain = (t: TaskRow): string => {
      const key = t.task_key.split(':')[1];
      const rule = taskInfo(t.task_key).rule;
      if (key === 'identity-verification') return conflict ? `Conflicting ${conflict}. No value is auto-selected.` : 'Identity evidence is missing or was corrected and needs verification.';
      if (key === 'clinical-review') return concise(result(PRIORITY_RULE[r.priority])?.explanation ?? '');
      if (key === 'plan-verification') return 'Insurance sources do not agree on one exact product, so the PA requirement is unknown.';
      if (key === 'pa-request') return t.status === 'blocked' ? 'PA is required but cannot be prepared until upstream blockers are resolved.' : `PA is required for ${r.exact_plan}; no payer decision is recorded.`;
      if (key === 'pa-denied-review') return 'A simulated payer denial is recorded and needs manual review.';
      return concise(result(rule ?? '')?.explanation ?? '');
    };
    const views: TaskView[] = tasks
      .filter((t) => t.referral_id === r.id)
      .sort((a, b) => Number(a.status === 'blocked') - Number(b.status === 'blocked') || QUEUE_ORDER.indexOf(a.queue) - QUEUE_ORDER.indexOf(b.queue))
      .map((t) => ({
        id: t.id, key: t.task_key, queue: t.queue, ownerRole: t.owner_role, assignedTo: t.assigned_to, status: t.status,
        title: taskTitle(t.task_key),
        rule: t.task_key.endsWith(':clinical-review') ? PRIORITY_RULE[r.priority] : (taskInfo(t.task_key).rule ?? (t.queue === 'authorization' ? (snapshot.assessment?.planRule ?? null) : null)),
        explanation: explain(t),
        nextAction: shortAction(t.task_key, t.action),
      }));

    const queueNames = r.queues.slice().sort((a, b) => QUEUE_ORDER.indexOf(a) - QUEUE_ORDER.indexOf(b)).map((q) => QUEUE_LABEL[q]);
    const next = views.find((t) => t.status !== 'blocked');
    const actionable = views.filter(isQueueWork);
    const appt = appointments.get(r.id) ?? null;
    const focus = [
      actionable.length > 0 && 'work:actionable',
      (actionable.length > 0 || blockers.length > 0 || views.length > 0) && 'work:outstanding',
      actionable.length > 0 && !actionable.some((t) => t.assignedTo) && 'work:unassigned',
      actionable.length === 0 && (blockers.length > 0 || views.length > 0) && 'work:waiting',
      `pa:${paBucket(r.pa_requirement, r.pa_state, !!snapshot.assessment?.paPrepReady)}`,
      administrativeReadiness(db, r.id)?.ready && 'stage:admin_ready',
      schedulingReadiness(db, r.id)?.ready && 'stage:scheduling_ready',
      transmitted.has(r.id) && 'stage:transmitted',
      appt && appt.status !== 'cancelled' && 'stage:appointment',
      ...new Set(blockers.map((b) => `issue:${issueCategory(b.code)}`)),
    ].filter(Boolean) as string[];
    return {
      focus,
      id: r.id,
      fixtureKey: r.fixture_key,
      packetId: r.packet_label.startsWith('(') ? 'No packet ID' : r.packet_label,
      patient: r.patient_name ?? '(name unverified)',
      identityConflict: conflict,
      priority: r.priority,
      priorityRank: priorityRank(r.priority),
      procedure: r.procedure ?? '—',
      plan: r.exact_plan ?? 'Plan unconfirmed',
      age: r.age_business_days,
      workflowStatus: queueNames.length ? queueNames.join(', ') : r.scheduling_eligible ? 'Handed off to EHR' : 'Waiting on blockers',
      blockers,
      tasks: views,
      nextAction: next?.nextAction ?? (r.scheduling_eligible ? 'None — EHR handoff' : '—'),
      owner: next ? ROLE_OWNER[next.ownerRole] : '—',
      authorization: authorizationStatus(r.pa_requirement, r.pa_state, !!snapshot.assessment?.paPrepReady),
      clearance: r.clinical_clearance,
      clinicalReason: r.priority === 'routine' ? null : clinicalReason(r.priority, result(PRIORITY_RULE[r.priority])?.explanation ?? ''),
      ready: !!r.scheduling_eligible,
      ehrStatus: r.ehr_status,
      appointment: appt,
    };
  });
}

/** Rows in the approved default order: priority, then oldest first. One row per referral. */
export function queueRows(db: DB, kind: QueueKind): ReferralRowView[] {
  const referrals = listReferrals(db);
  return toViews(db, kind === 'referrals' ? referrals : workqueue(db, kind, referrals).map((r) => r.referral));
}
