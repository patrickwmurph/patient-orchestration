/**
 * Pure, deterministic, versioned evaluator for SC-CARD-1.1.
 * Order (docs/05): priority first (independent), then identity/coverage/plan, order and
 * criteria, PA gates, clinical clearance, Epic eligibility. No short-circuit: every rule
 * is evaluated and every simultaneous hold is reported.
 */
import { FactSet, factsFingerprint, fingerprint } from './facts';
import {
  evaluateCoverage, evaluateDoc1, evaluateHmo1, evaluateIdentity, evaluatePriority, evaluateQual1, evaluateQual2, evaluateRepeat1,
  stressEchoOrders, windowsFor, IDENTITY_TYPE_LABEL,
} from './rules';
import type {
  AssessmentOut, ClinicalClearance, CriterionOutcome, EngineInput, EngineOutput, EpicIntent, EvidenceState, HoldSpec, PaState, Priority, RuleCode, RuleResult, TaskSpec,
} from './types';

export const ENGINE_VERSION = 'SC-CARD-1.1/engine-1';

const CLINICAL_KINDS = new Set(['assessment', 'test', 'history', 'order', 'context']);
const PAYER_KINDS = new Set(['identity', 'registration', 'card', 'benefits', 'assessment', 'test', 'history', 'order']);

export function computeFingerprints(input: Pick<EngineInput, 'facts' | 'supersededIdentityFacts'>) {
  const identityFacts = [...input.facts.filter((f) => f.groupKey.startsWith('identity:')), ...input.supersededIdentityFacts];
  return {
    identity: factsFingerprint(identityFacts),
    clinical: factsFingerprint(input.facts.filter((f) => CLINICAL_KINDS.has(f.groupKey.split(':')[0]))),
    payer: factsFingerprint(input.facts.filter((f) => PAYER_KINDS.has(f.groupKey.split(':')[0]))),
  };
}

const PRIORITY_RANK: Record<Priority, number> = { urgent: 0, expedited: 1, unable_to_determine: 2, routine: 3 };
export const priorityRank = (p: string) => PRIORITY_RANK[p as Priority] ?? 9;

export function evaluate(input: EngineInput): EngineOutput {
  const w = windowsFor(input.asOf);
  const fs = new FactSet(input.facts);
  const fps = computeFingerprints(input);

  // 1. Priority (independent of identity, coverage, authorization, scheduling)
  const pri = evaluatePriority(fs, w);

  // 2. Identity, coverage, plan
  const id = evaluateIdentity(fs, input.supersededIdentityFacts, input.identityResolution, fps.identity);
  const cov = evaluateCoverage(fs, w);

  // 3. Order and criteria (assessed for every plan, including no-PA, for routing visibility)
  const doc1 = evaluateDoc1(fs, w);
  const qual1 = evaluateQual1(fs, w);
  const qual2 = evaluateQual2(fs, w);
  const repeat1 = evaluateRepeat1(fs, w);
  const hmo1 = evaluateHmo1(fs, w, !!cov.plan?.hmo);
  const criteria = [doc1, qual1, qual2, repeat1, hmo1].filter((r) => r.outcome !== 'not_applicable');
  const evidenceState: EvidenceState = criteria.some((r) => r.outcome === 'not_met')
    ? 'not_met'
    : criteria.some((r) => r.outcome !== 'supported')
      ? 'insufficient_conflicting'
      : 'supported';

  const results: RuleResult[] = [...pri.results, id.result, cov.result, doc1, qual1, qual2, repeat1, ...cov.planResults, hmo1];

  // 4. Clinical clearance (D2/D9): applies only to PRI-1, PRI-2, PRI-4; PRI-3 is always
  // not_required. Never overrides criteria.
  const clinicalClearanceRequired = pri.priority !== 'routine';
  const staleDecisions: string[] = [];
  const cd = input.clinicalDecision;
  const clinicalValid = cd && cd.fingerprint === fps.clinical ? cd : null;
  if (clinicalClearanceRequired && cd && !clinicalValid) staleDecisions.push(`Clinical decision "${cd.decision}" by ${cd.actor} (${cd.createdAt}) is stale: clinical evidence changed since it was recorded; re-review required.`);
  const clinicalClearance: ClinicalClearance = !clinicalClearanceRequired
    ? 'not_required'
    : clinicalValid
      ? clinicalValid.decision === 'held' ? 'held' : 'cleared'
      : 'pending';

  // 5. PA state: only explicit simulated payer events; never inferred from evidence.
  const pd = input.payerDecision;
  const payerValid = pd && pd.fingerprint === fps.payer ? pd : null;
  if (pd && !payerValid) staleDecisions.push(`Simulated payer decision "${pd.decision}" (${pd.createdAt}) is stale: identity/coverage/clinical evidence changed; authorization review required.`);
  const paState: PaState =
    cov.paRequirement === 'unknown' ? 'unknown'
    : cov.paRequirement === 'not_required' ? 'not_required'
    : payerValid ? (payerValid.decision === 'approved' ? 'approved' : 'denied')
    : 'pending';

  const idOk = id.state === 'verified';
  const covOk = cov.state === 'verified';
  const evOk = evidenceState === 'supported';
  const clinOk = clinicalClearance === 'cleared' || clinicalClearance === 'not_required';
  const paPrepReady = cov.paRequirement === 'required' && idOk && covOk && evOk;
  const paOk = paState === 'approved' || paState === 'not_required';
  const nonPaGatesPass = idOk && covOk && cov.paRequirement !== 'unknown' && evOk && doc1.outcome === 'supported' && clinOk;
  const adminReady = idOk && covOk && evOk && paOk;
  const schedulingEligible = nonPaGatesPass && paOk;

  const order = stressEchoOrders(fs)[0];
  const assessment: AssessmentOut = {
    identityState: id.state,
    coverageState: cov.state,
    priority: pri.priority,
    exactPlan: cov.exactProduct,
    planRule: cov.plan?.code ?? null,
    procedure: order?.str('order.procedure') ?? null,
    paRequirement: cov.paRequirement,
    evidenceState,
    paState,
    clinicalClearanceRequired,
    clinicalClearance,
    paPrepReady,
    adminReady,
    nonPaGatesPass,
    schedulingEligible,
    staleDecisions,
  };

  // 6. Epic intent (docs/08)
  const early = paState === 'pending' && input.earlyEhrPolicy.enabled;
  const gatesChecked: EpicIntent['gatesChecked'] = [
    { gate: 'Identity verified', pass: idOk, detail: id.state },
    { gate: 'Coverage verified', pass: covOk, detail: cov.state },
    { gate: 'Exact product / PA requirement known', pass: cov.paRequirement !== 'unknown', detail: `${cov.exactProduct ?? 'unknown'} / ${cov.paRequirement}` },
    { gate: 'Signed order (DOC-1)', pass: doc1.outcome === 'supported', detail: doc1.outcome },
    { gate: 'Applicable evidence supported', pass: evOk, detail: evidenceState },
    { gate: 'Required clinical clearance', pass: clinOk, detail: clinicalClearance },
    { gate: 'PA state permits transmission', pass: paOk || early, detail: paOk ? paState : early ? `pending — demo early-EHR policy ${input.earlyEhrPolicy.reference}; schedulingEligible=false` : paState },
  ];
  const epic: EpicIntent = {
    initialAllowed: nonPaGatesPass && (paOk || early),
    paState,
    schedulingEligible,
    earlyEhrPolicyReference: early && nonPaGatesPass ? input.earlyEhrPolicy.reference : null,
    approvalUpdateAllowed: nonPaGatesPass && paState === 'approved',
    gatesChecked,
  };

  // 7. Holds — all simultaneous holds, none hidden.
  const holds: HoldSpec[] = [];
  const H = (h: HoldSpec) => holds.push(h);
  if (id.state !== 'verified')
    H({ code: `IDENTITY_${id.state.toUpperCase()}`, rule: 'ID-1', reason: id.result.explanation, ownerRole: 'intake', blocksPa: true, blocksEhr: true, blocksScheduling: true });
  if (cov.state !== 'verified')
    H({ code: `COVERAGE_${cov.state.toUpperCase()}`, rule: 'COV-1', reason: cov.result.explanation, ownerRole: 'intake', blocksPa: true, blocksEhr: true, blocksScheduling: true });
  if (cov.paRequirement === 'unknown')
    H({ code: 'PLAN_UNKNOWN', rule: null, reason: 'Exact plan product cannot be confirmed; PA requirement unknown and must be verified.', ownerRole: 'intake', blocksPa: true, blocksEhr: true, blocksScheduling: true });
  for (const r of criteria) {
    if (r.outcome === 'supported') continue;
    const notMet = r.outcome === 'not_met';
    H({ code: `${notMet ? 'CRITERIA_NOT_MET' : 'EVIDENCE_INSUFFICIENT'}:${r.code}`, rule: r.code, reason: r.explanation, ownerRole: 'intake', blocksPa: true, blocksEhr: true, blocksScheduling: true });
  }
  if (clinicalClearance === 'pending')
    H({
      code: 'CLINICAL_REVIEW_PENDING',
      rule: pri.priority === 'urgent' ? 'PRI-1' : pri.priority === 'expedited' ? 'PRI-2' : 'PRI-4',
      reason: `${pri.priority === 'urgent' ? 'Urgent clinical review required: scheduling and routine test handoff held until the cardiology clinical triage owner reviews the case.' : pri.priority === 'expedited' ? 'Expedited clinical review required before scheduling handoff.' : 'Clinical priority could not be determined; clinical triage clarification required before scheduling handoff.'}${staleDecisions.some((s) => s.startsWith('Clinical')) ? ' Prior clearance is stale.' : ''}`,
      ownerRole: 'clinical',
      blocksPa: false,
      blocksEhr: true,
      blocksScheduling: true,
    });
  if (clinicalClearance === 'held')
    H({ code: 'CLINICAL_HOLD', rule: null, reason: `Simulated clinical decision: hold (${clinicalValid?.actor}, ${clinicalValid?.createdAt}).`, ownerRole: 'clinical', blocksPa: false, blocksEhr: true, blocksScheduling: true });
  if (paState === 'pending')
    H({
      code: 'PA_PENDING',
      rule: cov.plan?.code ?? null,
      reason: `Prior authorization required (${cov.exactProduct}); no payer approval recorded. ${paPrepReady ? 'PA request ready to prepare.' : 'PA preparation blocked by other gates.'}${staleDecisions.some((s) => s.startsWith('Simulated payer')) ? ' Prior payer decision is stale.' : ''}`,
      ownerRole: 'auth',
      blocksPa: false,
      blocksEhr: !input.earlyEhrPolicy.enabled,
      blocksScheduling: true,
    });
  if (paState === 'denied')
    H({ code: 'PA_DENIED', rule: cov.plan?.code ?? null, reason: `Simulated payer denial recorded (${payerValid?.actor}, ${payerValid?.createdAt}); manual review required.`, ownerRole: 'auth', blocksPa: false, blocksEhr: true, blocksScheduling: true });

  // 8. Tasks — deterministic keys; same key across evaluations.
  const tasks: TaskSpec[] = [];
  const T = (t: TaskSpec) => tasks.push(t);
  const p = pri.priority;
  if (id.state !== 'verified') {
    const c = id.conflicts.map((x) => `${IDENTITY_TYPE_LABEL[x.type.split('|')[0]]} ${x.values.map((v) => v.value).join(' vs ')}`).join('; ');
    T({ key: 'intake:identity-verification', rule: 'ID-1', queue: 'intake', ownerRole: 'intake', priority: p, status: 'open', action: id.state === 'conflicting' ? `Verify identity — conflicting ${c}. Record explicit verification referencing all conflicting sources.` : 'Verify identity — missing or corrected identity evidence.' });
  }
  if (cov.state !== 'verified')
    T({
      key: 'intake:coverage-verification', rule: 'COV-1', queue: 'intake', ownerRole: 'intake', priority: p, status: 'open',
      action: cov.state === 'pending' ? `Obtain dated benefits (E&B) response for ${cov.exactProduct ?? 'stated plan'}` : cov.state === 'inactive' ? 'Coverage inactive on 2026-10-01 — confirm current coverage with patient/payer' : 'Resolve mismatched benefits/insurance evidence',
    });
  if (cov.paRequirement === 'unknown')
    T({ key: 'intake:plan-verification', rule: null, queue: 'intake', ownerRole: 'intake', priority: p, status: 'open', action: 'Confirm exact plan product to determine PA requirement' });
  for (const r of criteria) {
    if (r.outcome === 'insufficient_conflicting')
      T({ key: `intake:evidence-request:${r.code}`, rule: r.code, queue: 'intake', ownerRole: 'intake', priority: p, status: 'open', action: `Request missing/clarifying documentation for ${r.code}: ${r.explanation.slice(0, 220)}` });
    if (r.outcome === 'not_met')
      T({ key: `intake:criteria-exception:${r.code}`, rule: r.code, queue: 'intake', ownerRole: 'intake', priority: p, status: 'open', action: `${r.code} not met — exception: contact referring clinician; PA preparation and handoff blocked (decision D7)` });
  }
  if (clinicalClearanceRequired && (clinicalClearance === 'pending' || clinicalClearance === 'held'))
    T({
      key: 'clinical:clinical-review', rule: p === 'urgent' ? 'PRI-1' : p === 'expedited' ? 'PRI-2' : 'PRI-4', queue: 'clinical', ownerRole: 'clinical', priority: p, status: 'open',
      action: clinicalClearance === 'held' ? 'Clinical hold in place — re-review when evidence changes' : p === 'urgent' ? 'URGENT clinical triage review — notified immediately; scheduling/routine handoff held' : p === 'expedited' ? 'Expedited clinical review' : 'Clarify clinical priority (sources conflict or priority evidence absent)',
    });
  if (paState === 'pending') {
    const blockers = holds.filter((h) => h.blocksPa).map((h) => h.code);
    T({
      key: 'auth:pa-request', rule: cov.plan?.code ?? null, queue: 'authorization', ownerRole: 'auth', priority: p,
      status: paPrepReady ? 'open' : 'blocked',
      action: paPrepReady ? 'Prepare and submit PA request (simulated); record payer decision when received' : `PA preparation blocked until gates pass: ${blockers.join(', ')}`,
    });
  }
  if (paState === 'denied')
    T({ key: 'auth:pa-denied-review', rule: cov.plan?.code ?? null, queue: 'authorization', ownerRole: 'auth', priority: p, status: 'open', action: 'Simulated payer denial — manual review (MVP)' });

  const evaluationFp = fingerprint({
    v: ENGINE_VERSION,
    asOf: input.asOf,
    facts: factsFingerprint(input.facts),
    ident: fps.identity,
    res: input.identityResolution?.id ?? null,
    cd: input.clinicalDecision?.id ?? null,
    pd: input.payerDecision?.id ?? null,
    early: input.earlyEhrPolicy.enabled,
  });

  return {
    policyVersion: input.policyVersion,
    asOf: input.asOf,
    results,
    assessment,
    holds,
    tasks,
    epic,
    identity: { ...id.projection, conflicts: id.conflicts },
    fingerprints: { evaluation: evaluationFp, ...fps },
  };
}

export const CRITERIA_CODES: RuleCode[] = ['DOC-1', 'QUAL-1', 'QUAL-2', 'REPEAT-1', 'HMO-1'];
export type { CriterionOutcome };
