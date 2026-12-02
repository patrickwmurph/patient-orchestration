/**
 * Evaluation service: builds engine input from committed evidence + explicit decisions,
 * runs the pure engine, and persists evaluation, rule results/evidence, latest assessment,
 * holds, tasks and Epic outbox changes. MUST run inside the caller's transaction so that
 * evidence, assessment, tasks and outbox commit atomically (docs/02).
 */
import { config } from '../config';
import { type DB, nowIso, uuid } from '../db';
import type { Json } from '../adapter';
import { evaluate } from '../rules/engine';
import type { DecisionInput, EngineOutput, Fact, IdentityResolutionInput } from '../rules/types';
import { audit } from './audit';
import { reconcileEpic } from '../epic/outbox';
import { recordReadinessChange } from './readiness';
import { isQueueWork } from '../../lib/queues';

interface ObsRow {
  id: string; source_key: string; group_key: string; field_key: string; normalized_value: string | null; page: number | null;
  origin: Fact['origin']; issuer_scope: string | null; supersedes_id: string | null; created_at: string;
}

export function loadEvidence(db: DB, referralId: string): { effective: Fact[]; supersededIdentity: Fact[]; all: ObsRow[] } {
  const all = db.prepare('SELECT id, source_key, group_key, field_key, normalized_value, page, origin, issuer_scope, supersedes_id, created_at FROM observations WHERE referral_id=? ORDER BY rowid').all(referralId) as ObsRow[];
  const supersededIds = new Set(all.map((o) => o.supersedes_id).filter((x): x is string => !!x));
  const toFact = (o: ObsRow): Fact => ({
    id: o.id, sourceKey: o.source_key, groupKey: o.group_key, fieldKey: o.field_key,
    value: o.normalized_value === null ? null : (JSON.parse(o.normalized_value) as Json), page: o.page, origin: o.origin, issuerScope: o.issuer_scope,
  });
  const effective = all.filter((o) => !supersededIds.has(o.id)).map(toFact);
  const supersededIdentity = all.filter((o) => supersededIds.has(o.id) && o.group_key.startsWith('identity:')).map(toFact);
  return { effective, supersededIdentity, all };
}

export function latestResolution(db: DB, referralId: string): IdentityResolutionInput | null {
  const r = db.prepare('SELECT * FROM identity_resolutions WHERE referral_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(referralId) as
    | { id: string; decision: IdentityResolutionInput['decision']; evidence_fingerprint: string; evidence_json: string; actor: string; created_at: string }
    | undefined;
  if (!r) return null;
  const ev = JSON.parse(r.evidence_json) as { accepted: Record<string, string>; acknowledged_observation_ids: string[] };
  return { id: r.id, decision: r.decision, fingerprint: r.evidence_fingerprint, accepted: ev.accepted ?? {}, acknowledgedFactIds: ev.acknowledged_observation_ids ?? [], actor: r.actor, createdAt: r.created_at };
}

export function latestDecision(db: DB, referralId: string, kind: 'payer' | 'clinical'): DecisionInput | null {
  const r = db.prepare('SELECT * FROM decision_events WHERE referral_id=? AND kind=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(referralId, kind) as
    | { id: string; decision: string; evidence_fingerprint: string; actor: string; actor_role: string; created_at: string; reference: string | null }
    | undefined;
  if (!r) return null;
  return { id: r.id, kind, decision: r.decision, fingerprint: r.evidence_fingerprint, actor: r.actor, actorRole: r.actor_role, createdAt: r.created_at, reference: r.reference };
}

/** Run the engine on current committed state without persisting (used for previews/validation). */
export function computeCurrent(db: DB, referralId: string): EngineOutput {
  const ev = loadEvidence(db, referralId);
  return evaluate({
    asOf: config.asOfDate,
    policyVersion: config.policyVersion,
    facts: ev.effective,
    supersededIdentityFacts: ev.supersededIdentity,
    identityResolution: latestResolution(db, referralId),
    clinicalDecision: latestDecision(db, referralId, 'clinical'),
    payerDecision: latestDecision(db, referralId, 'payer'),
    earlyEhrPolicy: config.earlyEhrPolicy,
  });
}

export interface EvaluationDiff {
  assessment: Record<string, { before: unknown; after: unknown }>;
  holdsOpened: string[];
  holdsClosed: string[];
  tasksOpened: string[];
  tasksClosed: string[];
  tasksChanged: string[];
  epic: string[];
}

interface AssessmentRow {
  identity_state: string; coverage_state: string; priority: string; exact_plan: string | null; procedure: string | null; pa_requirement: string;
  evidence_state: string; pa_state: string; clinical_clearance: string; admin_ready: number; admin_ready_at: string | null; scheduling_eligible: number;
  non_pa_gates_pass: number; early_ehr_policy_reference: string | null;
}

export function evaluateAndPersist(db: DB, referralId: string, trigger: string, actor: string): { evaluationId: string; output: EngineOutput; diff: EvaluationDiff } {
  if (!db.inTransaction) throw new Error('evaluateAndPersist must run inside a transaction');
  const now = nowIso();
  const output = computeCurrent(db, referralId);
  const ref = db.prepare('SELECT revision FROM referrals WHERE id=?').get(referralId) as { revision: number };

  // Evaluation snapshot + per-rule results + evidence links
  const evaluationId = uuid();
  db.prepare('INSERT INTO evaluations(id, referral_id, revision, policy_version, as_of_date, fingerprint, trigger_type, evaluated_at) VALUES (?,?,?,?,?,?,?,?)').run(
    evaluationId, referralId, ref.revision, output.policyVersion, output.asOf, output.fingerprints.evaluation, trigger, now,
  );
  const resultIds = new Map<string, string>();
  const insR = db.prepare('INSERT INTO rule_results(id, evaluation_id, rule_code, outcome, explanation, details_json) VALUES (?,?,?,?,?,?)');
  const insE = db.prepare('INSERT OR IGNORE INTO rule_evidence(result_id, observation_id, evidence_role) VALUES (?,?,?)');
  for (const r of output.results) {
    const id = uuid();
    resultIds.set(r.code, id);
    insR.run(id, evaluationId, r.code, r.outcome, r.explanation, JSON.stringify(r.details));
    for (const e of r.evidence) insE.run(id, e.factId, e.role);
  }
  // Snapshot of derived (non-rule) outputs for audit/explainability
  insR.run(uuid(), evaluationId, 'SNAPSHOT', 'recorded', 'Assessment, gates, Epic intent and fingerprints at this evaluation', JSON.stringify({ assessment: output.assessment, epic: output.epic, identity: output.identity, fingerprints: output.fingerprints } as unknown as Json));

  // Latest assessment
  const prev = db.prepare('SELECT * FROM assessment WHERE referral_id=?').get(referralId) as AssessmentRow | undefined;
  const a = output.assessment;
  const adminReadyAt = a.adminReady ? (prev?.admin_ready ? prev.admin_ready_at : now) : null;
  const next: AssessmentRow = {
    identity_state: a.identityState, coverage_state: a.coverageState, priority: a.priority, exact_plan: a.exactPlan, procedure: a.procedure,
    pa_requirement: a.paRequirement, evidence_state: a.evidenceState, pa_state: a.paState, clinical_clearance: a.clinicalClearance,
    admin_ready: a.adminReady ? 1 : 0, admin_ready_at: adminReadyAt, scheduling_eligible: a.schedulingEligible ? 1 : 0, non_pa_gates_pass: a.nonPaGatesPass ? 1 : 0,
    early_ehr_policy_reference: output.epic.earlyEhrPolicyReference,
  };
  db.prepare(
    `INSERT INTO assessment(referral_id, evaluation_id, identity_state, coverage_state, priority, exact_plan, procedure, pa_requirement, evidence_state, pa_state, clinical_clearance, admin_ready, admin_ready_at, scheduling_eligible, non_pa_gates_pass, early_ehr_policy_reference)
     VALUES (@referral_id, @evaluation_id, @identity_state, @coverage_state, @priority, @exact_plan, @procedure, @pa_requirement, @evidence_state, @pa_state, @clinical_clearance, @admin_ready, @admin_ready_at, @scheduling_eligible, @non_pa_gates_pass, @early_ehr_policy_reference)
     ON CONFLICT(referral_id) DO UPDATE SET evaluation_id=excluded.evaluation_id, identity_state=excluded.identity_state, coverage_state=excluded.coverage_state, priority=excluded.priority, exact_plan=excluded.exact_plan, procedure=excluded.procedure, pa_requirement=excluded.pa_requirement, evidence_state=excluded.evidence_state, pa_state=excluded.pa_state, clinical_clearance=excluded.clinical_clearance, admin_ready=excluded.admin_ready, admin_ready_at=excluded.admin_ready_at, scheduling_eligible=excluded.scheduling_eligible, non_pa_gates_pass=excluded.non_pa_gates_pass, early_ehr_policy_reference=excluded.early_ehr_policy_reference`,
  ).run({ referral_id: referralId, evaluation_id: evaluationId, ...next });

  const diff: EvaluationDiff = { assessment: {}, holdsOpened: [], holdsClosed: [], tasksOpened: [], tasksClosed: [], tasksChanged: [], epic: [] };
  for (const k of Object.keys(next) as (keyof AssessmentRow)[]) {
    if (k === 'admin_ready_at') continue;
    if (!prev || prev[k] !== next[k]) diff.assessment[k] = { before: prev ? prev[k] : null, after: next[k] };
  }

  // Holds: reconcile by code (all simultaneous holds visible)
  const openHolds = db.prepare('SELECT id, code FROM holds WHERE referral_id=? AND closed_at IS NULL').all(referralId) as { id: string; code: string }[];
  const wantHolds = new Map(output.holds.map((h) => [h.code, h]));
  for (const h of openHolds) {
    if (!wantHolds.has(h.code)) {
      db.prepare('UPDATE holds SET closed_at=? WHERE id=?').run(now, h.id);
      audit(db, { referralId, actor, entityType: 'hold', entityId: h.id, action: 'hold.closed', before: { code: h.code }, reason: `Resolved by evaluation (${trigger})` });
      diff.holdsClosed.push(h.code);
    }
  }
  const openCodes = new Set(openHolds.map((h) => h.code));
  for (const h of output.holds) {
    if (openCodes.has(h.code)) continue;
    const id = uuid();
    db.prepare('INSERT INTO holds(id, referral_id, result_id, code, reason, owner_role, blocks_pa, blocks_ehr, blocks_scheduling, opened_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(
      id, referralId, h.rule ? (resultIds.get(h.rule) ?? null) : null, h.code, h.reason, h.ownerRole, h.blocksPa ? 1 : 0, h.blocksEhr ? 1 : 0, h.blocksScheduling ? 1 : 0, now,
    );
    audit(db, { referralId, actor, entityType: 'hold', entityId: id, action: 'hold.opened', after: h });
    diff.holdsOpened.push(h.code);
  }

  // Tasks: deterministic keys; close obsolete with audit; reopen if recurring
  const activeTasks = db.prepare("SELECT * FROM tasks WHERE referral_id=? AND status<>'closed'").all(referralId) as {
    id: string; task_key: string; queue: string; action: string; priority: string; status: string; owner_role: string; assigned_to: string | null;
  }[];
  const want = new Map(output.tasks.map((t) => [t.key, t]));
  for (const t of activeTasks) {
    const spec = want.get(t.task_key);
    if (!spec) {
      db.prepare("UPDATE tasks SET status='closed', closed_at=?, updated_at=? WHERE id=?").run(now, now, t.id);
      audit(db, { referralId, actor, entityType: 'task', entityId: t.id, action: 'task.closed', before: { key: t.task_key, status: t.status }, reason: `Condition no longer present (${trigger})` });
      diff.tasksClosed.push(t.task_key);
      continue;
    }
    // Assignment survives re-evaluation: a claimed task that was blocked comes back as claimed.
    const status = spec.status === 'blocked' ? 'blocked' : t.assigned_to ? 'in_progress' : 'open';
    if (t.action !== spec.action || t.priority !== spec.priority || t.status !== status || t.queue !== spec.queue) {
      db.prepare('UPDATE tasks SET action=?, priority=?, status=?, queue=?, owner_role=?, result_id=?, updated_at=? WHERE id=?').run(
        spec.action, spec.priority, status, spec.queue, spec.ownerRole, spec.rule ? (resultIds.get(spec.rule) ?? null) : null, now, t.id,
      );
      audit(db, { referralId, actor, entityType: 'task', entityId: t.id, action: 'task.updated', before: { action: t.action, status: t.status, priority: t.priority }, after: { action: spec.action, status, priority: spec.priority } });
      diff.tasksChanged.push(spec.key);
    }
  }
  // Queues this referral had ever been in before this evaluation (to word "added" vs "returned").
  const priorQueues = new Set(
    (db.prepare("SELECT DISTINCT entity_id q FROM audit_events WHERE referral_id=? AND action IN ('queue.referral_added','queue.referral_returned')").all(referralId) as { q: string }[]).map((x) => x.q),
  );
  const activeKeys = new Set(activeTasks.map((t) => t.task_key));
  for (const spec of output.tasks) {
    if (activeKeys.has(spec.key)) continue;
    const id = uuid();
    const wasClosedBefore = !!db.prepare("SELECT 1 FROM tasks WHERE referral_id=? AND task_key=? AND status='closed'").get(referralId, spec.key);
    db.prepare('INSERT INTO tasks(id, referral_id, result_id, task_key, queue, owner_role, assigned_to, action, priority, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(
      id, referralId, spec.rule ? (resultIds.get(spec.rule) ?? null) : null, spec.key, spec.queue, spec.ownerRole, null, spec.action, spec.priority, spec.status, now, now,
    );
    audit(db, { referralId, actor, entityType: 'task', entityId: id, action: wasClosedBefore ? 'task.reopened' : 'task.opened', after: spec });
    diff.tasksOpened.push(spec.key);
  }

  // Queue membership changes are recorded as their own audit events (timeline).
  const queuesBefore = new Set(activeTasks.filter(isQueueWork).map((t) => t.queue));
  const queuesAfter = new Set<string>(output.tasks.filter(isQueueWork).map((t) => t.queue));
  for (const queue of queuesBefore) {
    if (!queuesAfter.has(queue)) audit(db, { referralId, actor, entityType: 'queue', entityId: queue, action: 'queue.referral_removed', before: { queue }, reason: 'No actionable work remains in this queue' });
  }
  for (const queue of queuesAfter) {
    if (!queuesBefore.has(queue)) audit(db, { referralId, actor, entityType: 'queue', entityId: queue, action: priorQueues.has(queue) ? 'queue.referral_returned' : 'queue.referral_added', after: { queue } });
  }

  // PRI-1: urgent notification recorded immediately in the mock, regardless of identity/coverage/PA.
  if (a.priority === 'urgent' && prev?.priority !== 'urgent') {
    audit(db, {
      referralId, actor: 'system', entityType: 'notification', entityId: referralId, action: 'clinical.urgent_notification',
      after: { recipient: 'Cardiology clinical triage owner (mock)', channel: 'mock notification — no real outreach', rule: 'PRI-1' },
      reason: 'PRI-1 urgent clinical review: notify immediately; do not wait for insurance or PA work',
    });
  }

  // Readiness history (D19): append only when readiness or scheduling blockers change.
  recordReadinessChange(db, referralId, trigger);

  // Epic outbox (same transaction; network happens later in the worker)
  diff.epic = reconcileEpic(db, referralId, actor);

  audit(db, {
    referralId, actor, entityType: 'evaluation', entityId: evaluationId, action: 'evaluation.completed',
    after: { trigger, policy: output.policyVersion, as_of: output.asOf, fingerprint: output.fingerprints.evaluation, diff },
  });
  return { evaluationId, output, diff };
}
