import { describe, expect, it } from 'vitest';
import { evaluate, computeFingerprints } from '../../src/server/rules/engine';
import { windowsFor } from '../../src/server/rules/rules';
import type { EngineInput } from '../../src/server/rules/types';
import { engineInput } from '../helpers/manifest-facts';
import { F, exerciseEcg, restingEcg } from '../helpers/mutate';

const run = (f: F, over: Partial<EngineInput> = {}) => evaluate(engineInput(f.facts, over));
const outcome = (f: F, code: string, over: Partial<EngineInput> = {}) => run(f, over).results.find((r) => r.code === code)!.outcome;

// Ada (02): routine, all criteria supported, SCMA. Base for one-fact mutations.
const ADA = () => F.of(2);
const A0 = 'assessment:0';

describe('policy windows (fixed date 2026-10-01, inclusive)', () => {
  it('derives the literal source dates', () => {
    expect(windowsFor('2026-10-01')).toEqual({ asOf: '2026-10-01', pri2Start: '2026-09-17', covStart: '2026-09-01', restEcgStart: '2026-07-03', exerciseStart: '2026-04-04' });
  });
});

describe('priority PRI-1..4', () => {
  it('PRI-2 window boundary: 2026-09-17 included, 2026-09-16 excluded', () => {
    const base = ADA().set(A0, 'assessment.requested_review', null).set(A0, 'assessment.material_symptom_increase_documented', true);
    expect(run(base.set(A0, 'assessment.symptom_change_date', '2026-09-17')).assessment.priority).toBe('expedited');
    expect(run(base.set(A0, 'assessment.symptom_change_date', '2026-10-01')).assessment.priority).toBe('expedited');
    expect(run(base.set(A0, 'assessment.symptom_change_date', '2026-09-16')).assessment.priority).toBe('routine');
  });
  it('explicit expedited request alone is PRI-2', () => {
    expect(run(ADA().set(A0, 'assessment.requested_review', 'expedited')).assessment.priority).toBe('expedited');
  });
  it('PRI-1 requires urgent request with a documented reason; without reason -> PRI-4 (never guessed)', () => {
    const urgent = ADA().set(A0, 'assessment.requested_review', 'urgent');
    expect(run(urgent).assessment.priority).toBe('unable_to_determine');
    expect(run(urgent.set(A0, 'assessment.new_rest_episode_documented', true)).assessment.priority).toBe('urgent');
  });
  it('a high-risk flag on a non-interpreted/reference-only tracing cannot trigger PRI-1', () => {
    const g = ADA().testGroup('resting_ecg');
    const f = ADA().set(A0, 'assessment.requested_review', 'urgent').set(g, 'test.high_risk_finding', true).set(g, 'test.interpretation_present', false);
    expect(run(f).assessment.priority).toBe('unable_to_determine');
  });
  it('no signed dated note -> PRI-4', () => {
    expect(run(ADA().set(A0, 'assessment.signed', null)).assessment.priority).toBe('unable_to_determine');
    expect(run(ADA().dropKind('assessment')).assessment.priority).toBe('unable_to_determine');
  });
  it('newest signed note overrides older referral timing (Gideon); history-only entries never replace priority evidence', () => {
    const g = F.of(8);
    const out = run(g);
    expect(out.assessment.priority).toBe('urgent');
    expect(out.results.find((r) => r.code === 'PRI-1')!.details.priority_note_date).toBe('2026-09-30');
  });
  it('signed order requesting expedited while note is ordinary is a conflict -> PRI-4', () => {
    expect(run(ADA().set('order:packet-02-diagnostic', 'order.requested_timing', 'Expedited review requested.')).assessment.priority).toBe('unable_to_determine');
  });
  it('priority is independent of identity and coverage', () => {
    const f = F.of(7).set('benefits:0', 'benefits.status', 'inactive').set('identity:01', 'patient.dob', '1999-01-01');
    const out = run(f);
    expect(out.assessment.priority).toBe('urgent');
    expect(out.tasks.find((t) => t.key === 'clinical:clinical-review')).toBeTruthy();
  });
  it('future-dated notes are ignored relative to the evaluation date', () => {
    const f = ADA().addGroup('assessment:9', { 'assessment.date': '2026-10-05', 'assessment.signed': true, 'assessment.requested_review': 'urgent', 'assessment.new_rest_episode_documented': true, 'assessment.symptom_course': 'x' });
    expect(run(f).assessment.priority).toBe('routine');
  });
});

describe('ID-1 identity', () => {
  it('different identifier types are never compared (packet ID vs MRN vs member ID)', () => {
    const f = ADA().set('identity:00', 'patient.name', 'Ada Merrin').addGroup('identity:99', { 'id.mrn': 'DIFFERENT-NAMESPACE-1', 'identity.source_section': 'clinical_note' }, { page: 4 });
    // MRN now has two values -> conflict on MRN only
    const out = run(f);
    expect(out.assessment.identityState).toBe('conflicting');
    expect(out.identity.conflicts.map((c) => c.type)).toEqual(['id.mrn']);
  });
  it('packet ID present on only some sources (not on card) does not cause pending/conflict', () => {
    expect(run(ADA()).assessment.identityState).toBe('verified');
  });
  it('member IDs compare within issuer namespace only', () => {
    const f = ADA().addGroup('identity:98', { 'id.member': 'OTHER-PAYER-1', 'identity.source_section': 'insurance_card' }, { page: 7, issuer: 'Some Other Payer' });
    expect(run(f).assessment.identityState).toBe('verified');
  });
  it('conflicting DOB -> conflicting with both values, no auto-winner (Tessa)', () => {
    const out = run(F.of(1));
    expect(out.assessment.identityState).toBe('conflicting');
    expect(out.identity.conflicts[0].values.map((v) => v.value).sort()).toEqual(['1958-06-12', '1958-06-21']);
    expect(out.identity.dob).toBeNull();
  });
  it('missing registration identity -> pending', () => {
    const f = ADA().dropGroup((g) => g.startsWith('identity:') && ADA().facts.some((x) => x.groupKey === g && x.fieldKey === 'identity.source_section' && x.value === 'registration'));
    expect(run(f).assessment.identityState).toBe('pending');
  });
  it('explicit resolution verifies; becomes stale when identity evidence changes', () => {
    const t = F.of(1);
    const base = engineInput(t.facts);
    const fp = computeFingerprints(base).identity;
    const out0 = evaluate(base);
    const ack = out0.identity.conflicts.flatMap((c) => c.values.flatMap((v) => v.factIds));
    const res = { id: 'r1', decision: 'verified' as const, fingerprint: fp, accepted: { 'patient.dob': '1958-06-12' }, acknowledgedFactIds: ack, actor: 'intake.demo', createdAt: 'now' };
    const out1 = evaluate({ ...base, identityResolution: res });
    expect(out1.assessment.identityState).toBe('verified');
    expect(out1.identity.dob).toBe('1958-06-12');
    // partial acknowledgement is not a valid verification
    expect(evaluate({ ...base, identityResolution: { ...res, acknowledgedFactIds: ack.slice(1) } }).assessment.identityState).toBe('conflicting');
    // evidence changes -> stale
    const changed = t.set('identity:00', 'patient.name', 'Tessa  Lornwell');
    expect(evaluate({ ...engineInput(changed.facts), identityResolution: res }).assessment.identityState).toBe('conflicting');
  });
});

describe('COV-1 coverage', () => {
  it('response date window: 2026-09-01 included, 2026-08-31 pending', () => {
    expect(run(ADA().set('benefits:0', 'benefits.response_date', '2026-09-01')).assessment.coverageState).toBe('verified');
    expect(run(ADA().set('benefits:0', 'benefits.response_date', '2026-08-31')).assessment.coverageState).toBe('pending');
  });
  it('card/face-sheet only -> pending', () => {
    expect(run(ADA().dropKind('benefits')).assessment.coverageState).toBe('pending');
  });
  it('ended before 2026-10-01 -> inactive (Imani); end 2026-10-01 still active', () => {
    expect(run(F.of(10)).assessment.coverageState).toBe('inactive');
    expect(run(ADA().set('benefits:0', 'benefits.end_date', '2026-10-01')).assessment.coverageState).toBe('verified');
    expect(run(ADA().set('benefits:0', 'benefits.end_date', '2026-09-30')).assessment.coverageState).toBe('inactive');
  });
  it('mismatched member or product -> conflicting', () => {
    expect(run(ADA().set('benefits:0', 'benefits.member_id', 'SCMA-SYN-9999')).assessment.coverageState).toBe('conflicting');
    const prod = run(ADA().set('benefits:0', 'benefits.product', 'Summit Crest Medicare Advantage Plus'));
    expect(prod.assessment.coverageState).toBe('conflicting');
    expect(prod.assessment.paRequirement).toBe('unknown');
  });
  it('future-dated benefits response is ignored', () => {
    expect(run(ADA().set('benefits:0', 'benefits.response_date', '2026-10-02')).assessment.coverageState).toBe('pending');
  });
});

describe('plan matrix and PA requirement', () => {
  it('exact four products only', () => {
    expect(run(ADA()).assessment.planRule).toBe('PLAN-SCMA');
    expect(run(F.of(5)).assessment.paRequirement).toBe('not_required');
    expect(run(F.of(6)).assessment.planRule).toBe('PLAN-HSHMO');
    expect(run(F.of(7)).assessment.planRule).toBe('PLAN-LCH');
    const unknown = ADA().setAll('card', 'insurance.product', 'Summit Crest Commercial').set('registration', 'insurance.product', 'Summit Crest Commercial').set('benefits:0', 'benefits.product', 'Summit Crest Commercial');
    const out = run(unknown);
    expect(out.assessment.paRequirement).toBe('unknown');
    expect(out.holds.map((h) => h.code)).toContain('PLAN_UNKNOWN');
  });
});

describe('DOC-1', () => {
  it('consult referral does not substitute for the imaging order', () => {
    const out = run(ADA().dropKind('order'));
    expect(out.results.find((r) => r.code === 'DOC-1')!.outcome).toBe('insufficient_conflicting');
    expect(out.results.find((r) => r.code === 'DOC-1')!.explanation).toMatch(/consult referral is present but does not substitute/);
  });
  it('unsigned order -> insufficient', () => {
    expect(outcome(ADA().set('order:packet-02-diagnostic', 'order.signed', false), 'DOC-1')).toBe('insufficient_conflicting');
    expect(outcome(ADA().set('order:packet-02-diagnostic', 'order.signed', null), 'DOC-1')).toBe('insufficient_conflicting');
  });
});

describe('QUAL-1', () => {
  it('not met on affirmative nonexertional complaint without concern (Cora)', () => {
    expect(outcome(F.of(4), 'QUAL-1')).toBe('not_met');
  });
  it('explicit ischemia concern supports even with nonexertional complaint', () => {
    expect(outcome(F.of(4).set(A0, 'assessment.ischemia_concern', true), 'QUAL-1')).toBe('supported');
  });
  it('exertional symptom with an order indication for another symptom -> insufficient, not not_met', () => {
    expect(outcome(ADA().set('order:packet-02-diagnostic', 'order.indication', 'Palpitations'), 'QUAL-1')).toBe('insufficient_conflicting');
  });
  it('silence is not denial: unknown exertional fields -> insufficient', () => {
    const f = ADA().set(A0, 'assessment.exertional_chest_discomfort', null);
    expect(outcome(f, 'QUAL-1')).toBe('insufficient_conflicting');
  });
});

describe('QUAL-2 OR-branch logic', () => {
  const noTests = () => ADA().dropKind('test');
  it('branch A window: 2026-07-03 included, 2026-07-02 excluded', () => {
    expect(outcome(noTests().addGroup('test:a', restingEcg('2026-07-03', 'nonspecific ST-T changes', ['nonspecific_st_t_changes'])), 'QUAL-2')).toBe('supported');
    expect(outcome(noTests().addGroup('test:a', restingEcg('2026-07-02', 'nonspecific ST-T changes', ['nonspecific_st_t_changes'])), 'QUAL-2')).toBe('insufficient_conflicting');
  });
  it('branch B window: 2026-04-04 included, 2026-04-03 excluded; must be complete', () => {
    expect(outcome(noTests().addGroup('test:b', exerciseEcg('2026-04-04', ['equivocal_exercise_ecg'])), 'QUAL-2')).toBe('supported');
    expect(outcome(noTests().addGroup('test:b', exerciseEcg('2026-04-03', ['equivocal_exercise_ecg'])), 'QUAL-2')).toBe('insufficient_conflicting');
    expect(outcome(noTests().addGroup('test:b', exerciseEcg('2026-09-01', ['equivocal_exercise_ecg'], false)), 'QUAL-2')).toBe('insufficient_conflicting');
  });
  it('normal A does not establish failure of missing B -> insufficient', () => {
    expect(outcome(noTests().addGroup('test:a', restingEcg('2026-09-01', 'normal sinus rhythm', ['normal_sinus_rhythm'], false)), 'QUAL-2')).toBe('insufficient_conflicting');
  });
  it('both branches established failed -> not met', () => {
    const f = noTests().addGroup('test:a', restingEcg('2026-09-01', 'normal', ['normal_sinus_rhythm'], false)).addGroup('test:b', exerciseEcg('2026-09-01', ['negative_exercise_ecg']));
    expect(outcome(f, 'QUAL-2')).toBe('not_met');
  });
  it('wording "no abnormal or nondiagnostic finding" never satisfies branch A', () => {
    const f = noTests().addGroup('test:a', restingEcg('2026-09-01', 'normal sinus rhythm, no abnormal or nondiagnostic finding', ['no_abnormal_or_nondiagnostic_finding']));
    expect(run(f).results.find((r) => r.code === 'QUAL-2')!.details.branch_a).toBe('failed');
  });
  it('a note that only says a test was reviewed (reference only) is insufficient (Beren)', () => {
    expect(outcome(F.of(3), 'QUAL-2')).toBe('insufficient_conflicting');
  });
  it('unknown finding terms never pass', () => {
    expect(outcome(noTests().addGroup('test:a', restingEcg('2026-09-01', 'something', ['unmapped_term'])), 'QUAL-2')).toBe('insufficient_conflicting');
  });
});

describe('REPEAT-1', () => {
  it('signed history of none in lookback -> supported (D3)', () => {
    expect(outcome(ADA(), 'REPEAT-1')).toBe('supported');
  });
  it('history covering less than the lookback -> insufficient', () => {
    expect(outcome(ADA().set('history:0', 'history.period_start', '2026-05-01'), 'REPEAT-1')).toBe('insufficient_conflicting');
  });
  it('missing history -> insufficient (Tessa)', () => {
    expect(outcome(F.of(1), 'REPEAT-1')).toBe('insufficient_conflicting');
  });
  it('recent equivalent test, no interval change -> not met (Hana)', () => {
    expect(outcome(F.of(9), 'REPEAT-1')).toBe('not_met');
  });
  it('recent test with documented change but no repeat explanation -> insufficient; with explanation -> supported', () => {
    const f = F.of(9).set('history:0', 'history.material_change_after_test', true).set(A0, 'assessment.material_change_since_prior_stress_echo', true);
    expect(outcome(f, 'REPEAT-1')).toBe('insufficient_conflicting');
    expect(outcome(f.set(A0, 'assessment.repeat_explanation', 'Symptoms changed after study; repeat requested'), 'REPEAT-1')).toBe('supported');
  });
  it('prior stress echo before 2026-04-04 is outside lookback', () => {
    const f = F.of(9).set('history:0', 'history.stress_echo_date', '2026-04-03').set(A0, 'assessment.prior_stress_echo_comparison_date', '2026-04-03');
    const tg = f.testGroup('stress_echocardiogram');
    expect(outcome(f.set(tg, 'test.date', '2026-04-03'), 'REPEAT-1')).toBe('insufficient_conflicting');
  });
  it('history says none but a dated recent study exists -> conflicting', () => {
    expect(outcome(ADA().addGroup('test:se', { 'test.type': 'stress_echocardiogram', 'test.date': '2026-06-01' }), 'REPEAT-1')).toBe('insufficient_conflicting');
  });
});

describe('HMO-1 independent criterion', () => {
  it('HMO with QUAL-2 via exercise ECG still requires resting ECG (Elias)', () => {
    const out = run(F.of(6));
    expect(out.results.find((r) => r.code === 'QUAL-2')!.outcome).toBe('supported');
    expect(out.results.find((r) => r.code === 'HMO-1')!.outcome).toBe('insufficient_conflicting');
    expect(out.assessment.evidenceState).toBe('insufficient_conflicting');
  });
  it('older resting ECG does not satisfy HMO-1', () => {
    const tg = F.of(9).testGroup('resting_ecg');
    expect(outcome(F.of(9).set(tg, 'test.date', '2026-07-02'), 'HMO-1')).toBe('insufficient_conflicting');
  });
  it('same evidence (Dalia, PPO) -> HMO-1 not applicable', () => {
    expect(outcome(F.of(5), 'HMO-1')).toBe('not_applicable');
  });
});

describe('gates', () => {
  it('no-PA plan bypasses only PA: still needs coverage, evidence and clinical clearance', () => {
    const out = run(F.of(5));
    expect(out.assessment.paState).toBe('not_required');
    expect(out.assessment.schedulingEligible).toBe(false);
    expect(out.tasks.some((t) => t.queue === 'authorization')).toBe(false);
    const fp = computeFingerprints(engineInput(F.of(5).facts)).clinical;
    const cleared = run(F.of(5), { clinicalDecision: { id: 'c1', kind: 'clinical', decision: 'cleared', fingerprint: fp, actor: 'rn', actorRole: 'clinical', createdAt: 'now', reference: null } });
    expect(cleared.assessment.schedulingEligible).toBe(true);
    expect(cleared.epic.initialAllowed).toBe(true);
    expect(run(F.of(5).dropKind('benefits'), { clinicalDecision: { id: 'c1', kind: 'clinical', decision: 'cleared', fingerprint: fp, actor: 'rn', actorRole: 'clinical', createdAt: 'now', reference: null } }).assessment.schedulingEligible).toBe(false);
  });
  it('clinical clearance never overrides unmet criteria', () => {
    const f = F.of(4).set(A0, 'assessment.requested_review', 'expedited');
    const fp = computeFingerprints(engineInput(f.facts)).clinical;
    const out = run(f, { clinicalDecision: { id: 'c1', kind: 'clinical', decision: 'cleared', fingerprint: fp, actor: 'rn', actorRole: 'clinical', createdAt: 'now', reference: null } });
    expect(out.assessment.clinicalClearance).toBe('cleared');
    expect(out.assessment.evidenceState).toBe('not_met');
    expect(out.assessment.nonPaGatesPass).toBe(false);
    expect(out.epic.initialAllowed).toBe(false);
  });
  it('PA prep requires PA required + identity + coverage + supported evidence', () => {
    expect(run(F.of(2)).assessment.paPrepReady).toBe(true);
    expect(run(F.of(1)).assessment.paPrepReady).toBe(false);
    expect(run(F.of(10)).assessment.paPrepReady).toBe(false);
    expect(run(F.of(7)).assessment.paPrepReady).toBe(true); // urgent review independent of PA prep
  });
  it('stale clinical clearance reverts to pending when clinical evidence changes', () => {
    const f = F.of(5);
    const fp = computeFingerprints(engineInput(f.facts)).clinical;
    const cd = { id: 'c1', kind: 'clinical' as const, decision: 'cleared', fingerprint: fp, actor: 'rn', actorRole: 'clinical', createdAt: 'now', reference: null };
    const out = run(f.set(A0, 'assessment.symptom_course', 'changed'), { clinicalDecision: cd });
    expect(out.assessment.clinicalClearance).toBe('pending');
    expect(out.assessment.staleDecisions.length).toBe(1);
  });
  it('PA pending never scheduling-eligible even when early EHR transmission is allowed', () => {
    const out = run(F.of(2));
    expect(out.epic.initialAllowed).toBe(true);
    expect(out.epic.schedulingEligible).toBe(false);
    expect(run(F.of(2), { earlyEhrPolicy: { enabled: false, reference: 'x' } }).epic.initialAllowed).toBe(false);
  });
  it('payer approval only via explicit decision; evidence alone never approves', () => {
    const out = run(F.of(2));
    expect(out.assessment.paState).toBe('pending');
    const fp = computeFingerprints(engineInput(F.of(2).facts)).payer;
    const appr = run(F.of(2), { payerDecision: { id: 'p1', kind: 'payer', decision: 'approved', fingerprint: fp, actor: 'auth', actorRole: 'auth', createdAt: 'now', reference: 'SIM-1' } });
    expect(appr.assessment.paState).toBe('approved');
    expect(appr.assessment.schedulingEligible).toBe(true);
    expect(appr.epic.approvalUpdateAllowed).toBe(true);
  });
  it('all simultaneous holds are reported (no short circuit)', () => {
    const codes = run(F.of(1)).holds.map((h) => h.code);
    expect(codes).toEqual(expect.arrayContaining(['IDENTITY_CONFLICTING', 'COVERAGE_PENDING', 'EVIDENCE_INSUFFICIENT:REPEAT-1', 'PA_PENDING']));
  });
  it('all 15 rule IDs are reported for every case', () => {
    for (let n = 1; n <= 10; n++) expect(run(F.of(n)).results.map((r) => r.code).sort()).toHaveLength(15);
  });
  it('evaluation is deterministic', () => {
    expect(JSON.stringify(run(F.of(6)))).toBe(JSON.stringify(run(F.of(6))));
  });
});
