/**
 * Transactional outbox for the mock Epic receiver (docs/08).
 * Stable keys: referral:<id>:initial, referral:<id>:auth-approved, referral:<id>:hold:<n>.
 * Dispatched payloads are immutable; an unsent payload is refreshed if state changes first
 * (e.g. approval arrives before dispatch -> single initial message carrying approval).
 */
import { type DB, nowIso, uuid } from '../db';
import { buildHl7, type EpicPayload } from './hl7';
import { audit } from '../services/audit';
import type { Json } from '../adapter';

interface AssessmentRow {
  priority: string; exact_plan: string | null; procedure: string | null; pa_requirement: string; pa_state: string; scheduling_eligible: number; non_pa_gates_pass: number;
  early_ehr_policy_reference: string | null; evaluation_id: string;
}
export interface EventRow {
  id: string; referral_id: string; event_type: 'initial' | 'auth_approved' | 'hold_update'; idempotency_key: string; payload_json: string; hl7_message: string;
  status: 'queued' | 'held' | 'sending' | 'acknowledged' | 'failed'; created_at: string; first_dispatched_at: string | null; next_attempt_at: string | null;
  acknowledged_at: string | null; last_error: string | null; external_id: string | null;
}

export const eventsFor = (db: DB, referralId: string) => db.prepare('SELECT * FROM epic_events WHERE referral_id=? ORDER BY created_at, rowid').all(referralId) as EventRow[];

/** Gate view derived from the latest committed assessment. */
export function epicGateView(db: DB, referralId: string) {
  const a = db.prepare('SELECT * FROM assessment WHERE referral_id=?').get(referralId) as AssessmentRow | undefined;
  if (!a) return null;
  const paOk = a.pa_state === 'approved' || a.pa_state === 'not_required';
  const early = a.pa_state === 'pending' && !!a.early_ehr_policy_reference;
  return { a, initialAllowed: !!a.non_pa_gates_pass && (paOk || early), approvalAllowed: !!a.non_pa_gates_pass && a.pa_state === 'approved', schedulingEligible: !!a.scheduling_eligible };
}

function buildPayload(db: DB, referralId: string, type: EpicPayload['message_type'], externalId: string | null, holdReasons: string[]): EpicPayload {
  const view = epicGateView(db, referralId)!;
  const a = view.a;
  const ref = db.prepare('SELECT r.id, p.fixture_key FROM referrals r JOIN incoming_packets p ON p.id=r.packet_id WHERE r.id=?').get(referralId) as { id: string; fixture_key: string };
  const snap = db.prepare("SELECT details_json FROM rule_results WHERE evaluation_id=? AND rule_code='SNAPSHOT'").get(a.evaluation_id) as { details_json: string };
  const s = JSON.parse(snap.details_json) as { identity: { name: string | null; dob: string | null; mrn: string | null; memberId: string | null }; epic: { gatesChecked: EpicPayload['gates_checked'] } };
  const order = db
    .prepare("SELECT field_key, normalized_value FROM observations o WHERE referral_id=? AND group_key LIKE 'order:%' AND field_key IN ('order.indication','order.provider','order.date') AND NOT EXISTS (SELECT 1 FROM observations x WHERE x.supersedes_id=o.id)")
    .all(referralId) as { field_key: string; normalized_value: string | null }[];
  const ov = (k: string) => {
    const r = order.find((o) => o.field_key === k);
    return r?.normalized_value ? (JSON.parse(r.normalized_value) as string) : null;
  };
  const payer = db.prepare("SELECT reference FROM decision_events WHERE referral_id=? AND kind='payer' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(referralId) as { reference: string | null } | undefined;
  const eligible = type === 'hold_update' && holdReasons.length ? false : view.schedulingEligible;
  return {
    message_type: type,
    work_item: 'Outpatient stress echocardiogram order (EHR work item; not an appointment)',
    receiving_system: 'Epic (mock receiver — simulated, not a real interface)',
    referral_id: referralId,
    fixture_key: ref.fixture_key,
    placer_order_id: `NPW-${referralId.slice(0, 8).toUpperCase()}`,
    external_order_id: externalId,
    patient: { name: s.identity.name, dob: s.identity.dob, mrn: s.identity.mrn, member_id: s.identity.memberId },
    order: { procedure: a.procedure, indication: ov('order.indication'), provider: ov('order.provider'), signed_date: ov('order.date') },
    clinical_priority: a.priority,
    exact_plan: a.exact_plan,
    pa: { requirement: a.pa_requirement, state: a.pa_state, reference: a.pa_state === 'approved' ? (payer?.reference ?? null) : null },
    scheduling_eligible: eligible,
    scheduling_hold: !eligible,
    hold_action: type === 'hold_update' ? (holdReasons.length ? 'hold' : 'release') : null,
    hold_reasons: holdReasons.length ? holdReasons : eligible ? [] : [a.pa_state === 'pending' ? 'PA pending — receiver must hold scheduling (early EHR receipt is not scheduling permission)' : 'Scheduling not eligible'],
    early_ehr_policy_reference: a.pa_state === 'pending' ? a.early_ehr_policy_reference : null,
    gates_checked: s.epic.gatesChecked,
    generated_at: nowIso(),
    simulated: true,
  };
}

function insertEvent(db: DB, referralId: string, type: EventRow['event_type'], key: string, payload: EpicPayload, actor: string): void {
  const id = uuid();
  db.prepare('INSERT INTO epic_events(id, referral_id, event_type, idempotency_key, payload_json, hl7_message, status, created_at, next_attempt_at) VALUES (?,?,?,?,?,?,?,?,?)').run(
    id, referralId, type, key, JSON.stringify(payload), buildHl7(payload, key), 'queued', nowIso(), nowIso(),
  );
  audit(db, { referralId, actor, entityType: 'epic_event', entityId: id, action: 'epic.event_queued', after: { key, type, pa_state: payload.pa.state, scheduling_eligible: payload.scheduling_eligible } as unknown as Json });
}

const parsePayload = (e: EventRow) => JSON.parse(e.payload_json) as EpicPayload;

/**
 * Whether the receiver is (or is about to be) under a hold caused by a failed transmission
 * gate, after applying every non-cancelled event in order (dispatched or still queued).
 * Cancelled (status 'held') events are ignored. A hold sent only because the PA approval no
 * longer applies has every transmission gate passing, so it is not a gate hold.
 */
function intendedGateHold(events: EventRow[]): boolean {
  let held = false;
  for (const e of events) {
    if (e.status === 'held') continue;
    if (e.event_type !== 'hold_update') {
      held = false;
      continue;
    }
    const p = parsePayload(e);
    held = p.hold_action === 'hold' && p.gates_checked.some((g) => !g.pass);
  }
  return held;
}

/** The last non-cancelled message: what the receiver will believe once the outbox drains. */
const intendedLast = (events: EventRow[]): EpicPayload | null => {
  const live = events.filter((e) => e.status !== 'held').at(-1);
  return live ? parsePayload(live) : null;
};

/** Cancel queued, never-dispatched messages that no longer reflect the referral. */
function cancelUnsent(db: DB, referralId: string, actor: string, which: (e: EventRow, p: EpicPayload) => boolean, reason: string): string[] {
  const out: string[] = [];
  for (const e of eventsFor(db, referralId)) {
    if (e.first_dispatched_at || e.status !== 'queued' || !which(e, parsePayload(e))) continue;
    db.prepare("UPDATE epic_events SET status='held', last_error=? WHERE id=?").run(reason, e.id);
    audit(db, { referralId, actor, entityType: 'epic_event', entityId: e.id, action: 'epic.event_held', reason });
    out.push(`${e.event_type} event held before dispatch`);
  }
  return out;
}

function insertHoldUpdate(db: DB, referralId: string, externalId: string | null, reasons: string[], actor: string): void {
  const n = eventsFor(db, referralId).filter((e) => e.event_type === 'hold_update').length + 1;
  insertEvent(db, referralId, 'hold_update', `referral:${referralId}:hold:${n}`, buildPayload(db, referralId, 'hold_update', externalId, reasons), actor);
}

function refreshUnsent(db: DB, referralId: string, e: EventRow, type: EpicPayload['message_type'], externalId: string | null, actor: string): boolean {
  const p = buildPayload(db, referralId, type, externalId, []);
  const old = parsePayload(e);
  if (e.status !== 'held' && old.pa.state === p.pa.state && old.pa.reference === p.pa.reference && old.scheduling_eligible === p.scheduling_eligible) return false;
  db.prepare("UPDATE epic_events SET payload_json=?, hl7_message=?, status='queued', next_attempt_at=?, last_error=NULL WHERE id=?").run(JSON.stringify(p), buildHl7(p, e.idempotency_key), nowIso(), e.id);
  audit(db, { referralId, actor, entityType: 'epic_event', entityId: e.id, action: 'epic.payload_refreshed', before: { pa_state: old.pa.state, status: e.status }, after: { pa_state: p.pa.state, scheduling_eligible: p.scheduling_eligible }, reason: 'Unsent payload refreshed before dispatch' });
  return true;
}

/** Reconcile outbox with current gates. Runs inside the caller's transaction. Returns change notes. */
export function reconcileEpic(db: DB, referralId: string, actor: string): string[] {
  const notes: string[] = [];
  const view = epicGateView(db, referralId);
  if (!view) return notes;
  const events = eventsFor(db, referralId);
  const initial = events.find((e) => e.event_type === 'initial');
  const approval = events.find((e) => e.event_type === 'auth_approved');
  const holds = db.prepare('SELECT code, reason FROM holds WHERE referral_id=? AND closed_at IS NULL AND blocks_ehr=1').all(referralId) as { code: string; reason: string }[];

  if (view.initialAllowed) {
    // Withdraw unsent messages that no longer describe the referral.
    if (!view.schedulingEligible) notes.push(...cancelUnsent(db, referralId, actor, (e, p) => e.event_type !== 'initial' && p.scheduling_eligible, 'Withdrawn before dispatch: scheduling readiness no longer applies'));
    else notes.push(...cancelUnsent(db, referralId, actor, (e, p) => e.event_type === 'hold_update' && p.hold_action === 'hold', 'Cancelled before dispatch: referral is ready again'));

    if (!initial) {
      insertEvent(db, referralId, 'initial', `referral:${referralId}:initial`, buildPayload(db, referralId, 'initial', null, []), actor);
      notes.push(`Initial EHR work item queued (PA ${view.a.pa_state}, schedulingEligible=${view.schedulingEligible})`);
    } else if (!initial.first_dispatched_at && (initial.status === 'queued' || initial.status === 'held')) {
      if (refreshUnsent(db, referralId, initial, 'initial', null, actor)) notes.push('Unsent initial payload refreshed');
    }
    // Approval update: only after initial ACK and only if the initial payload lacked approval.
    if (initial?.status === 'acknowledged' && view.approvalAllowed && !approval) {
      if (parsePayload(initial).pa.state !== 'approved') {
        insertEvent(db, referralId, 'auth_approved', `referral:${referralId}:auth-approved`, buildPayload(db, referralId, 'auth_approved', initial.external_id, []), actor);
        notes.push('Authorization-approved update queued (correlated to initial external order ID)');
      }
    }
    if (approval && !approval.first_dispatched_at && view.approvalAllowed && refreshUnsent(db, referralId, approval, 'auth_approved', initial?.external_id ?? null, actor)) {
      notes.push('Unsent approval update refreshed');
    }
    if (initial?.first_dispatched_at) {
      // Gates pass again: cancel an unsent gate hold, or release one the receiver already has.
      if (intendedGateHold(events)) {
        notes.push(...cancelUnsent(db, referralId, actor, (e) => e.event_type === 'hold_update', 'Cancelled before dispatch: gates pass again'));
        if (intendedGateHold(eventsFor(db, referralId))) {
          insertHoldUpdate(db, referralId, initial.external_id, [], actor);
          notes.push('Hold-release update queued');
        }
      }
      // Readiness must match what the receiver was last told.
      const current = eventsFor(db, referralId);
      const last = intendedLast(current);
      const approvalKeyUsed = current.some((e) => e.event_type === 'auth_approved') || parsePayload(initial).pa.state === 'approved';
      if (last?.scheduling_eligible && !view.schedulingEligible) {
        const reason = 'Prior authorization approval no longer applies; receiver must hold scheduling';
        insertHoldUpdate(db, referralId, initial.external_id, [reason], actor);
        audit(db, { referralId, actor, entityType: 'referral', entityId: referralId, action: 'epic.post_send_blocker', reason: `${reason} (hold update queued)` });
        notes.push('Readiness withdrawn: hold update queued for receiver');
      } else if (last && !last.scheduling_eligible && view.schedulingEligible && approvalKeyUsed) {
        insertHoldUpdate(db, referralId, initial.external_id, [], actor);
        notes.push('Readiness update queued (hold released)');
      }
    }
  } else {
    const reasons = holds.length ? holds.map((h) => `${h.code}: ${h.reason.slice(0, 160)}`) : ['Gates no longer pass'];
    notes.push(...cancelUnsent(db, referralId, actor, (e, p) => e.event_type !== 'hold_update' || p.hold_action === 'release' || p.scheduling_eligible, `Held before dispatch: ${reasons.join(' | ')}`));
    // A new blocker after ACK: never leave the receiver believing the item is schedulable/active.
    if (initial?.first_dispatched_at && !intendedGateHold(eventsFor(db, referralId))) {
      insertHoldUpdate(db, referralId, initial.external_id, reasons, actor);
      audit(db, { referralId, actor, entityType: 'referral', entityId: referralId, action: 'epic.post_send_blocker', reason: `New blocker after EHR transmission; hold update queued and IT/clinical review required: ${reasons.join(' | ')}` });
      notes.push('Post-transmission blocker: hold update queued for receiver; IT/clinical review logged');
    }
  }
  return notes;
}
