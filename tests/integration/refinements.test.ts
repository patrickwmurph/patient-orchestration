/** Workflow, visibility and role refinements (D8–D13). */
import { describe, expect, it } from 'vitest';
import { addSupplement, correctObservation, recordDecision, resolveIdentity, claimTask } from '../../src/server/services/mutations';
import { computeCurrent } from '../../src/server/services/evaluate';
import { incomingPackets, queueOverview, workqueue } from '../../src/server/queries';
import { workflowDashboard } from '../../src/server/workflow-dashboard';
import { workbenchView } from '../../src/server/workbench-view';
import { loadPacket } from '../../src/server/services/importer';
import { ForbiddenError } from '../../src/server/db';
import { PLAN_CATALOG } from '../../src/server/rules/rules';
import { PLAN_PRODUCTS } from '../../src/lib/fields';
import { can, canCorrect, canSupplement, type Role } from '../../src/lib/permissions';
import { TEMPLATES, toSupplementFields } from '../../src/lib/supplements';
import { shortAction } from '../../src/lib/labels';
import { AUTH, CLINICAL, INTAKE, IT, assessmentOf, freshDb, loadedDb, obsId, openTasks, referralFor, rev } from '../helpers/testdb';
import type { DB } from '../../src/server/db';

const benefits = (member: string, product: string) => ({
  'benefits.response_date': '2026-10-01', 'benefits.member_id': member, 'benefits.product': product,
  'benefits.status': 'active', 'benefits.start_date': '2026-01-01', 'benefits.end_date': '2026-12-31',
});
const restingEcg = toSupplementFields(TEMPLATES.resting_ecg, {
  'test.date': '2026-09-30', 'test.report_present': true, 'test.final': true, 'test.interpretation_present': true, 'test.measurements_present': true,
  'test.interpretation': 'Sinus rhythm (MOCK)', 'test.finding_terms': 'nonspecific_st_t_changes',
});
const memberOf = (db: DB, id: string) => JSON.parse((db.prepare("SELECT normalized_value v FROM observations WHERE referral_id=? AND field_key='insurance.member_id' LIMIT 1").get(id) as { v: string }).v) as string;
const queueRefs = (db: DB, q: string) => workqueue(db, q).map((r) => r.referral.fixture_key);
const view = (db: DB, key: string, role: Role) => workbenchView(db, referralFor(db, key).id, role)!;

describe('roles: backend enforcement', () => {
  it('capability matrix', () => {
    expect([can('clinical', 'view.performanceDashboard'), can('clinical', 'view.technical'), can('intake', 'view.technical'), can('auth', 'view.technical'), can('it', 'view.technical')]).toEqual([false, false, false, false, true]);
    expect([can('intake', 'decision.clinical'), can('auth', 'decision.clinical'), can('clinical', 'decision.payer'), can('intake', 'decision.payer')]).toEqual([false, false, false, false]);
    expect([canSupplement('intake', 'assessment'), canSupplement('auth', 'test'), canCorrect('intake', 'assessment'), canCorrect('auth', 'benefits'), canCorrect('clinical', 'identity')]).toEqual([false, true, false, true, true]);
  });

  it('administrative users cannot manufacture clinical determinations', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-06');
    for (const actor of [INTAKE, AUTH]) {
      expect(() => recordDecision(db, r.id, 'clinical', 'cleared', 'Attempt (test)', null, actor, rev(db, r.id))).toThrow(ForbiddenError);
      expect(() => correctObservation(db, r.id, obsId(db, r.id, 'assessment:0', 'assessment.requested_review'), 'routine', 'Attempt (test)', actor, rev(db, r.id))).toThrow(ForbiddenError);
      expect(() => addSupplement(db, r.id, 'assessment', { 'assessment.date': '2026-10-01' }, 'Attempt (test)', actor, rev(db, r.id), 'Dr. Mock')).toThrow(ForbiddenError);
      expect(() => addSupplement(db, r.id, 'test', { ...restingEcg, 'test.high_risk_finding': true }, 'Attempt (test)', actor, rev(db, r.id), 'Dr. Mock')).toThrow(ForbiddenError);
      expect(() => addSupplement(db, r.id, 'test', restingEcg, 'No attribution (test)', actor, rev(db, r.id))).toThrow(/received from/);
    }
  });

  it('IT can do everything; clinical resolves administrative exceptions; auth role records payer decisions', () => {
    const db = loadedDb();
    const t = referralFor(db, 'packet-01');
    const cur = computeCurrent(db, t.id);
    resolveIdentity(db, t.id, { 'patient.dob': '1958-06-12' }, cur.identity.conflicts.flatMap((c) => c.values.flatMap((v) => v.factIds)), 'Verified with patient (test)', CLINICAL, rev(db, t.id));
    expect(assessmentOf(db, t.id).identity_state).toBe('verified');
    addSupplement(db, t.id, 'benefits', benefits(memberOf(db, t.id), 'Summit Crest Medicare Advantage'), 'E&B response received (test)', CLINICAL, rev(db, t.id));
    expect(assessmentOf(db, t.id).coverage_state).toBe('verified');
    const farah = referralFor(db, 'packet-07');
    recordDecision(db, farah.id, 'clinical', 'cleared', 'Reviewed (test)', null, IT, rev(db, farah.id));
    recordDecision(db, farah.id, 'payer', 'approved', 'Approved (test)', 'SIM-1', IT, rev(db, farah.id));
    expect(assessmentOf(db, farah.id).scheduling_eligible).toBe(1);
  });

  it('payer approval is still allowed before clinical clearance', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-07');
    recordDecision(db, r.id, 'payer', 'approved', 'Approved (test)', 'SIM-2', AUTH, rev(db, r.id));
    const a = assessmentOf(db, r.id);
    expect([a.pa_state, a.clinical_clearance, a.scheduling_eligible]).toEqual(['approved', 'pending', 0]);
  });

  it('claiming respects queue permissions', () => {
    const db = loadedDb();
    const task = (q: string) => (db.prepare("SELECT id FROM tasks WHERE queue=? AND status='open' LIMIT 1").get(q) as { id: string }).id;
    expect(() => claimTask(db, task('clinical'), INTAKE)).toThrow(ForbiddenError);
    expect(() => claimTask(db, task('authorization'), CLINICAL)).toThrow(ForbiddenError);
    claimTask(db, task('intake'), CLINICAL);
    expect(queueOverview(db).queues.find((q) => q.key === 'intake')!.unassigned).toBe(workqueue(db, 'intake').length - 1);
  });

  it('PRI-3 stays not_required, and clearance applies again when priority changes', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02'); // Ada routine
    expect(() => recordDecision(db, r.id, 'clinical', 'held', 'Attempt (test)', null, CLINICAL, rev(db, r.id))).toThrow(/PRI-3/);
    const field = obsId(db, r.id, 'assessment:0', 'assessment.requested_review');
    correctObservation(db, r.id, field, 'expedited', 'Note requests expedited review (test)', CLINICAL, rev(db, r.id));
    expect([assessmentOf(db, r.id).priority, assessmentOf(db, r.id).clinical_clearance]).toEqual(['expedited', 'pending']);
    expect(queueRefs(db, 'clinical')).toContain('packet-02');
    recordDecision(db, r.id, 'clinical', 'held', 'Hold pending review (test)', null, CLINICAL, rev(db, r.id));
    correctObservation(db, r.id, obsId(db, r.id, 'assessment:0', 'assessment.requested_review'), 'routine', 'Reverted (test)', CLINICAL, rev(db, r.id));
    expect([assessmentOf(db, r.id).priority, assessmentOf(db, r.id).clinical_clearance]).toEqual(['routine', 'not_required']);
    expect(queueRefs(db, 'clinical')).not.toContain('packet-02');
  });
});

describe('workqueues', () => {
  it('Tessa appears once in Intake & Exceptions with every outstanding task', () => {
    const db = loadedDb();
    const rows = workqueue(db, 'intake').filter((r) => r.referral.fixture_key === 'packet-01');
    expect(rows).toHaveLength(1);
    expect(rows[0].tasks.map((t) => t.task_key).sort()).toEqual(['intake:coverage-verification', 'intake:evidence-request:REPEAT-1', 'intake:identity-verification']);
  });

  it('task summaries in lists are concise and free of internal codes', () => {
    const db = loadedDb();
    for (const q of ['intake', 'clinical', 'authorization']) {
      for (const row of workqueue(db, q)) {
        for (const t of row.tasks) {
          const text = shortAction(t.task_key, t.action);
          expect(text.length, text).toBeLessThan(200);
          expect(text).not.toMatch(/decision D\d|COVERAGE_|EVIDENCE_|IDENTITY_|undefined/);
        }
      }
    }
  });

  it('overview, dashboard and queue pages count the same unique referrals', () => {
    const db = loadedDb();
    const overview = Object.fromEntries(queueOverview(db).queues.map((q) => [q.key, q.active]));
    const d = workflowDashboard(db);
    for (const q of ['intake', 'clinical', 'authorization'] as const) {
      const n = workqueue(db, q).length;
      expect([overview[q], d.queues.find((x) => x.key === q)!.active]).toEqual([n, n]);
      expect(new Set(queueRefs(db, q)).size).toBe(n);
    }
    expect([overview.incoming, overview.referrals]).toEqual([0, 10]);
  });

  it('a processed packet leaves Incoming Documents but is kept', () => {
    const db = freshDb();
    expect(incomingPackets(db).active).toHaveLength(10);
    const first = incomingPackets(db).active[0];
    loadPacket(db, first.id, INTAKE);
    const after = incomingPackets(db);
    expect([after.active.length, after.processed.length, after.rows.length]).toEqual([9, 1, 10]);
  });

  it('a referral leaves a queue with its last task and returns when one reopens', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-06'); // Elias: one intake task (HMO-1)
    expect(queueRefs(db, 'intake')).toContain('packet-06');
    addSupplement(db, r.id, 'test', restingEcg, 'Report received (test)', INTAKE, rev(db, r.id), 'Referring office (mock)');
    expect(queueRefs(db, 'intake')).not.toContain('packet-06');
    const group = (db.prepare("SELECT group_key g FROM observations WHERE referral_id=? AND origin='mock_supplement' LIMIT 1").get(r.id) as { g: string }).g;
    correctObservation(db, r.id, obsId(db, r.id, group, 'test.date'), '2026-01-01', 'Date was mis-keyed (test)', CLINICAL, rev(db, r.id));
    expect(queueRefs(db, 'intake')).toContain('packet-06');
    const headlines = view(db, 'packet-06', 'intake').timeline.map((e) => [e.headline, ...e.details].join(' | '));
    expect(headlines.some((h) => /Supplemental resting ECG report received \(mock\) — HMO-1 resolved/.test(h) && /removed from Intake & Exceptions/.test(h))).toBe(true);
    expect(headlines.some((h) => /Evidence corrected: Study date/.test(h) && /Reopened: Resting ECG/.test(h) && /returned to Intake & Exceptions/.test(h))).toBe(true);
    // Historical task rows are preserved
    expect((db.prepare("SELECT COUNT(*) c FROM tasks WHERE referral_id=? AND task_key='intake:evidence-request:HMO-1'").get(r.id) as { c: number }).c).toBe(2);
  });
});

describe('task-driven resolution and visibility', () => {
  it('technical data and raw audit are only sent to IT', () => {
    const db = loadedDb();
    for (const role of ['intake', 'clinical', 'auth'] as const) {
      const v = view(db, 'packet-02', role);
      expect(v.technical).toBeNull();
      expect(v.timeline.every((e) => e.raw === null)).toBe(true);
      expect(JSON.stringify(v)).not.toMatch(/MSH\||idempotency_key|payload_json/);
    }
    const it_ = view(db, 'packet-02', 'it');
    expect(it_.technical!.results).toHaveLength(15);
    expect(it_.technical!.epicEvents.length).toBeGreaterThan(0);
  });

  it('actions offered per role', () => {
    const db = loadedDb();
    const actions = (key: string, role: 'intake' | 'clinical' | 'auth' | 'it', task: string) => view(db, key, role).issues.find((i) => i.taskKey === task)!.actions;
    expect(actions('packet-07', 'intake', 'clinical:clinical-review')).toEqual([]);
    expect(actions('packet-07', 'auth', 'clinical:clinical-review')).toEqual([]);
    expect(actions('packet-07', 'clinical', 'clinical:clinical-review').map((a) => a.type)).toContain('decision');
    const payer = (role: 'intake' | 'clinical' | 'auth' | 'it') => actions('packet-07', role, 'auth:pa-request').find((a) => a.type === 'decision') as { disabledReason: string | null };
    expect([payer('intake').disabledReason, payer('clinical').disabledReason].every(Boolean)).toBe(true);
    expect([payer('auth').disabledReason, payer('it').disabledReason]).toEqual([null, null]);
    expect((actions('packet-01', 'auth', 'auth:pa-request')[0] as { disabledReason: string }).disabledReason).toMatch(/Blocked until/);
    expect(actions('packet-06', 'intake', 'intake:evidence-request:HMO-1')).toContainEqual({ type: 'supplement', template: 'resting_ecg' });
  });

  it('COV-1 task explains what is documented and needed, and the offered form resolves it', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-01');
    const issue = view(db, 'packet-01', 'intake').issues.find((i) => i.taskKey === 'intake:coverage-verification')!;
    expect(issue.why).toMatch(/coverage pending/i);
    expect(issue.documented.some((f) => f.label.includes('Exact plan product') && f.value === 'Summit Crest Medicare Advantage' && f.page)).toBe(true);
    expect(issue.needed.join(' ')).toContain('2026-09-01');
    expect(issue.actions).toContainEqual({ type: 'supplement', template: 'benefits' });
    const fields = toSupplementFields(TEMPLATES.benefits, {
      'benefits.response_date': '2026-09-30', 'benefits.product': 'Summit Crest Medicare Advantage', 'benefits.member_id': memberOf(db, r.id), 'benefits.status': 'active',
    });
    addSupplement(db, r.id, 'benefits', fields, 'Payer verification received (test)', AUTH, rev(db, r.id));
    expect(openTasks(db, r.id)['intake:coverage-verification']).toBeUndefined();
    const entry = view(db, 'packet-01', 'intake').timeline[0];
    expect(entry.headline).toBe('Supplemental benefits verification response received (mock) — COV-1 resolved');
    expect(entry.details).toContain('Coverage: pending → verified');
    const sup = db.prepare("SELECT page, document_id FROM observations WHERE referral_id=? AND origin='mock_supplement'").all(r.id) as { page: number | null; document_id: string | null }[];
    expect(sup.every((s) => s.page === null && s.document_id === null)).toBe(true);
  });

  it.each([
    ['REPEAT-1 via signed history (Tessa)', 'packet-01', 'REPEAT-1', 'history', INTAKE, { 'history.date': '2026-09-30', 'history.signed': true, 'history.signer': 'Dr. Mock', 'history.period_start': '2026-04-04', 'history.period_end': '2026-10-01', 'history.performed_in_period': 'false' }],
    ['QUAL-2 via resting ECG (Beren)', 'packet-03', 'QUAL-2', 'resting_ecg', AUTH, { 'test.date': '2026-09-30', 'test.report_present': true, 'test.final': true, 'test.interpretation_present': true, 'test.measurements_present': true, 'test.interpretation': 'Nonspecific ST-T changes (MOCK)', 'test.finding_terms': 'nonspecific_st_t_changes' }],
    ['QUAL-1 via signed assessment (Cora)', 'packet-04', 'QUAL-1', 'assessment', CLINICAL, { 'assessment.date': '2026-10-01', 'assessment.signed': true, 'assessment.signer': 'Dr. Mock', 'assessment.final': true, 'assessment.symptom_course': 'mock addendum', 'assessment.ischemia_concern': 'true' }],
  ] as const)('task form resolves %s', (_name, key, rule, template, actor, state) => {
    const db = loadedDb();
    const r = referralFor(db, key);
    const issue = view(db, key, actor.role).issues.find((i) => i.taskKey.endsWith(`:${rule}`))!;
    expect(issue.actions).toContainEqual({ type: 'supplement', template });
    const t = TEMPLATES[template];
    addSupplement(db, r.id, t.kind, toSupplementFields(t, state), 'Received (test)', actor, rev(db, r.id), 'Referring office (mock)');
    expect(Object.keys(openTasks(db, r.id)).filter((k) => k.endsWith(`:${rule}`))).toEqual([]);
    expect(view(db, key, actor.role).timeline[0].headline).toContain(`${rule} resolved`);
  });

  it('DOC-1 can arise from a correction and is resolved by the offered order or a correction', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02');
    const group = (db.prepare("SELECT group_key g FROM observations WHERE referral_id=? AND field_key='order.signed' AND group_key LIKE 'order:%'").get(r.id) as { g: string }).g;
    correctObservation(db, r.id, obsId(db, r.id, group, 'order.signed'), false, 'Signature not actually present (test)', CLINICAL, rev(db, r.id));
    const issue = view(db, 'packet-02', 'clinical').issues.find((i) => i.taskKey === 'intake:evidence-request:DOC-1')!;
    expect(issue.actions.map((a) => a.type)).toEqual(['supplement', 'supplement', 'correct']);
    correctObservation(db, r.id, obsId(db, r.id, group, 'order.signed'), true, 'Signed copy confirmed (test)', CLINICAL, rev(db, r.id));
    expect(openTasks(db, r.id)['intake:evidence-request:DOC-1']).toBeUndefined();
  });

  it('identity task lists the documented values', () => {
    const db = loadedDb();
    const issue = view(db, 'packet-01', 'intake').issues.find((i) => i.taskKey === 'intake:identity-verification')!;
    expect(issue.documented.filter((f) => f.label.startsWith('Date of birth')).map((f) => f.value).sort()).toEqual(['1958-06-12', '1958-06-21']);
  });

  it('decision and identity events read as plain statements', () => {
    const db = loadedDb();
    const t = referralFor(db, 'packet-01');
    const cur = computeCurrent(db, t.id);
    resolveIdentity(db, t.id, { 'patient.dob': '1958-06-12' }, cur.identity.conflicts.flatMap((c) => c.values.flatMap((v) => v.factIds)), 'Verified (test)', INTAKE, rev(db, t.id));
    expect(view(db, 'packet-01', 'intake').timeline[0].headline).toBe('Identity verification completed — ID-1 resolved');
    const g = referralFor(db, 'packet-03');
    recordDecision(db, g.id, 'clinical', 'cleared', 'Reviewed (test)', null, CLINICAL, rev(db, g.id));
    expect(view(db, 'packet-03', 'clinical').timeline.some((e) => e.headline === 'Clinical clearance recorded — PRI-2 review completed (simulated)')).toBe(true);
  });

  it('every supplement template maps onto fields the service accepts', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02');
    for (const t of Object.values(TEMPLATES)) {
      const state = Object.fromEntries(t.fields.map((f) => [f.key, f.input === 'checkbox' ? true : f.input === 'date' ? '2026-09-30' : f.input === 'yesno' ? 'false' : f.options ? f.options[0].value : 'mock text']));
      expect(() => addSupplement(db, r.id, t.kind, toSupplementFields(t, state), 'Template check (test)', IT, rev(db, r.id)), t.id).not.toThrow();
    }
  });

  it('UI plan list matches the rules catalog', () => {
    expect(PLAN_PRODUCTS).toEqual(PLAN_CATALOG.map((p) => p.product));
  });
});
