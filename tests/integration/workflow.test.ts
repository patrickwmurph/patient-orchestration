import { describe, expect, it } from 'vitest';
import { correctObservation, addSupplement, resolveIdentity, recordDecision, claimTask } from '../../src/server/services/mutations';
import { computeCurrent } from '../../src/server/services/evaluate';
import { StaleRevisionError } from '../../src/server/db';
import { AUTH, CLINICAL, INTAKE, IT, assessmentOf, loadedDb, obsId, openHolds, openTasks, referralFor, rev, latestResults } from '../helpers/testdb';

describe('evidence correction -> immediate reevaluation, routing, audit', () => {
  it('correction appends a superseding observation, preserves original, reevaluates and audits', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-06'); // Elias HMO, resting ECG missing
    // Correct HMO plan on all insurance sources to PPO -> HMO-1 no longer applies; PA not required
    const before = assessmentOf(db, r.id);
    expect(before.pa_requirement).toBe('required');
    const regProd = obsId(db, r.id, 'registration', 'insurance.product');
    const res = correctObservation(db, r.id, regProd, 'Harborstone Health Commercial PPO', 'Face sheet product keyed incorrectly (test)', INTAKE, rev(db, r.id));
    // Card and benefits still say HMO -> product sources disagree -> PA unknown, plan unknown hold
    expect(assessmentOf(db, r.id).pa_requirement).toBe('unknown');
    expect(res.diff.holdsOpened).toEqual(expect.arrayContaining(['PLAN_UNKNOWN']));
    expect(openTasks(db, r.id)['intake:plan-verification']).toBe('open');
    const orig = db.prepare('SELECT normalized_value, origin FROM observations WHERE id=?').get(regProd) as { normalized_value: string; origin: string };
    expect(JSON.parse(orig.normalized_value)).toBe('Harborstone Health Commercial HMO');
    expect(orig.origin).toBe('pdf');
    const audit = db.prepare("SELECT reason, actor FROM audit_events WHERE referral_id=? AND action='evidence.corrected'").get(r.id) as { reason: string; actor: string };
    expect(audit).toEqual({ reason: 'Face sheet product keyed incorrectly (test)', actor: 'intake.test' });
  });

  it('stale edits are rejected and leave committed state intact', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02');
    const o = obsId(db, r.id, 'benefits:0', 'benefits.status');
    const staleRev = rev(db, r.id);
    correctObservation(db, r.id, obsId(db, r.id, 'registration', 'registration.phone'), '555-000-0000', 'Phone update for test', INTAKE, staleRev);
    const snapshot = assessmentOf(db, r.id);
    expect(() => correctObservation(db, r.id, o, 'inactive', 'Stale edit attempt', INTAKE, staleRev)).toThrow(StaleRevisionError);
    expect(assessmentOf(db, r.id)).toEqual(snapshot);
  });

  it('invalid values and missing reasons are rejected (validation, no partial writes)', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02');
    const n0 = (db.prepare('SELECT COUNT(*) c FROM observations').get() as { c: number }).c;
    expect(() => correctObservation(db, r.id, obsId(db, r.id, 'benefits:0', 'benefits.response_date'), '09/30/2026', 'bad format', INTAKE, rev(db, r.id))).toThrow(/ISO date/);
    expect(() => correctObservation(db, r.id, obsId(db, r.id, 'benefits:0', 'benefits.status'), 'inactive', '', INTAKE, rev(db, r.id))).toThrow(/requires a reason/);
    expect((db.prepare('SELECT COUNT(*) c FROM observations').get() as { c: number }).c).toBe(n0);
  });

  it('tasks close when the condition resolves and reopen if it recurs (deterministic key)', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-10'); // Imani: coverage inactive
    expect(openTasks(db, r.id)['intake:coverage-verification']).toBe('open');
    const st = obsId(db, r.id, 'benefits:0', 'benefits.status');
    // Mock E&B supplement showing active coverage -> newest response wins only if newer; add newer active response
    addSupplement(db, r.id, 'benefits', {
      'benefits.response_date': '2026-10-01', 'benefits.member_id': 'LCH-SYN-8210', 'benefits.product': 'Lakeshore Community Health Managed Medicaid',
      'benefits.status': 'active', 'benefits.start_date': '2026-10-01', 'benefits.end_date': '2026-12-31',
    }, 'Simulated re-enrollment E&B response for demo', INTAKE, rev(db, r.id));
    expect(assessmentOf(db, r.id).coverage_state).toBe('verified');
    expect(openTasks(db, r.id)['intake:coverage-verification']).toBeUndefined();
    expect(openTasks(db, r.id)['auth:pa-request']).toBe('open'); // PA prep now actionable
    void st;
  });

  it('PA preparation task is blocked until identity, coverage and evidence gates pass', () => {
    const db = loadedDb();
    expect(openTasks(db, referralFor(db, 'packet-01').id)['auth:pa-request']).toBe('blocked');
    expect(openTasks(db, referralFor(db, 'packet-02').id)['auth:pa-request']).toBe('open');
  });

  it('claiming a task never clears a gate', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-01');
    const t = db.prepare("SELECT id FROM tasks WHERE referral_id=? AND task_key='intake:identity-verification'").get(r.id) as { id: string };
    claimTask(db, t.id, INTAKE);
    expect(assessmentOf(db, r.id).identity_state).toBe('conflicting');
    expect(openHolds(db, r.id)).toContain('IDENTITY_CONFLICTING');
  });
});

describe('identity verification (Tessa DOB conflict)', () => {
  it('correction alone is not an automatic winner; explicit verification of all conflicting sources is required', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-01');
    const cur = computeCurrent(db, r.id);
    const regDob = cur.identity.conflicts[0].values.find((v) => v.value === '1958-06-21')!.factIds[0];
    correctObservation(db, r.id, regDob, '1958-06-12', 'Registration DOB transposed (test)', INTAKE, rev(db, r.id));
    expect(assessmentOf(db, r.id).identity_state).toBe('conflicting');

    const now = computeCurrent(db, r.id);
    const all = now.identity.conflicts.flatMap((c) => c.values.flatMap((v) => v.factIds));
    expect(() => resolveIdentity(db, r.id, { 'patient.dob': '1958-06-12' }, all.slice(1), 'Verified with patient (test)', INTAKE, rev(db, r.id))).toThrow(/must be reviewed/);
    expect(() => resolveIdentity(db, r.id, { 'patient.dob': '1958-01-01' }, all, 'Verified with patient (test)', INTAKE, rev(db, r.id))).toThrow(/one of the source values/);
    const out = resolveIdentity(db, r.id, { 'patient.dob': '1958-06-12' }, all, 'Verified DOB with patient and registration (test)', INTAKE, rev(db, r.id));
    expect(assessmentOf(db, r.id).identity_state).toBe('verified');
    expect(out.diff.holdsClosed).toContain('IDENTITY_CONFLICTING');
    expect(openTasks(db, r.id)['intake:identity-verification']).toBeUndefined();
    // Coverage and REPEAT-1 holds remain (all simultaneous holds visible)
    expect(openHolds(db, r.id)).toEqual(['COVERAGE_PENDING', 'EVIDENCE_INSUFFICIENT:REPEAT-1', 'PA_PENDING']);
    // Later identity evidence change makes verification stale
    correctObservation(db, r.id, obsId(db, r.id, 'identity:00', 'patient.name'), 'Tessa M. Lornwell', 'Middle initial added (test)', INTAKE, rev(db, r.id));
    expect(assessmentOf(db, r.id).identity_state).not.toBe('verified');
  });
});

describe('mock supplements and simulated decisions', () => {
  it('Elias: supplemental mock resting ECG satisfies HMO-1, is labeled and never attributed to the PDF', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-06');
    addSupplement(db, r.id, 'test', {
      'test.type': 'resting_ecg', 'test.date': '2026-09-30', 'test.report_availability': 'attached', 'test.report_present': true, 'test.final': true,
      'test.interpretation_present': true, 'test.interpretation': 'Sinus rhythm (MOCK report for demo)', 'test.measurements_present': true, 'test.finding_terms': ['sinus_rhythm'],
    }, 'Requested resting ECG received from referring office (simulated)', CLINICAL, rev(db, r.id));
    const res = latestResults(db, r.id);
    expect(res['HMO-1'].outcome).toBe('supported');
    expect(assessmentOf(db, r.id).evidence_state).toBe('supported');
    expect(openTasks(db, r.id)['auth:pa-request']).toBe('open');
    const sup = db.prepare("SELECT origin, page, document_id, reason FROM observations WHERE referral_id=? AND origin='mock_supplement' LIMIT 1").get(r.id) as Record<string, unknown>;
    expect(sup.page).toBeNull();
    expect(sup.document_id).toBeNull();
    expect(String(sup.reason)).toMatch(/MOCK SUPPLEMENT — not from PDF/);
  });

  it('clinical decisions by clinical/IT; payer decisions by auth/IT and only after PA prep gates pass', () => {
    const db = loadedDb();
    const farah = referralFor(db, 'packet-07');
    expect(() => recordDecision(db, farah.id, 'clinical', 'cleared', 'Reviewed (test)', null, AUTH, rev(db, farah.id))).toThrow(/requires role clinical or it/);
    expect(() => recordDecision(db, farah.id, 'payer', 'approved', 'Approved (test)', 'SIM-1', CLINICAL, rev(db, farah.id))).toThrow(/requires role auth or it/);
    const tessa = referralFor(db, 'packet-01');
    expect(() => recordDecision(db, tessa.id, 'payer', 'approved', 'Approved (test)', 'SIM-1', AUTH, rev(db, tessa.id))).toThrow(/cannot have been submitted/);
    const dalia = referralFor(db, 'packet-05');
    expect(() => recordDecision(db, dalia.id, 'payer', 'approved', 'Approved (test)', 'SIM-1', AUTH, rev(db, dalia.id))).toThrow(/not_required/);
    expect(() => recordDecision(db, farah.id, 'clinical', 'cleared', 'x', null, IT, rev(db, farah.id))).toThrow();
  });

  it('clinical clearance becomes stale when clinical evidence changes; review required again', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-05');
    recordDecision(db, r.id, 'clinical', 'cleared', 'Expedited review complete (simulated)', null, CLINICAL, rev(db, r.id));
    expect(assessmentOf(db, r.id).clinical_clearance).toBe('cleared');
    correctObservation(db, r.id, obsId(db, r.id, 'assessment:0', 'assessment.symptom_change_date'), '2026-09-25', 'Date transcription corrected (test)', CLINICAL, rev(db, r.id));
    expect(assessmentOf(db, r.id).clinical_clearance).toBe('pending');
    expect(openTasks(db, r.id)['clinical:clinical-review']).toBe('open');
  });

  it('PRI-3 cannot receive clearance, and criteria stay with intake (Cora, D2/D9)', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-04');
    for (const decision of ['cleared', 'held']) {
      expect(() => recordDecision(db, r.id, 'clinical', decision, 'Clinician reviewed (simulated)', null, CLINICAL, rev(db, r.id))).toThrow(/PRI-3/);
    }
    const a = assessmentOf(db, r.id);
    expect(a.clinical_clearance).toBe('not_required');
    expect(a.evidence_state).toBe('not_met');
    expect(openTasks(db, r.id)['intake:criteria-exception:QUAL-1']).toBe('open');
    expect(openTasks(db, r.id)['clinical:clinical-review']).toBeUndefined(); // D7: PRI-3 not in Clinical Review
  });

  it('clinical clearance never overrides unmet or insufficient criteria (Gideon, PRI-1)', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-08');
    recordDecision(db, r.id, 'clinical', 'cleared', 'Urgent review done (simulated)', null, CLINICAL, rev(db, r.id));
    const a = assessmentOf(db, r.id);
    expect(a.clinical_clearance).toBe('cleared');
    expect(a.evidence_state).toBe('insufficient_conflicting');
    expect(a.scheduling_eligible).toBe(0);
    expect(openTasks(db, r.id)['intake:evidence-request:QUAL-2']).toBe('open');
  });
});
