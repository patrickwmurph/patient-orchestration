/** Human-readable timeline built from recorded audit events and their outcomes. */
import { fieldLabel, formatValue, type Value } from '../lib/fields';
import { PRIORITY_LABEL, PRIORITY_RULE, QUEUE_LABEL, human, taskInfo, taskTitle } from '../lib/labels';
import { DEMO_ACTORS, ROLE_LABEL, ROLES } from '../lib/permissions';
import type { TimelineEntry } from '../lib/view-types';

export interface AuditRow { id: string; actor: string; entity_type: string; entity_id: string; action: string; before_json: string | null; after_json: string | null; reason: string | null; created_at: string }

type Json = Record<string, unknown>;
const parse = (s: string | null): Json => (s ? (JSON.parse(s) as Json) : {});

export function actorLabel(name: string): string {
  const role = ROLES.find((r) => DEMO_ACTORS[r] === name);
  if (role) return `${ROLE_LABEL[role]} (${name})`;
  return name === 'epic-worker' ? 'System (EHR sender)' : name === 'epic-inbound' ? 'Epic scheduling (simulated)' : name === 'system' ? 'System' : name;
}

const ASSESSMENT_LABEL: Record<string, string> = {
  identity_state: 'Identity', coverage_state: 'Coverage', priority: 'Clinical priority', exact_plan: 'Exact plan', procedure: 'Procedure', pa_requirement: 'PA requirement',
  evidence_state: 'Criteria evidence', pa_state: 'PA status', clinical_clearance: 'Clinical clearance', admin_ready: 'Administrative readiness', scheduling_eligible: 'Ready to Schedule',
};
const FLAGS = new Set(['admin_ready', 'scheduling_eligible']);
const stateText = (key: string, v: unknown) =>
  v === null || v === undefined ? 'none' : FLAGS.has(key) ? (v ? 'yes' : 'no') : key === 'priority' ? (PRIORITY_LABEL[String(v)] ?? String(v)) : human(String(v));

/** Actions that start a user operation; everything up to its evaluation belongs to it. */
const isPrimary = (action: string) => action === 'referral.imported' || action === 'evidence.corrected' || action === 'evidence.mock_supplement_added' || action === 'identity.verified' || action.startsWith('decision.');

const SUPPLEMENT_NAME: Record<string, string> = { benefits: 'benefits verification response', test: 'test report', history: 'prior-test history', order: 'stress-echo order', assessment: 'clinical assessment note' };

interface Ctx { taskKeys: Map<string, string> }

function standalone(r: AuditRow, ctx: Ctx): string | null {
  switch (r.action) {
    case 'task.claimed': return `Task claimed: ${taskTitle(ctx.taskKeys.get(r.entity_id) ?? '')}`;
    case 'task.released': return `Task released: ${taskTitle(ctx.taskKeys.get(r.entity_id) ?? '')}`;
    case 'note.added': return 'Note added';
    case 'epic.event_queued': return 'EHR work item queued (mock)';
    case 'epic.acknowledged': return 'EHR acknowledged receipt (mock)';
    case 'epic.delivery_failed': return 'EHR delivery failed — IT follow-up';
    case 'epic.manual_retry': return 'IT retried EHR delivery';
    case 'epic.event_held': return 'EHR message held before sending';
    case 'appointment.scheduled':
    case 'appointment.rescheduled':
    case 'appointment.cancelled': {
      const a = parse(r.after_json);
      const when = String(a.start ?? '').replace('T', ' ');
      const ready = a.scheduling_ready_at_event ? 'referral was Ready to Schedule' : 'referral was not Ready to Schedule';
      const verb = r.action === 'appointment.scheduled' ? `scheduled for ${when}` : r.action === 'appointment.rescheduled' ? `rescheduled from ${String(parse(r.before_json).start ?? '').replace('T', ' ')} to ${when}` : `for ${when} cancelled`;
      return `Epic appointment ${verb} (simulated; ${ready})`;
    }
    case 'handling.manual_recorded': {
      const a = parse(r.after_json);
      return `External administrative work recorded: ${a.minutes} min (${String(a.activity ?? '').replace(/_/g, ' ')}; manually reported)`;
    }
    default: return null;
  }
}

function describe(group: AuditRow[], ctx: Ctx): { headline: string; details: string[]; lead: AuditRow } {
  const primary = group.find((r) => isPrimary(r.action));
  const evaluation = group.find((r) => r.action === 'evaluation.completed');
  const lead = primary ?? evaluation ?? group[0];
  const diff = (parse(evaluation?.after_json ?? null).diff ?? {}) as { assessment?: Record<string, { before: unknown; after: unknown }> };
  const details: string[] = [];

  const keyOf = (r: AuditRow) => String(parse(r.action === 'task.closed' ? r.before_json : r.after_json).key ?? ctx.taskKeys.get(r.entity_id) ?? '');
  const closed = group.filter((r) => r.action === 'task.closed').map(keyOf);
  const opened = group.filter((r) => r.action === 'task.opened').map(keyOf);
  const reopened = group.filter((r) => r.action === 'task.reopened').map(keyOf);
  const newRules = new Set([...opened, ...reopened].map((k) => taskInfo(k).rule).filter(Boolean));

  const clearanceDropped = diff.assessment?.clinical_clearance?.after === 'not_required';
  const resolved: string[] = [];
  for (const k of closed) {
    const rule = taskInfo(k).rule;
    if (rule && newRules.has(rule)) details.push(`Reclassified: ${taskTitle(k)}`);
    else if (k.startsWith('auth:')) details.push(`Closed: ${taskTitle(k)}`);
    else if (k === 'clinical:clinical-review' && clearanceDropped) details.push('Closed: Clinical review — clearance no longer required');
    else {
      details.push(`Resolved: ${taskTitle(k)}`);
      if (rule) resolved.push(rule);
    }
  }
  for (const k of opened) details.push(`New task: ${taskTitle(k)}`);
  for (const k of reopened) details.push(`Reopened: ${taskTitle(k)}`);
  for (const r of group.filter((x) => x.action === 'task.updated')) {
    const [before, after] = [parse(r.before_json).status, parse(r.after_json).status];
    if (before === 'blocked' && after !== 'blocked') details.push(`Now ready to work: ${taskTitle(ctx.taskKeys.get(r.entity_id) ?? '')}`);
    if (before !== 'blocked' && after === 'blocked') details.push(`Blocked again: ${taskTitle(ctx.taskKeys.get(r.entity_id) ?? '')}`);
  }

  if (lead.action !== 'referral.imported') {
    for (const [k, v] of Object.entries(diff.assessment ?? {})) {
      if (ASSESSMENT_LABEL[k]) details.push(`${ASSESSMENT_LABEL[k]}: ${stateText(k, v.before)} → ${stateText(k, v.after)}`);
    }
  }
  for (const r of group) {
    if (r.action === 'queue.referral_added') details.push(`Added to ${QUEUE_LABEL[r.entity_id]}`);
    if (r.action === 'queue.referral_removed') details.push(`Referral removed from ${QUEUE_LABEL[r.entity_id]} — no actionable work remains there`);
    if (r.action === 'queue.referral_returned') {
      const why = [...reopened, ...opened].find((k) => k.startsWith(`${r.entity_id}:`));
      details.push(`Referral returned to ${QUEUE_LABEL[r.entity_id]}${why ? ` — ${taskTitle(why)} ${reopened.includes(why) ? 'reopened' : 'opened'}` : ''}`);
    }
    if (r.action === 'clinical.urgent_notification') details.push('Urgent notification to clinical triage recorded (mock)');
    if (r.action === 'epic.event_queued') details.push('EHR work item or update queued (mock)');
    if (r.action === 'epic.post_send_blocker') details.push('New blocker after EHR transmission — hold sent for review');
  }

  const after = parse(lead.after_json);
  const suffix = resolved.length ? ` — ${resolved.join(', ')} resolved` : '';
  let headline: string;
  if (lead.action === 'referral.imported') headline = 'Packet processed — left Incoming Documents';
  else if (lead.action === 'identity.verified') {
    headline = `Identity verification completed${suffix}`;
    for (const [k, v] of Object.entries((after.accepted ?? {}) as Record<string, string>)) details.unshift(`Accepted ${fieldLabel(k.split('|')[0])}: ${v}`);
  } else if (lead.action === 'evidence.corrected') {
    const before = parse(lead.before_json);
    const field = String(before.field);
    headline = `Evidence corrected: ${fieldLabel(field)}${suffix}`;
    details.unshift(`${fieldLabel(field)}: ${formatValue(before.value as Value, field)} → ${formatValue(after.value as Value, field)}`);
  } else if (lead.action === 'evidence.mock_supplement_added') {
    const kind = lead.entity_id.split(':')[0];
    const type = after['test.type'];
    const name = typeof type === 'string' ? `${formatValue(type, 'test.type').replace('Resting', 'resting').replace('Exercise', 'exercise')} report` : (SUPPLEMENT_NAME[kind] ?? kind);
    headline = `Supplemental ${name} received (mock)${suffix}`;
    if (after.received_from) details.unshift(`Received from: ${after.received_from}`);
  } else if (lead.action.startsWith('decision.clinical')) {
    const rule = PRIORITY_RULE[String(after.priority)] ?? 'clinical';
    headline = after.decision === 'cleared' ? `Clinical clearance recorded — ${rule} review completed (simulated)` : `Clinical hold recorded — ${rule} (simulated)`;
  } else if (lead.action.startsWith('decision.payer')) {
    headline = `Payer authorization ${after.decision} (simulated) — scheduling eligibility reevaluated`;
    if (after.reference) details.unshift(`Payer reference: ${after.reference}`);
  } else headline = `Referral reevaluated${suffix}`;

  return { headline, details, lead };
}

/** `rows` must be in recorded order (oldest first). Returns newest first. */
export function buildTimeline(rows: AuditRow[], taskKeys: Map<string, string>, technical: boolean): TimelineEntry[] {
  const ctx = { taskKeys };
  const out: TimelineEntry[] = [];
  const raw = (g: AuditRow[]) => (technical ? g.map((r) => ({ action: r.action, entity: `${r.entity_type}:${r.entity_id}`, before: r.before_json, after: r.after_json, reason: r.reason })) : null);
  let open: AuditRow[] = [];
  const flush = () => {
    if (!open.length) return;
    const { headline, details, lead } = describe(open, ctx);
    out.push({ id: lead.id, at: lead.created_at, actor: actorLabel(lead.actor), headline, details, reason: isPrimary(lead.action) && lead.action !== 'referral.imported' ? lead.reason : null, raw: raw(open) });
    open = [];
  };
  for (const r of rows) {
    const inEvaluation = /^(hold\.|task\.(opened|closed|updated|reopened)|queue\.|clinical\.urgent|evaluation\.)/.test(r.action);
    if (isPrimary(r.action)) {
      flush();
      open.push(r);
    } else if (inEvaluation || (open.length && /^epic\.(event_queued|payload_refreshed|event_held|post_send_blocker)$/.test(r.action))) {
      open.push(r);
      if (r.action === 'evaluation.completed') flush();
    } else {
      const headline = standalone(r, ctx);
      if (headline) out.push({ id: r.id, at: r.created_at, actor: actorLabel(r.actor), headline, details: [], reason: r.action === 'epic.manual_retry' || r.action.startsWith('appointment.') ? r.reason : null, raw: raw([r]) });
    }
  }
  flush();
  return out.reverse();
}
