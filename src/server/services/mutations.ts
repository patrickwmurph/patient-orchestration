/**
 * Domain mutations. Each: role check -> transaction { revision check, append-only write,
 * audit, re-evaluate (rules, holds, tasks, queue membership, Epic eligibility) } ->
 * worker kick (outside transaction). Failure rolls back and leaves prior state intact.
 */
import { type DB, nowIso, uuid, ValidationError, ForbiddenError } from '../db';
import { FIELD_TYPES, validateFieldValue, AdapterError, type Json } from '../adapter';
import { audit, bumpRevision, requireRole, requireCapability, type Actor } from './audit';
import { canClaim, correctRoles, isAdministrative, needsAttribution, supplementRoles, SUPPLEMENT_KINDS, type SupplementKind } from '../../lib/permissions';
import { computeCurrent, evaluateAndPersist, type EvaluationDiff } from './evaluate';
import { computeFingerprints } from '../rules/engine';
import { loadEvidence } from './evaluate';
import { runWorker } from '../epic/worker';

export interface MutationResult { revision: number; diff: EvaluationDiff }

const kick = (db: DB) => setImmediate(() => { try { runWorker(db); } catch { /* surfaced in IT log */ } });

const reasonRequired = (reason: string | undefined, what: string) => {
  if (!reason || reason.trim().length < 5) throw new ValidationError(`${what} requires a reason (at least 5 characters).`);
  return reason.trim();
};

/** Correct an extracted value: appends a new observation superseding the current head. Original PDF evidence is never modified. */
export function correctObservation(db: DB, referralId: string, observationId: string, value: Json, reason: string, actor: Actor, expectedRevision: number): MutationResult {
  const why = reasonRequired(reason, 'A correction');
  return db.transaction(() => {
    const o = db.prepare('SELECT * FROM observations WHERE id=? AND referral_id=?').get(observationId, referralId) as
      | { id: string; group_key: string; field_key: string; normalized_value: string | null; issuer_scope: string | null; source_key: string; origin: string }
      | undefined;
    if (!o) throw new ValidationError('Observation not found for this referral');
    const kind = o.group_key.split(':')[0];
    requireRole(actor, correctRoles(kind), `Correcting ${kind} evidence`);
    if (db.prepare('SELECT 1 FROM observations WHERE supersedes_id=?').get(o.id)) throw new ValidationError('This value was already superseded; reload to correct the current value.');
    let normalized: Json;
    try {
      normalized = validateFieldValue(o.field_key, value);
    } catch (e) {
      throw new ValidationError((e as AdapterError).message);
    }
    if (JSON.stringify(normalized) === o.normalized_value) throw new ValidationError('New value equals the current value; nothing to correct.');
    const revision = bumpRevision(db, referralId, expectedRevision);
    const id = uuid();
    const n = (db.prepare('SELECT COUNT(*) c FROM observations WHERE referral_id=?').get(referralId) as { c: number }).c;
    db.prepare(
      "INSERT INTO observations(id, referral_id, document_id, source_key, group_key, field_key, raw_value, normalized_value, page, issuer_scope, origin, supersedes_id, actor, reason, created_at) VALUES (?,?,NULL,?,?,?,?,?,NULL,?,'correction',?,?,?,?)",
    ).run(id, referralId, `correction:${n + 1}:${o.source_key}`, o.group_key, o.field_key, typeof normalized === 'string' ? normalized : JSON.stringify(normalized), JSON.stringify(normalized), o.issuer_scope, o.id, actor.name, why, nowIso());
    audit(db, { referralId, actor: actor.name, entityType: 'observation', entityId: id, action: 'evidence.corrected', before: { observation_id: o.id, field: o.field_key, value: o.normalized_value === null ? null : JSON.parse(o.normalized_value) }, after: { observation_id: id, value: normalized, role: actor.role }, reason: why });
    const ev = evaluateAndPersist(db, referralId, 'evidence_correction', actor.name);
    return { revision, diff: ev.diff };
  })();
}

export { SUPPLEMENT_KINDS, type SupplementKind };

/**
 * Add explicitly labeled supplemental MOCK evidence (never attributed to the PDF). New group only.
 * `receivedFrom` names the clinician/office the document came from.
 */
export function addSupplement(db: DB, referralId: string, kind: SupplementKind, fields: Record<string, Json>, reason: string, actor: Actor, expectedRevision: number, receivedFrom?: string | null): MutationResult {
  const why = reasonRequired(reason, 'Supplemental mock evidence');
  if (!SUPPLEMENT_KINDS.includes(kind)) throw new ValidationError(`Unsupported supplement kind ${kind}`);
  requireRole(actor, supplementRoles(kind), `Adding supplemental ${kind} evidence`);
  const source = receivedFrom?.trim() || null;
  if (needsAttribution(actor.role, kind) && !source) throw new ValidationError('Name the clinician or office this document was received from. Administrative users record clinician evidence; they do not author it.');
  // A clinician's high-risk finding can trigger urgent priority; it is never entered administratively.
  if (isAdministrative(actor.role) && 'test.high_risk_finding' in fields) throw new ForbiddenError('A high-risk finding is a clinical determination; only a Clinical user or IT can record it.');
  const entries = Object.entries(fields).filter(([, v]) => v !== '' && v !== undefined);
  if (!entries.length) throw new ValidationError('No fields supplied');
  const normalized: [string, Json][] = entries.map(([k, v]) => {
    if (!k.startsWith(`${kind}.`) || !FIELD_TYPES[k]) throw new ValidationError(`Field ${k} not allowed for ${kind} supplement`);
    try {
      return [k, validateFieldValue(k, v)];
    } catch (e) {
      throw new ValidationError((e as Error).message);
    }
  });
  return db.transaction(() => {
    const revision = bumpRevision(db, referralId, expectedRevision);
    const groupKey = `${kind}:sup-${uuid().slice(0, 8)}`;
    const now = nowIso();
    const ins = db.prepare(
      "INSERT INTO observations(id, referral_id, document_id, source_key, group_key, field_key, raw_value, normalized_value, page, issuer_scope, origin, supersedes_id, actor, reason, created_at) VALUES (?,?,NULL,?,?,?,?,?,NULL,?,'mock_supplement',NULL,?,?,?)",
    );
    for (const [k, v] of normalized) {
      ins.run(uuid(), referralId, `supplement:${groupKey}:${k}`, groupKey, k, typeof v === 'string' ? v : JSON.stringify(v), JSON.stringify(v), k.endsWith('member_id') ? 'mock supplement' : null, actor.name, `[MOCK SUPPLEMENT — not from PDF] ${why}${source ? ` (received from: ${source})` : ''}`, now);
    }
    audit(db, { referralId, actor: actor.name, entityType: 'observation_group', entityId: groupKey, action: 'evidence.mock_supplement_added', after: { ...Object.fromEntries(normalized), ...(source ? { received_from: source } : {}), role: actor.role }, reason: why });
    const ev = evaluateAndPersist(db, referralId, 'mock_supplement', actor.name);
    return { revision, diff: ev.diff };
  })();
}

/** Explicit human identity verification: must accept a value for every conflicting type and acknowledge every conflicting source. */
export function resolveIdentity(db: DB, referralId: string, accepted: Record<string, string>, acknowledgedIds: string[], reason: string, actor: Actor, expectedRevision: number): MutationResult {
  requireCapability(actor, 'identity.verify', 'Identity verification');
  const why = reasonRequired(reason, 'Identity verification');
  return db.transaction(() => {
    const current = computeCurrent(db, referralId);
    if (current.assessment.identityState === 'verified') throw new ValidationError('Identity is already verified.');
    for (const c of current.identity.conflicts) {
      const val = accepted[c.type];
      if (!val) throw new ValidationError(`Select an accepted value for ${c.type}`);
      if (!c.values.some((v) => v.value === val)) throw new ValidationError(`Accepted value for ${c.type} must be one of the source values (never invented)`);
      const missing = c.values.flatMap((v) => v.factIds).filter((id) => !acknowledgedIds.includes(id));
      if (missing.length) throw new ValidationError(`All ${c.values.reduce((n, v) => n + v.factIds.length, 0)} conflicting sources for ${c.type} must be reviewed and acknowledged`);
    }
    const revision = bumpRevision(db, referralId, expectedRevision);
    const ev = loadEvidence(db, referralId);
    const fp = computeFingerprints({ facts: ev.effective, supersededIdentityFacts: ev.supersededIdentity }).identity;
    const id = uuid();
    db.prepare('INSERT INTO identity_resolutions(id, referral_id, decision, evidence_fingerprint, evidence_json, actor, reason, created_at) VALUES (?,?,?,?,?,?,?,?)').run(
      id, referralId, 'verified', fp, JSON.stringify({ accepted, acknowledged_observation_ids: acknowledgedIds, conflicts: current.identity.conflicts }), actor.name, why, nowIso(),
    );
    audit(db, { referralId, actor: actor.name, entityType: 'identity_resolution', entityId: id, action: 'identity.verified', before: { conflicts: current.identity.conflicts }, after: { accepted, role: actor.role }, reason: why });
    const out = evaluateAndPersist(db, referralId, 'identity_resolution', actor.name);
    return { revision, diff: out.diff };
  })();
}

/**
 * Simulated decisions, separate from PDF evidence (sources/04). Clinical (cleared/held) by
 * Clinical user or IT, only while priority is PRI-1/2/4; payer (approved/denied) by
 * authorization specialist or IT, only once PA prep gates pass.
 */
export function recordDecision(db: DB, referralId: string, kind: 'payer' | 'clinical', decision: string, rationale: string, reference: string | null, actor: Actor, expectedRevision: number): MutationResult {
  const why = reasonRequired(rationale, 'A simulated decision');
  if (kind === 'clinical') {
    requireCapability(actor, 'decision.clinical', 'Recording a simulated clinical clearance decision');
    if (!['cleared', 'held'].includes(decision)) throw new ValidationError('Clinical decision must be cleared or held');
  } else if (kind === 'payer') {
    requireCapability(actor, 'decision.payer', 'Recording a simulated payer decision');
    if (!['approved', 'denied'].includes(decision)) throw new ValidationError('Payer decision must be approved or denied');
  } else throw new ValidationError('Decision kind must be clinical or payer');
  return db.transaction(() => {
    const current = computeCurrent(db, referralId);
    if (kind === 'clinical' && !current.assessment.clinicalClearanceRequired) throw new ValidationError('Priority is routine (PRI-3): clinical clearance is not required and cannot be recorded.');
    if (kind === 'payer') {
      if (current.assessment.paRequirement !== 'required') throw new ValidationError(`PA is ${current.assessment.paRequirement}; no payer decision applies.`);
      if (!current.assessment.paPrepReady) throw new ValidationError('PA request cannot have been submitted: identity, coverage and required evidence gates have not all passed.');
    }
    const revision = bumpRevision(db, referralId, expectedRevision);
    const fp = kind === 'clinical' ? current.fingerprints.clinical : current.fingerprints.payer;
    const id = uuid();
    db.prepare('INSERT INTO decision_events(id, referral_id, kind, decision, actor, actor_role, rationale, reference, evidence_fingerprint, simulated, created_at) VALUES (?,?,?,?,?,?,?,?,?,1,?)').run(
      id, referralId, kind, decision, actor.name, actor.role, why, reference?.trim() || null, fp, nowIso(),
    );
    audit(db, { referralId, actor: actor.name, entityType: 'decision_event', entityId: id, action: `decision.${kind}.${decision}`, after: { kind, decision, reference, role: actor.role, priority: current.assessment.priority, simulated: true, source: 'SIMULATED mock event — not from PDF' }, reason: why });
    const out = evaluateAndPersist(db, referralId, `simulated_${kind}_decision`, actor.name);
    return { revision, diff: out.diff };
  })();
}

export function addNote(db: DB, referralId: string, body: string, actor: Actor): void {
  requireCapability(actor, 'referral.write', 'Adding a note');
  if (!body.trim()) throw new ValidationError('Note is empty');
  db.transaction(() => {
    const id = uuid();
    db.prepare('INSERT INTO notes(id, referral_id, actor, body, created_at) VALUES (?,?,?,?,?)').run(id, referralId, actor.name, body.trim(), nowIso());
    audit(db, { referralId, actor: actor.name, entityType: 'note', entityId: id, action: 'note.added' });
  })();
}

/** Claim a task. Task completion/closure is system-driven: completing a task never clears a gate. */
export function claimTask(db: DB, taskId: string, actor: Actor): void {
  db.transaction(() => {
    const t = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId) as { id: string; referral_id: string; queue: string; status: string } | undefined;
    if (!t) throw new ValidationError('Task not found');
    if (!canClaim(actor.role, t.queue)) throw new ForbiddenError(`Role ${actor.role} cannot claim ${t.queue} tasks`);
    if (t.status !== 'open') throw new ValidationError(`Only open tasks can be claimed (status ${t.status})`);
    db.prepare("UPDATE tasks SET status='in_progress', assigned_to=?, updated_at=? WHERE id=?").run(actor.name, nowIso(), t.id);
    audit(db, { referralId: t.referral_id, actor: actor.name, entityType: 'task', entityId: t.id, action: 'task.claimed', before: { assigned_to: null }, after: { assigned_to: actor.name, role: actor.role } });
  })();
}

/** Release a claim. Changes assignment only: no evaluation, gate, decision or outbound message. */
export function releaseTask(db: DB, taskId: string, actor: Actor): void {
  db.transaction(() => {
    const t = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId) as { id: string; referral_id: string; queue: string; status: string; assigned_to: string | null } | undefined;
    if (!t) throw new ValidationError('Task not found');
    if (!canClaim(actor.role, t.queue)) throw new ForbiddenError(`Role ${actor.role} cannot release ${t.queue} tasks`);
    if (!t.assigned_to || t.status === 'closed') throw new ValidationError('Task is not assigned');
    if (t.assigned_to !== actor.name && actor.role !== 'it') throw new ForbiddenError(`Task is assigned to ${t.assigned_to}; only that user or IT can release it`);
    db.prepare("UPDATE tasks SET status=CASE status WHEN 'blocked' THEN 'blocked' ELSE 'open' END, assigned_to=NULL, updated_at=? WHERE id=?").run(nowIso(), t.id);
    audit(db, { referralId: t.referral_id, actor: actor.name, entityType: 'task', entityId: t.id, action: 'task.released', before: { assigned_to: t.assigned_to }, after: { assigned_to: null, role: actor.role } });
  })();
}

export { kick };
