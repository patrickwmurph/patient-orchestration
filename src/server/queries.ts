/** Read-side queries for the UI. Derived state always comes from the latest committed evaluation. */
import { businessDaysBetween as calendarBusinessDays } from '../lib/calendar';
import fs from 'node:fs';
import { config } from './config';
import { getDb, isInitialized, SetupError, type DB } from './db';
import { scanFixtures } from './services/stage';
import { simToday } from './services/sim-clock';
import { priorityRank } from './rules/engine';
import { IDENTITY_TYPE_LABEL } from './rules/rules';
import { shortAction } from '../lib/labels';
import { isQueueWork } from '../lib/queues';

export function dbStatus(): { ok: true; db: DB } | { ok: false; error: string } {
  try {
    if (!fs.existsSync(config.dbPath)) return { ok: false, error: `Database not found at ${config.dbPath}. Run: npm run db:init && npm run db:stage` };
    const db = getDb();
    if (!isInitialized(db)) return { ok: false, error: 'Database not initialized. Run: npm run db:init' };
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='readiness_history'").get()) {
      return { ok: false, error: 'Database schema predates the inbound appointment tables (D19). Reset the demo database: npm run db:reset -- --yes' };
    }
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='handling_segments'").get() || !db.prepare('SELECT 1 FROM sim_clock WHERE id=1').get()) {
      return { ok: false, error: 'Database schema predates the operational clock and KPI instrumentation (D20). Reset the demo database: npm run db:reset -- --yes' };
    }
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kpi_benchmarks'").get()) {
      return { ok: false, error: 'Database schema predates KPI benchmark settings (D23). Reset the demo database: npm run db:reset -- --yes' };
    }
    return { ok: true, db };
  } catch (e) {
    return { ok: false, error: e instanceof SetupError ? e.message : `Database error: ${(e as Error).message}` };
  }
}

/** Business days in [start, end) from the shared calendar (D20); never negative for aging. */
export function businessDaysBetween(startIso: string, endIso: string): number {
  return Math.max(0, calendarBusinessDays(startIso, endIso));
}

export interface ReferralRow {
  id: string; fixture_key: string; packet_label: string; received_at: string | null; revision: number;
  patient_name: string | null; patient_dob: string | null; identity_conflicts: { type: string; label: string; values: string[] }[];
  priority: string; identity_state: string; coverage_state: string; exact_plan: string | null; procedure: string | null;
  pa_requirement: string; pa_state: string; evidence_state: string; clinical_clearance: string; scheduling_eligible: number; admin_ready: number; non_pa_gates_pass: number;
  next_action: string | null; next_owner: string | null; ehr_status: string; open_task_count: number; hold_count: number; age_business_days: number | null; epic_status: string;
  queues: string[];
}

export function listReferrals(db: DB): ReferralRow[] {
  const rows = db
    .prepare(
      `SELECT r.id, p.fixture_key, r.received_at, r.revision, a.*, rr.details_json snapshot,
        (SELECT COUNT(*) FROM holds h WHERE h.referral_id=r.id AND h.closed_at IS NULL) hold_count
       FROM referrals r JOIN incoming_packets p ON p.id=r.packet_id JOIN assessment a ON a.referral_id=r.id
       LEFT JOIN rule_results rr ON rr.evaluation_id=a.evaluation_id AND rr.rule_code='SNAPSHOT'`,
    )
    .all() as (Record<string, unknown> & { id: string; snapshot: string; raw_manifest?: string })[];
  const tasks = db.prepare("SELECT referral_id, task_key, queue, owner_role, action, priority, status FROM tasks WHERE status<>'closed'").all() as { referral_id: string; task_key: string; queue: string; owner_role: string; action: string; priority: string; status: string }[];
  const epic = db.prepare('SELECT referral_id, event_type, status FROM epic_events ORDER BY created_at, rowid').all() as { referral_id: string; event_type: string; status: string }[];
  const packetIds = db.prepare("SELECT r.id, json_extract(r.raw_manifest, '$.referral.packet_id') pid FROM referrals r").all() as { id: string; pid: string | null }[];
  const pidMap = new Map(packetIds.map((p) => [p.id, p.pid]));
  const today = simToday(db); // operational aging (D20-H)
  const out = rows.map((r) => {
    const snap = JSON.parse(r.snapshot) as { identity: { name: string | null; dob: string | null; conflicts: { type: string; values: { value: string }[] }[] } };
    const t = tasks.filter((x) => x.referral_id === r.id).sort((a, b) => (a.status === 'blocked' ? 1 : 0) - (b.status === 'blocked' ? 1 : 0) || priorityRank(a.priority) - priorityRank(b.priority) || queueRank(a.queue) - queueRank(b.queue));
    const ev = epic.filter((x) => x.referral_id === r.id);
    const names = snap.identity.name ?? (db.prepare("SELECT normalized_value v FROM observations WHERE referral_id=? AND field_key='patient.name' LIMIT 1").get(r.id) as { v: string } | undefined)?.v;
    return {
      ...(r as unknown as ReferralRow),
      packet_label: pidMap.get(r.id) ?? '(no packet ID in source)',
      patient_name: snap.identity.name ?? (names ? JSON.parse(names) : null),
      patient_dob: snap.identity.dob,
      identity_conflicts: snap.identity.conflicts.map((c) => ({ type: c.type, label: IDENTITY_TYPE_LABEL[c.type.split('|')[0]] ?? c.type, values: c.values.map((v) => v.value) })),
      next_action: (t[0] ? shortAction(t[0].task_key, t[0].action) : null) ?? (r.scheduling_eligible ? 'None — EHR handoff (mock)' : null),
      next_owner: t[0]?.owner_role ?? null,
      open_task_count: t.length,
      age_business_days: r.received_at ? businessDaysBetween(String(r.received_at), today) : null,
      epic_status: ev.length ? ev.map((e) => `${e.event_type}:${e.status}`).join(', ') : 'not sent',
      ehr_status: ehrStatus(ev, !!r.scheduling_eligible),
      queues: [...new Set(t.filter(isQueueWork).map((x) => x.queue))],
    } as ReferralRow;
  });
  return out.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || (b.age_business_days ?? 0) - (a.age_business_days ?? 0) || a.fixture_key.localeCompare(b.fixture_key));
}

/** Referral-level EHR handoff status in plain words (message detail stays in the IT view). */
export function ehrStatus(events: { status: string | null }[], schedulingEligible: boolean): string {
  if (!events.length) return 'Not sent';
  const live = events.filter((e) => e.status !== 'held');
  if (!live.length) return 'Held before sending';
  if (live.some((e) => e.status === 'failed')) return 'Delivery failed (IT follow-up)';
  const sent = live.every((e) => e.status === 'acknowledged') ? 'Received by EHR (mock)' : 'Sending to EHR (mock)';
  return schedulingEligible ? sent : `${sent} · scheduling hold`;
}

const queueRank = (q: string) => ({ clinical: 0, intake: 1, authorization: 2 })[q] ?? 9;

export interface QueueTask {
  id: string; referral_id: string; task_key: string; queue: string; owner_role: string; assigned_to: string | null; action: string; priority: string; status: string; created_at: string;
}

export function queueTasks(db: DB, queue: string): QueueTask[] {
  return (db.prepare("SELECT * FROM tasks WHERE queue=? AND status<>'closed'").all(queue) as QueueTask[])
    .filter(isQueueWork)
    .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.created_at.localeCompare(b.created_at));
}

export interface WorkqueueRow {
  referral: ReferralRow;
  /** Actionable tasks for this referral in this queue (blocked tasks are not queue work). */
  tasks: QueueTask[];
  claimed: boolean;
}

/** One row per referral per queue; individual task records are preserved and listed within the row. */
export function workqueue(db: DB, queue: string, referrals: ReferralRow[] = listReferrals(db)): WorkqueueRow[] {
  const byReferral = new Map<string, QueueTask[]>();
  for (const t of queueTasks(db, queue)) byReferral.set(t.referral_id, [...(byReferral.get(t.referral_id) ?? []), t]);
  return referrals // already sorted by priority, then oldest first
    .filter((r) => byReferral.has(r.id))
    .map((referral) => {
      const tasks = byReferral.get(referral.id)!;
      return { referral, tasks, claimed: tasks.some((t) => !!t.assigned_to) };
    });
}

export const TASK_QUEUES = ['intake', 'clinical', 'authorization'] as const;

export interface QueueStats {
  key: 'incoming' | 'referrals' | (typeof TASK_QUEUES)[number];
  active: number;
  /** null = not meaningful or not supported by the data model. */
  urgent: number | null;
  expedited: number | null;
  unassigned: number | null;
  oldestAge: number | null;
}

export function queueOverview(db: DB): { queues: QueueStats[]; schedulingEligible: number } {
  const referrals = listReferrals(db);
  const oldest = (ages: (number | null)[]) => {
    const known = ages.filter((a): a is number => a !== null);
    return known.length ? Math.max(...known) : null;
  };
  const stats = (key: QueueStats['key'], rows: ReferralRow[], unassigned: number | null): QueueStats => ({
    key,
    active: rows.length,
    urgent: rows.filter((r) => r.priority === 'urgent').length,
    expedited: rows.filter((r) => r.priority === 'expedited').length,
    unassigned,
    oldestAge: oldest(rows.map((r) => r.age_business_days)),
  });
  const packets = incomingPackets(db).active;
  const incoming: QueueStats = {
    key: 'incoming',
    active: packets.length,
    urgent: null, // priority is unknown until a packet is processed
    expedited: null,
    unassigned: null,
    oldestAge: oldest(packets.map((p) => (p.received_at ? businessDaysBetween(p.received_at, simToday(db)) : null))),
  };
  const taskQueues = TASK_QUEUES.map((q) => {
    const rows = workqueue(db, q, referrals);
    return stats(q, rows.map((r) => r.referral), rows.filter((r) => !r.claimed).length);
  });
  return { queues: [incoming, stats('referrals', referrals, null), ...taskQueues], schedulingEligible: referrals.filter((r) => r.scheduling_eligible).length };
}

export function incomingPackets(db: DB) {
  const rows = db.prepare('SELECT p.*, r.id referral_id FROM incoming_packets p LEFT JOIN referrals r ON r.packet_id=p.id ORDER BY p.fixture_key').all() as {
    id: string; fixture_key: string; pdf_path: string; json_path: string; pdf_hash: string; json_hash: string; status: string; received_at: string | null; loaded_at: string | null; last_error: string | null; referral_id: string | null;
  }[];
  const inv = scanFixtures();
  // Processed packets leave the active queue; their records are kept.
  return { rows, active: rows.filter((r) => r.status !== 'loaded'), processed: rows.filter((r) => r.status === 'loaded'), setupErrors: inv.errors, expected: config.expectedFixtureCount };
}

export function referralDetail(db: DB, id: string) {
  const ref = db.prepare('SELECT r.*, p.fixture_key, p.id packet_id, p.pdf_path FROM referrals r JOIN incoming_packets p ON p.id=r.packet_id WHERE r.id=?').get(id) as
    | { id: string; fixture_key: string; packet_id: string; pdf_path: string; revision: number; received_at: string | null; raw_manifest: string; created_at: string }
    | undefined;
  if (!ref) return null;
  const assessment = db.prepare('SELECT * FROM assessment WHERE referral_id=?').get(id) as Record<string, string | number | null>;
  const evaluation = db.prepare('SELECT * FROM evaluations WHERE id=?').get(assessment.evaluation_id) as Record<string, string | number>;
  const results = db.prepare("SELECT * FROM rule_results WHERE evaluation_id=? ORDER BY rowid").all(assessment.evaluation_id) as { id: string; rule_code: string; outcome: string; explanation: string; details_json: string }[];
  const evidence = db
    .prepare('SELECT re.result_id, re.evidence_role, o.id, o.field_key, o.group_key, o.page, o.origin, o.normalized_value FROM rule_evidence re JOIN observations o ON o.id=re.observation_id WHERE re.result_id IN (SELECT id FROM rule_results WHERE evaluation_id=?)')
    .all(assessment.evaluation_id) as { result_id: string; evidence_role: string; id: string; field_key: string; group_key: string; page: number | null; origin: string; normalized_value: string | null }[];
  const observations = db.prepare('SELECT o.*, d.kind doc_kind FROM observations o LEFT JOIN documents d ON d.id=o.document_id WHERE o.referral_id=? ORDER BY o.rowid').all(id) as {
    id: string; group_key: string; field_key: string; raw_value: string | null; normalized_value: string | null; page: number | null; origin: string; supersedes_id: string | null; actor: string | null; reason: string | null; created_at: string; issuer_scope: string | null; doc_kind: string | null; source_key: string;
  }[];
  const documents = db.prepare('SELECT * FROM documents WHERE referral_id=? ORDER BY page_start').all(id) as { id: string; kind: string; page_start: number; page_end: number }[];
  const holds = db.prepare('SELECT * FROM holds WHERE referral_id=? ORDER BY closed_at IS NOT NULL, opened_at').all(id) as { id: string; code: string; reason: string; owner_role: string; blocks_pa: number; blocks_ehr: number; blocks_scheduling: number; opened_at: string; closed_at: string | null }[];
  const tasks = db.prepare('SELECT * FROM tasks WHERE referral_id=? ORDER BY status=\'closed\', created_at').all(id) as QueueTask[];
  const decisions = db.prepare('SELECT * FROM decision_events WHERE referral_id=? ORDER BY created_at').all(id) as Record<string, string>[];
  const resolutions = db.prepare('SELECT * FROM identity_resolutions WHERE referral_id=? ORDER BY created_at').all(id) as Record<string, string>[];
  const auditRows = db.prepare('SELECT * FROM audit_events WHERE referral_id=? ORDER BY created_at, rowid').all(id) as { id: string; actor: string; entity_type: string; action: string; before_json: string | null; after_json: string | null; reason: string | null; created_at: string }[];
  const epicEvents = db.prepare('SELECT * FROM epic_events WHERE referral_id=? ORDER BY created_at, rowid').all(id) as Record<string, string | null>[];
  const attempts = db.prepare('SELECT a.* FROM epic_attempts a JOIN epic_events e ON e.id=a.event_id WHERE e.referral_id=? ORDER BY a.started_at').all(id) as Record<string, string | number | null>[];
  const receipts = db.prepare('SELECT r.* FROM epic_receipts r JOIN epic_events e ON e.idempotency_key=r.idempotency_key WHERE e.referral_id=?').all(id) as Record<string, string>[];
  const notes = db.prepare('SELECT * FROM notes WHERE referral_id=? ORDER BY created_at').all(id) as { actor: string; body: string; created_at: string }[];
  const evalCount = (db.prepare('SELECT COUNT(*) c FROM evaluations WHERE referral_id=?').get(id) as { c: number }).c;
  const manifest = JSON.parse(ref.raw_manifest) as { source_pages: { page_number: number; document_type: string; raw_text: string }[]; source_inventory: Record<string, boolean>; source_pdf: { filename: string; page_count: number } };
  return { ref, assessment, evaluation, evalCount, results, evidence, observations, documents, holds, tasks, decisions, resolutions, audit: auditRows, epicEvents, attempts, receipts, notes, manifest };
}

export function integrationLog(db: DB) {
  const events = db.prepare('SELECT e.*, p.fixture_key FROM epic_events e JOIN referrals r ON r.id=e.referral_id JOIN incoming_packets p ON p.id=r.packet_id ORDER BY e.created_at DESC, e.rowid DESC').all() as Record<string, string | null>[];
  const attempts = db.prepare('SELECT * FROM epic_attempts ORDER BY started_at DESC').all() as Record<string, string | number | null>[];
  const receipts = db.prepare('SELECT * FROM epic_receipts ORDER BY received_at DESC, rowid DESC').all() as Record<string, string>[];
  const failures = db.prepare("SELECT a.*, p.fixture_key FROM audit_events a LEFT JOIN referrals r ON r.id=a.referral_id LEFT JOIN incoming_packets p ON p.id=r.packet_id WHERE a.action IN ('epic.delivery_failed','epic.manual_retry','epic.post_send_blocker','epic.event_held','packet.load_failed','inbound.rejected','inbound.out_of_order','inbound.duplicate') ORDER BY a.created_at DESC").all() as Record<string, string | null>[];
  const inbound = db.prepare('SELECT m.*, p.fixture_key FROM inbound_messages m LEFT JOIN referrals r ON r.id=m.referral_id LEFT JOIN incoming_packets p ON p.id=r.packet_id ORDER BY m.received_at DESC, m.rowid DESC').all() as Record<string, string | null>[];
  const appointments = db.prepare('SELECT a.*, p.fixture_key FROM appointments a JOIN referrals r ON r.id=a.referral_id JOIN incoming_packets p ON p.id=r.packet_id ORDER BY a.scheduled_start').all() as Record<string, string | number | null>[];
  const appointmentEvents = db.prepare('SELECT e.*, a.external_appointment_id, p.fixture_key, m.message_control_id FROM appointment_events e JOIN appointments a ON a.id=e.appointment_id JOIN referrals r ON r.id=e.referral_id JOIN incoming_packets p ON p.id=r.packet_id JOIN inbound_messages m ON m.id=e.inbound_message_id ORDER BY e.recorded_at DESC, e.rowid DESC').all() as Record<string, string | number | null>[];
  return { events, attempts, receipts, failures, inbound, appointments, appointmentEvents };
}
