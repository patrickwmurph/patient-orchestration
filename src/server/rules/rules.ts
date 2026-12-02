/**
 * SC-CARD-1.1 rule implementations (sources/04, rules/catalog.md). Pure functions.
 * Each rule reports outcome, explanation with page references, and linked evidence.
 * Unknown or missing evidence never passes. Absent != false != conflicting.
 */
import { addDays, inWindow, FactSet, Group, norm, normId, pagesOf } from './facts';
import type { CriterionOutcome, EvidenceLink, IdentityResolutionInput, Fact, Priority, RuleResult, CoverageState, IdentityState, PaRequirement, RuleCode } from './types';
import type { Json } from '../adapter';

export interface Windows {
  asOf: string;
  pri2Start: string; // asOf - 14 => 2026-09-17
  covStart: string; // asOf - 30 => 2026-09-01
  restEcgStart: string; // asOf - 90 => 2026-07-03
  exerciseStart: string; // asOf - 180 => 2026-04-04
}
export const windowsFor = (asOf: string): Windows => ({
  asOf,
  pri2Start: addDays(asOf, -14),
  covStart: addDays(asOf, -30),
  restEcgStart: addDays(asOf, -90),
  exerciseStart: addDays(asOf, -180),
});

const link = (role: EvidenceLink['role'], ids: string[]): EvidenceLink[] => ids.map((factId) => ({ factId, role }));
const notFuture = (d: Json, w: Windows) => typeof d === 'string' && d <= w.asOf;

// ---------------------------------------------------------------- shared selectors

/** Stress-echo orders (never consults; DOC-1: a consult does not substitute). */
export function stressEchoOrders(fs: FactSet): Group[] {
  return fs.kind('order').filter((g) => {
    const p = g.str('order.procedure');
    return !!p && /stress\s*echo/i.test(p) && g.str('order.service_type') !== 'consult';
  });
}

/** Signed, dated (not future) clinical assessments, newest first. */
export function signedAssessments(fs: FactSet, w: Windows): Group[] {
  return fs
    .kind('assessment')
    .filter((g) => g.bool('assessment.signed') === true && notFuture(g.v('assessment.date'), w))
    .sort((a, b) => String(b.v('assessment.date')).localeCompare(String(a.v('assessment.date'))) || a.key.localeCompare(b.key));
}

const isInterpretedReport = (t: Group) =>
  t.str('test.report_availability') === 'attached' &&
  t.bool('test.report_present') === true &&
  t.bool('test.final') === true &&
  t.bool('test.interpretation_present') === true &&
  !!t.str('test.interpretation');

const terms = (t: Group) => t.arr('test.finding_terms').filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase());

const testType = (t: Group): string => {
  const x = (t.str('test.type') ?? '').toLowerCase();
  if (x === 'stress_echo' || x === 'stress_echocardiogram') return 'stress_echo';
  return x;
};

// ---------------------------------------------------------------- Priority PRI-1..4

const RESTING_QUALIFYING_TERMS = ['nonspecific_st_t_changes', 'abnormal', 'abnormal_ecg', 'nondiagnostic', 'nondiagnostic_ecg'];
const RESTING_NEGATIVE_TERMS = ['normal_sinus_rhythm', 'no_abnormal_or_nondiagnostic_finding', 'normal', 'normal_ecg'];
const EXERCISE_QUALIFYING_TERMS = ['equivocal_exercise_ecg', 'equivocal'];
const EXERCISE_NONQUALIFYING_TERMS = ['normal_exercise_ecg', 'negative_exercise_ecg', 'positive_exercise_ecg', 'abnormal_exercise_ecg', 'normal', 'negative'];

type TimingClass = 'urgent' | 'expedited' | 'ordinary' | 'unrecognized' | null;
export function orderTimingClass(text: string | null): TimingClass {
  if (!text) return null;
  if (/urgent/i.test(text)) return 'urgent';
  if (/expedit/i.test(text)) return 'expedited';
  if (/next available|routine/i.test(text)) return 'ordinary';
  return 'unrecognized';
}

export interface PriorityEval {
  priority: Priority;
  results: RuleResult[];
  priorityGroup: Group | null;
}

export function evaluatePriority(fs: FactSet, w: Windows): PriorityEval {
  const addressing = signedAssessments(fs, w).filter(
    (g) => g.str('assessment.symptom_course') || g.str('assessment.requested_review') || g.v('assessment.symptom_change_date') || g.str('assessment.rest_symptom_evidence'),
  );
  const orders = stressEchoOrders(fs);
  const order = orders[0];
  const orderTiming = order?.str('order.requested_timing') ?? null;
  const orderClass = orderTimingClass(orderTiming);
  const highRiskTests = fs
    .kind('test')
    .filter((t) => isInterpretedReport(t) && t.bool('test.high_risk_finding') === true && notFuture(t.v('test.date'), w));

  const classify = (n: Group) => {
    const reqRaw = n.str('assessment.requested_review');
    const req = reqRaw ? reqRaw.toLowerCase() : null;
    const restNew = n.bool('assessment.new_rest_episode_documented') === true;
    const changeDate = n.v('assessment.symptom_change_date');
    const material = n.bool('assessment.material_symptom_increase_documented') === true;
    const materialInWindow = material && inWindow(changeDate, w.pri2Start, w.asOf);
    return { req, restNew, materialInWindow, changeDate, material };
  };

  const results: RuleResult[] = [];
  const mk = (code: RuleCode, triggered: boolean, explanation: string, evidence: EvidenceLink[], details: Record<string, Json> = {}): RuleResult => ({
    code,
    outcome: triggered ? 'triggered' : 'not_triggered',
    explanation,
    evidence,
    details,
  });

  if (!addressing.length) {
    const exp = 'No dated, signed clinical note addressing symptom timing, severity or review request is present.';
    results.push(mk('PRI-1', false, exp, []), mk('PRI-2', false, exp, []), mk('PRI-3', false, exp, []));
    results.push(mk('PRI-4', true, `${exp} Refer to cardiology clinical triage owner for clarification; no priority is guessed.`, [], { reason: 'absent_priority_evidence' }));
    return { priority: 'unable_to_determine', results, priorityGroup: null };
  }

  const newestDate = addressing[0].v('assessment.date');
  const newest = addressing.filter((g) => g.v('assessment.date') === newestDate);
  const n = newest[0];
  const c = classify(n);
  const ref = pagesOf([n]);
  const noteEv = n.ids('assessment.date', 'assessment.signed', 'assessment.requested_review', 'assessment.new_rest_episode_documented', 'assessment.symptom_change_date', 'assessment.material_symptom_increase_documented', 'assessment.symptom_course');
  const older = addressing.filter((g) => g.v('assessment.date') !== newestDate);
  const details: Record<string, Json> = {
    priority_note_group: n.key,
    priority_note_date: newestDate as Json,
    superseded_notes: older.map((g) => `${g.key}@${g.v('assessment.date')}`),
    order_timing: orderTiming,
    order_timing_class: orderClass,
  };

  // Conflict between same-date newest notes
  const sameDateConflict = newest.length > 1 && newest.some((g) => JSON.stringify(classify(g)) !== JSON.stringify(c));

  const pri1Reasons: string[] = [];
  if (c.restNew) pri1Reasons.push('new symptoms at rest');
  if (highRiskTests.length) pri1Reasons.push(`clinician-interpreted high-risk finding${pagesOf(highRiskTests)}`);
  const pri1 = !sameDateConflict && c.req === 'urgent' && pri1Reasons.length > 0;
  results.push(
    mk(
      'PRI-1',
      pri1,
      pri1
        ? `Signed note dated ${newestDate}${ref} explicitly requests urgent review because of ${pri1Reasons.join(' and ')}. Notify cardiology clinical triage owner immediately; scheduling and routine handoff held until reviewed. Insurance/PA work does not delay this.`
        : c.req === 'urgent'
          ? `Signed note dated ${newestDate}${ref} requests urgent review but no documented reason (rest symptoms, high-risk finding) was identified.`
          : `Newest signed priority note (${newestDate}${ref}) does not explicitly request urgent review.`,
      [...link('supporting', pri1 ? noteEv : []), ...link('supporting', pri1 ? highRiskTests.flatMap((t) => t.ids('test.high_risk_finding', 'test.interpretation')) : []), ...link('considered', pri1 ? [] : noteEv)],
      details,
    ),
  );

  const pri2Basis: string[] = [];
  if (c.req === 'expedited') pri2Basis.push('explicit expedited review request');
  if (c.materialInWindow) pri2Basis.push(`material symptom increase dated ${c.changeDate} (within ${w.pri2Start}..${w.asOf})`);
  const pri2 = !pri1 && !sameDateConflict && pri2Basis.length > 0 && c.req !== 'urgent';
  results.push(
    mk(
      'PRI-2',
      pri2,
      pri2
        ? `No PRI-1 trigger; signed note dated ${newestDate}${ref} documents ${pri2Basis.join(' and ')}. Route to cardiology clinical review with expedited priority; admin work may proceed in parallel.`
        : pri1
          ? 'Not evaluated as the governing tier: PRI-1 applies.'
          : `No explicit expedited request and no material increase dated within ${w.pri2Start}..${w.asOf}${c.material && !c.materialInWindow ? ` (increase dated ${c.changeDate ?? 'undated'} is outside the window)` : ''}.`,
      link(pri2 ? 'supporting' : 'considered', noteEv),
      details,
    ),
  );

  const conflicts: string[] = [];
  if (sameDateConflict) conflicts.push(`signed notes dated ${newestDate} disagree on timing/severity`);
  if (c.req === 'urgent' && !pri1) conflicts.push('urgent request without a documented reason');
  if (c.req && !['urgent', 'expedited', 'routine'].includes(c.req)) conflicts.push(`unrecognized review request "${c.req}"`);
  let pri3 = false;
  if (!pri1 && !pri2 && !conflicts.length) {
    if (c.restNew) conflicts.push('new rest symptoms documented without an explicit urgent request');
    else if (orderClass === 'urgent' || orderClass === 'expedited') conflicts.push(`signed order requests "${orderTiming}" but newest note describes ordinary timing`);
    else if (orderClass === null) conflicts.push('signed stress-echo order does not state requested timing');
    else if (orderClass === 'unrecognized') conflicts.push(`order timing "${orderTiming}" not recognized`);
    else pri3 = true;
  }
  results.push(
    mk(
      'PRI-3',
      pri3,
      pri3
        ? `Neither PRI-1 nor PRI-2 supported; signed order requests "${orderTiming}"${pagesOf([order])} and signed note dated ${newestDate}${ref} ${c.req === 'routine' ? 'requests routine review' : 'contains no urgent/expedited request or dated material increase'}. Route through standard cardiology intake review.`
        : pri1 || pri2
          ? `Not applicable: ${pri1 ? 'PRI-1' : 'PRI-2'} applies.`
          : `Ordinary timing not established: ${conflicts.join('; ')}.`,
      [...link('considered', noteEv), ...link('considered', order ? order.ids('order.requested_timing') : [])],
      details,
    ),
  );

  const pri4 = !pri1 && !pri2 && !pri3;
  results.push(
    mk(
      'PRI-4',
      pri4,
      pri4 ? `Unable to determine priority: ${conflicts.join('; ')}. Refer to cardiology clinical triage owner for clarification; no priority guessed.` : 'Priority determinable from signed clinical evidence.',
      link('considered', noteEv),
      { ...details, conflicts },
    ),
  );

  const priority: Priority = pri1 ? 'urgent' : pri2 ? 'expedited' : pri3 ? 'routine' : 'unable_to_determine';
  return { priority, results, priorityGroup: n };
}

// ---------------------------------------------------------------- ID-1

const IDENTITY_FIELDS = ['patient.name', 'patient.dob', 'id.packet', 'id.mrn', 'id.member', 'id.untyped_record', 'id.clinical_record'];
export const IDENTITY_TYPE_LABEL: Record<string, string> = {
  'patient.name': 'Patient name',
  'patient.dob': 'Date of birth',
  'id.packet': 'Packet/referral ID',
  'id.mrn': 'MRN',
  'id.member': 'Insurer member ID',
  'id.untyped_record': 'Unlabeled header identifier',
  'id.clinical_record': 'Clinical record identifier',
};

export function sourceKindForSection(section: string | null): string {
  if (!section) return 'other';
  if (section === 'fax_cover' || section === 'referral_transmission') return 'referral';
  if (section === 'order_form') return 'order';
  if (section === 'registration') return 'registration';
  if (section === 'insurance_card') return 'card';
  if (section === 'benefits_response') return 'benefits';
  if (section === 'insurance_card_and_benefits') return 'insurance';
  if (/^clinical_|_report$|reports_and_supplements/.test(section)) return 'clinical';
  return 'other';
}

interface IdObs { fact: Fact; typeKey: string; field: string; norm: string; kind: string }

function identityObs(groups: Group[], extra: Fact[]): IdObs[] {
  const out: IdObs[] = [];
  const sectionByGroup = new Map(groups.map((g) => [g.key, g.str('identity.source_section')]));
  const push = (f: Fact) => {
    if (!IDENTITY_FIELDS.includes(f.fieldKey) || typeof f.value !== 'string' || !f.value.trim()) return;
    const n = f.fieldKey === 'patient.name' ? norm(f.value) : f.fieldKey === 'patient.dob' ? f.value.trim() : normId(f.value);
    const typeKey = f.fieldKey === 'id.member' ? `id.member|${(f.issuerScope ?? 'unknown issuer').toLowerCase()}` : f.fieldKey;
    out.push({ fact: f, typeKey, field: f.fieldKey, norm: n, kind: sourceKindForSection(sectionByGroup.get(f.groupKey) ?? null) });
  };
  for (const g of groups) for (const f of g.fields.values()) push(f);
  for (const f of extra) push(f);
  return out;
}

export interface IdentityEval {
  state: IdentityState;
  result: RuleResult;
  conflicts: { type: string; values: { value: string; factIds: string[] }[] }[];
  projection: { name: string | null; dob: string | null; mrn: string | null; memberId: string | null };
  identityFacts: Fact[];
}

export function evaluateIdentity(fs: FactSet, superseded: Fact[], resolution: IdentityResolutionInput | null, currentFingerprint: string): IdentityEval {
  const groups = fs.kind('identity');
  const obs = identityObs(groups, superseded);
  const byType = new Map<string, IdObs[]>();
  for (const o of obs) byType.set(o.typeKey, [...(byType.get(o.typeKey) ?? []), o]);

  const conflicts: IdentityEval['conflicts'] = [];
  for (const [type, list] of byType) {
    const vals = new Map<string, { value: string; factIds: string[] }>();
    for (const o of list) {
      const e = vals.get(o.norm) ?? { value: String(o.fact.value), factIds: [] };
      e.factIds.push(o.fact.id);
      vals.set(o.norm, e);
    }
    if (vals.size > 1) conflicts.push({ type, values: [...vals.values()] });
  }
  const corrected = groups.some((g) => [...g.fields.values()].some((f) => f.origin === 'correction' && IDENTITY_FIELDS.includes(f.fieldKey)));

  const kindsWith = (field: string) => new Set(obs.filter((o) => o.field === field && !superseded.includes(o.fact)).map((o) => o.kind));
  const missing: string[] = [];
  for (const field of ['patient.name', 'patient.dob']) {
    const k = kindsWith(field);
    if (!k.has('registration')) missing.push(`${IDENTITY_TYPE_LABEL[field]} on registration`);
    if (![...k].some((x) => x === 'referral' || x === 'order' || x === 'clinical')) missing.push(`${IDENTITY_TYPE_LABEL[field]} on referral/order/clinical record`);
  }
  const memberObs = obs.filter((o) => o.field === 'id.member' && !superseded.includes(o.fact));
  if (!memberObs.length) missing.push('insurer member ID evidence');
  else if (new Set(memberObs.map((o) => o.fact.groupKey)).size < 2) missing.push('a second member ID source (registration/card/benefits) to compare');

  const pick = (field: string): string | null => {
    const list = obs.filter((o) => o.field === field && !superseded.includes(o.fact));
    const distinct = [...new Set(list.map((o) => o.norm))];
    return distinct.length === 1 ? String(list[0].fact.value) : null;
  };
  const projection = { name: pick('patient.name'), dob: pick('patient.dob'), mrn: pick('id.mrn'), memberId: pick('id.member') };

  const allIdFactIds = obs.map((o) => o.fact.id);
  const conflictText = conflicts
    .map((c) => `${IDENTITY_TYPE_LABEL[c.type.split('|')[0]]}: ${c.values.map((v) => `"${v.value}" (${v.factIds.length} source${v.factIds.length > 1 ? 's' : ''})`).join(' vs ')}`)
    .join('; ');

  // Explicit human verification (never auto-select a winning value)
  const resolutionValid =
    resolution?.decision === 'verified' &&
    resolution.fingerprint === currentFingerprint &&
    conflicts.every((c) => typeof resolution.accepted[c.type] === 'string' && c.values.some((v) => (c.type === 'patient.name' ? norm(v.value) : c.type === 'patient.dob' ? v.value : normId(v.value)) === (c.type === 'patient.name' ? norm(resolution.accepted[c.type]) : c.type === 'patient.dob' ? resolution.accepted[c.type] : normId(resolution.accepted[c.type])))) &&
    conflicts.every((c) => c.values.every((v) => v.factIds.every((id) => resolution.acknowledgedFactIds.includes(id))));
  const stale = resolution?.decision === 'verified' && resolution.fingerprint !== currentFingerprint;

  let state: IdentityState;
  let explanation: string;
  if (resolutionValid && resolution) {
    state = 'verified';
    for (const c of conflicts) {
      const field = c.type.split('|')[0];
      const val = resolution.accepted[c.type];
      if (field === 'patient.name') projection.name = val;
      if (field === 'patient.dob') projection.dob = val;
      if (field === 'id.mrn') projection.mrn = val;
      if (field === 'id.member') projection.memberId = val;
    }
    explanation = `Identity verified by explicit human resolution (${resolution.actor}, ${resolution.createdAt})${conflicts.length ? ` resolving ${conflictText}` : ''}${missing.length ? `; verifier accepted despite missing: ${missing.join(', ')}` : ''}. Original conflicting source evidence is preserved.`;
  } else if (conflicts.length) {
    state = 'conflicting';
    explanation = `Identity conflicting: ${conflictText}. Both values and sources sent to intake verification; PA submission and scheduling held. No winning value is auto-selected.${stale ? ' A prior verification is stale because identity evidence changed.' : ''}`;
  } else if (corrected) {
    state = 'pending';
    explanation = 'Identity evidence was corrected; a correction alone is not an automatic winner. Explicit intake verification required.';
  } else if (missing.length) {
    state = 'pending';
    explanation = `Identity pending: missing ${missing.join('; ')}. Route to intake for verification.`;
  } else {
    state = 'verified';
    explanation = `All like-typed identifiers agree across sources (name, DOB, ${[...byType.keys()].filter((k) => !k.startsWith('patient')).map((k) => IDENTITY_TYPE_LABEL[k.split('|')[0]]).join(', ')}); different identifier types are not compared with each other.`;
  }

  const conflictIds = new Set(conflicts.flatMap((c) => c.values.flatMap((v) => v.factIds)));
  return {
    state,
    conflicts,
    projection,
    identityFacts: obs.map((o) => o.fact),
    result: {
      code: 'ID-1',
      outcome: state,
      explanation,
      evidence: allIdFactIds.map((id) => ({ factId: id, role: conflictIds.has(id) ? 'contradicting' : 'supporting' })),
      details: { conflicts: conflicts as unknown as Json, missing, resolution_id: resolutionValid ? resolution!.id : null, resolution_stale: stale },
    },
  };
}

// ---------------------------------------------------------------- COV-1 and plan

export const PLAN_CATALOG: { code: RuleCode; product: string; pa: PaRequirement; hmo: boolean }[] = [
  { code: 'PLAN-SCMA', product: 'Summit Crest Medicare Advantage', pa: 'required', hmo: false },
  { code: 'PLAN-HSPPO', product: 'Harborstone Health Commercial PPO', pa: 'not_required', hmo: false },
  { code: 'PLAN-HSHMO', product: 'Harborstone Health Commercial HMO', pa: 'required', hmo: true },
  { code: 'PLAN-LCH', product: 'Lakeshore Community Health Managed Medicaid', pa: 'required', hmo: false },
];

export interface CoverageEval {
  state: CoverageState;
  result: RuleResult;
  exactProduct: string | null;
  productAgreed: boolean;
  planResults: RuleResult[];
  plan: (typeof PLAN_CATALOG)[number] | null;
  paRequirement: PaRequirement;
}

export function evaluateCoverage(fs: FactSet, w: Windows): CoverageEval {
  const reg = fs.kind('registration')[0];
  const cards = fs.kind('card');
  const insuranceGroups = [...(reg ? [reg] : []), ...cards];
  const benefitsAll = fs.kind('benefits');
  const benefits = benefitsAll.filter((b) => notFuture(b.v('benefits.response_date'), w));
  const future = benefitsAll.filter((b) => typeof b.v('benefits.response_date') === 'string' && !notFuture(b.v('benefits.response_date'), w));

  const products = [
    ...insuranceGroups.map((g) => ({ g, v: g.str('insurance.product'), id: g.fact('insurance.product')?.id })),
    ...benefits.map((g) => ({ g, v: g.str('benefits.product'), id: g.fact('benefits.product')?.id })),
  ].filter((p) => p.v);
  const distinctProducts = [...new Set(products.map((p) => norm(p.v!)))];
  const productAgreed = distinctProducts.length === 1;
  const exactProduct = productAgreed ? products[0].v!.trim() : null;
  const plan = exactProduct ? (PLAN_CATALOG.find((p) => norm(p.product) === norm(exactProduct)) ?? null) : null;
  const paRequirement: PaRequirement = plan ? plan.pa : 'unknown';

  const memberIds = insuranceGroups.map((g) => ({ g, v: g.str('insurance.member_id') })).filter((m) => m.v);
  const distinctMembers = [...new Set(memberIds.map((m) => normId(m.v!)))];
  const insuranceProducts = [...new Set(insuranceGroups.map((g) => g.str('insurance.product')).filter((x): x is string => !!x).map(norm))];

  const evidenceIds = [
    ...insuranceGroups.flatMap((g) => g.ids('insurance.product', 'insurance.member_id')),
    ...benefits.flatMap((g) => g.ids('benefits.response_date', 'benefits.member_id', 'benefits.product', 'benefits.status', 'benefits.start_date', 'benefits.end_date', 'benefits.termination_date', 'benefits.status_text')),
  ];

  let state: CoverageState;
  let explanation: string;
  const details: Record<string, Json> = { exact_product: exactProduct, ignored_future_responses: future.map((g) => g.key) };
  const recent = benefits.filter((b) => inWindow(b.v('benefits.response_date'), w.covStart, w.asOf));

  if (distinctMembers.length > 1 || insuranceProducts.length > 1) {
    state = 'conflicting';
    explanation = `Registration/card insurance evidence disagrees (${distinctMembers.length > 1 ? `member IDs ${distinctMembers.join(' vs ')}` : `products ${insuranceProducts.join(' vs ')}`})${pagesOf(insuranceGroups)}. Verify with intake/benefits before PA submission or scheduling.`;
  } else if (!recent.length) {
    state = 'pending';
    explanation = benefits.length
      ? `Benefits response(s) dated ${benefits.map((b) => b.v('benefits.response_date')).join(', ')} are older than ${w.covStart}; a dated response within 30 days is required. Coverage pending.`
      : `No dated benefits response in packet; card/face-sheet entry alone${pagesOf(insuranceGroups)} leaves coverage pending. Obtain current E&B before PA submission or scheduling.`;
  } else {
    const newestDate = recent.map((b) => String(b.v('benefits.response_date'))).sort().at(-1)!;
    const newest = recent.filter((b) => b.v('benefits.response_date') === newestDate);
    const outcomes = newest.map((b) => {
      const mid = b.str('benefits.member_id');
      const prod = b.str('benefits.product');
      const memberMatch = !!mid && distinctMembers.length === 1 && normId(mid) === distinctMembers[0];
      const productMatch = !!prod && (insuranceProducts.length === 0 || norm(prod) === insuranceProducts[0]);
      const status = (b.str('benefits.status') ?? '').toLowerCase();
      const start = b.v('benefits.start_date');
      const end = b.v('benefits.end_date');
      const term = b.v('benefits.termination_date');
      const endedBefore = (typeof end === 'string' && end < w.asOf) || (typeof term === 'string' && term < w.asOf);
      if (!memberMatch || !productMatch) return { b, s: 'conflicting' as const, why: `benefits response${pagesOf([b])} ${!memberMatch ? `member ID "${mid ?? 'missing'}" does not match registration/card` : `product "${prod}" does not match registration/card`}` };
      if (status === 'inactive' || endedBefore) return { b, s: 'inactive' as const, why: `benefits response dated ${newestDate}${pagesOf([b])} states coverage ${b.str('benefits.status_text') ?? status}${typeof term === 'string' ? ` (terminated ${term})` : ''}; not active on ${w.asOf}` };
      const activeOn = status === 'active' && (typeof start !== 'string' || start <= w.asOf) && (typeof end !== 'string' || end >= w.asOf);
      if (activeOn) return { b, s: 'verified' as const, why: `benefits response dated ${newestDate}${pagesOf([b])} matches member ${mid} and exact product "${prod}" and states coverage active on ${w.asOf}` };
      return { b, s: 'pending' as const, why: `benefits response dated ${newestDate}${pagesOf([b])} does not state coverage active on ${w.asOf} (status "${status || 'not stated'}")` };
    });
    const states = [...new Set(outcomes.map((o) => o.s))];
    state = states.length === 1 ? states[0] : 'conflicting';
    explanation =
      states.length === 1
        ? `Coverage ${state}: ${outcomes.map((o) => o.why).join('; ')}.`
        : `Coverage conflicting: same-date benefits responses disagree (${outcomes.map((o) => o.why).join('; ')}).`;
    if (state === 'conflicting' && states.length === 1) explanation = `Coverage conflicting: ${outcomes.map((o) => o.why).join('; ')}. Verify with intake/benefits.`;
  }

  const planResults: RuleResult[] = PLAN_CATALOG.map((p) => {
    const applies = plan?.code === p.code;
    return {
      code: p.code,
      outcome: applies ? 'applicable' : 'not_applicable',
      explanation: applies
        ? `Exact product "${p.product}" confirmed consistently across ${products.length} insurance source(s)${pagesOf(products.map((x) => x.g))}. Stress echo PA ${p.pa === 'required' ? 'REQUIRED' : 'NOT required (bypass PA submission only; coverage, evidence and clinical checks still apply)'}${p.hmo ? '; HMO-1 applies' : ''}.`
        : !exactProduct
          ? `Exact product cannot be confirmed (${distinctProducts.length ? `sources disagree: ${distinctProducts.join(' vs ')}` : 'no product stated'}); PA requirement unknown and must be verified.`
          : `Exact product is "${exactProduct}", not "${p.product}".`,
      evidence: applies ? link('supporting', products.map((x) => x.id!).filter(Boolean)) : [],
      details: { product: p.product, pa_requirement: p.pa },
    };
  });

  return {
    state,
    exactProduct,
    productAgreed,
    plan,
    paRequirement,
    planResults,
    result: { code: 'COV-1', outcome: state, explanation, evidence: link('considered', evidenceIds), details },
  };
}

// ---------------------------------------------------------------- DOC-1

export function evaluateDoc1(fs: FactSet, w: Windows): RuleResult {
  const orders = stressEchoOrders(fs);
  const consults = fs.kind('consult');
  const missing: string[] = [];
  const ev: EvidenceLink[] = [];
  const signedValues = new Set(orders.map((o) => o.bool('order.signed')));
  const qualifyingOrder = orders.find((o) => o.bool('order.signed') === true && o.str('order.procedure') && o.str('order.indication'));
  if (!orders.length) missing.push(`signed outpatient stress echocardiogram order${consults.length ? ' (a consult referral is present but does not substitute for the imaging order)' : ''}`);
  else if (signedValues.size > 1) missing.push('stress-echo orders disagree on signature status (conflicting)');
  else if (!qualifyingOrder) {
    const o = orders[0];
    if (o.bool('order.signed') !== true) missing.push(`order signature (${o.bool('order.signed') === false ? 'documented unsigned' : 'not documented'})`);
    if (!o.str('order.procedure')) missing.push('procedure named on order');
    if (!o.str('order.indication')) missing.push('indication on order');
  }
  if (qualifyingOrder) ev.push(...link('supporting', qualifyingOrder.ids('order.procedure', 'order.indication', 'order.signed', 'order.date', 'order.provider')));

  const sigEvents = fs.kind('order_signature').filter((s) => qualifyingOrder && s.str('order_signature.order_key') === qualifyingOrder.str('order.local_order_key'));
  const sigNote = sigEvents.length
    ? ` Additional signature event(s) for this order: ${sigEvents.map((s) => `${s.str('order_signature.source_text')} ${s.v('order_signature.date')}${pagesOf([s])}`).join('; ')} (order form date ${qualifyingOrder?.v('order.date')}). Treated as non-material: the order is signed in both and no rule depends on the order date (decision D6).`
    : '';

  const assessments = signedAssessments(fs, w);
  const qualifyingAssessment = assessments.find((a) => a.str('assessment.symptom_course') && (a.str('assessment.relevant_history') || fs.kind('context').some((c) => c.key === 'context:history' && c.str('context.text'))));
  if (!qualifyingAssessment) {
    const any = fs.kind('assessment')[0];
    if (!any) missing.push('dated, signed clinical assessment');
    else {
      if (!assessments.length) missing.push('assessment signature and date');
      else missing.push('symptom course and relevant history in signed assessment');
    }
  } else ev.push(...link('supporting', qualifyingAssessment.ids('assessment.date', 'assessment.signed', 'assessment.symptom_course', 'assessment.relevant_history')));

  const outcome: CriterionOutcome = missing.length ? 'insufficient_conflicting' : 'supported';
  return {
    code: 'DOC-1',
    outcome,
    explanation:
      outcome === 'supported'
        ? `Signed stress-echo order names procedure "${qualifyingOrder!.str('order.procedure')}" and indication${pagesOf([qualifyingOrder])}; dated signed assessment (${qualifyingAssessment!.v('assessment.date')}${pagesOf([qualifyingAssessment])}) documents symptom course and relevant history.${sigNote}`
        : `Required documents insufficient/conflicting: missing ${missing.join('; ')}.`,
    evidence: ev,
    details: { missing, order_group: qualifyingOrder?.key ?? null, assessment_group: qualifyingAssessment?.key ?? null, consult_groups: consults.map((c) => c.key) },
  };
}

// ---------------------------------------------------------------- QUAL-1

const CHEST_RE = /chest\s+(discomfort|pressure|pain|tightness)/i;
const DYSPNEA_RE = /dyspnea|shortness\s+of\s+breath|breathless/i;

export function evaluateQual1(fs: FactSet, w: Windows): RuleResult {
  const a = signedAssessments(fs, w)[0];
  if (!a) return { code: 'QUAL-1', outcome: 'insufficient_conflicting', explanation: 'No dated, signed assessment available.', evidence: [], details: { missing: ['signed assessment'] } };
  const chest = a.bool('assessment.exertional_chest_discomfort');
  const dysp = a.bool('assessment.exertional_dyspnea');
  const concern = a.bool('assessment.ischemia_concern');
  const order = stressEchoOrders(fs).find((o) => o.bool('order.signed') === true);
  const ind = order?.str('order.indication') ?? '';
  const linked = (chest === true && CHEST_RE.test(ind)) || (dysp === true && DYSPNEA_RE.test(ind));
  const aEv = a.ids('assessment.exertional_chest_discomfort', 'assessment.exertional_dyspnea', 'assessment.ischemia_concern', 'assessment.postprandial_seated_discomfort_documented', 'assessment.rest_symptom_evidence');
  const oEv = order ? order.ids('order.indication', 'order.signed') : [];
  const ref = `assessment ${a.v('assessment.date')}${pagesOf([a])}`;

  if (concern === true)
    return { code: 'QUAL-1', outcome: 'supported', explanation: `Signed ${ref} explicitly states the treating clinician's concern for possible coronary ischemia.`, evidence: link('supporting', a.ids('assessment.ischemia_concern')), details: {} };
  if ((chest === true || dysp === true) && linked)
    return {
      code: 'QUAL-1',
      outcome: 'supported',
      explanation: `Signed ${ref} documents exertional ${[chest === true ? 'chest discomfort' : null, dysp === true ? 'dyspnea' : null].filter(Boolean).join(' and ')}; signed stress-echo order${pagesOf([order])} indication "${ind}" addresses that symptom.`,
      evidence: [...link('supporting', aEv), ...link('supporting', oEv)],
      details: {},
    };
  const nonexertional =
    a.bool('assessment.postprandial_seated_discomfort_documented') === true || a.str('assessment.rest_symptom_evidence') === 'seated_post_meal' || (chest === false && dysp === false);
  if (nonexertional && chest !== true && dysp !== true && a.bool('assessment.final') !== false)
    return {
      code: 'QUAL-1',
      outcome: 'not_met',
      explanation: `Complete signed ${ref} affirmatively documents a nonexertional complaint${chest === false && dysp === false ? ' and denies exertional chest discomfort and exertional dyspnea' : ''}, with ${concern === false ? 'the clinician explicitly stating no concern' : 'no stated concern'} for possible coronary ischemia. Criterion not met (this is not a payer denial).`,
      evidence: link('contradicting', aEv),
      details: {},
    };
  return {
    code: 'QUAL-1',
    outcome: 'insufficient_conflicting',
    explanation:
      chest === true || dysp === true
        ? `Signed ${ref} documents exertional symptoms but the signed stress-echo order indication "${ind || 'missing'}" does not identify that indication.`
        : `Signed ${ref} does not document exertional chest discomfort/dyspnea or ischemia concern, and does not affirmatively document a nonexertional complaint.`,
    evidence: [...link('considered', aEv), ...link('considered', oEv)],
    details: {},
  };
}

// ---------------------------------------------------------------- QUAL-2

type BranchStatus = 'supported' | 'failed' | 'missing';
interface Branch { status: BranchStatus; why: string; ev: EvidenceLink[] }

function restingBranch(fs: FactSet, w: Windows): Branch {
  const tests = fs.kind('test').filter((t) => testType(t) === 'resting_ecg');
  const interp = tests.filter((t) => isInterpretedReport(t) && inWindow(t.v('test.date'), w.restEcgStart, w.asOf));
  const ev = (t: Group, role: EvidenceLink['role']) => link(role, t.ids('test.type', 'test.date', 'test.interpretation', 'test.finding_terms', 'test.abnormal_or_nondiagnostic', 'test.final', 'test.report_present'));
  const qualifying = interp.filter((t) => {
    const flag = t.bool('test.abnormal_or_nondiagnostic');
    const ts = terms(t);
    const neg = flag === false || ts.some((x) => RESTING_NEGATIVE_TERMS.includes(x));
    const pos = flag === true || ts.some((x) => RESTING_QUALIFYING_TERMS.includes(x));
    return pos && !neg;
  });
  if (qualifying.length) {
    const t = qualifying[0];
    return { status: 'supported', why: `Branch A supported: clinician-interpreted resting ECG dated ${t.v('test.date')}${pagesOf([t])}: "${t.str('test.interpretation')}"`, ev: ev(t, 'supporting') };
  }
  const negatives = interp.filter((t) => {
    const flag = t.bool('test.abnormal_or_nondiagnostic');
    const ts = terms(t);
    return (flag === false || ts.some((x) => RESTING_NEGATIVE_TERMS.includes(x))) && !(flag === true || ts.some((x) => RESTING_QUALIFYING_TERMS.includes(x)));
  });
  const excluded = fs.kind('history').find((h) => h.bool('history.signed') === true && h.bool('history.resting_ecg_branch_excluded') === true);
  if (negatives.length) return { status: 'failed', why: `Branch A not satisfied: in-window resting ECG dated ${negatives[0].v('test.date')}${pagesOf(negatives)} is normal/negative ("${negatives[0].str('test.interpretation')}")`, ev: negatives.flatMap((t) => ev(t, 'contradicting')) };
  if (excluded) return { status: 'failed', why: `Branch A excluded by signed test history${pagesOf([excluded])}`, ev: link('contradicting', excluded.ids('history.resting_ecg_branch_excluded')) };
  const unclassified = interp.filter((t) => !qualifying.includes(t));
  const others = tests.filter((t) => !interp.includes(t));
  const descr = [
    ...unclassified.map((t) => `resting ECG ${t.v('test.date')} interpretation not classifiable as abnormal/nondiagnostic/nonspecific ST-T`),
    ...others.map((t) => {
      const av = t.str('test.report_availability');
      if (av === 'attached' && typeof t.v('test.date') === 'string' && !inWindow(t.v('test.date'), w.restEcgStart, w.asOf)) return `resting ECG dated ${t.v('test.date')} is outside ${w.restEcgStart}..${w.asOf}`;
      return `resting ECG report ${av === 'explicitly_missing' ? 'explicitly missing' : av === 'reference_only' ? 'referenced only (no report/interpretation)' : 'not present or not final'}${pagesOf([t])}`;
    }),
  ];
  return { status: 'missing', why: `Branch A unsupported: ${descr.length ? descr.join('; ') : 'no resting ECG report documented'}`, ev: [...unclassified, ...others].flatMap((t) => ev(t, 'considered')) };
}

function exerciseBranch(fs: FactSet, w: Windows): Branch {
  const tests = fs.kind('test').filter((t) => testType(t) === 'exercise_ecg');
  const complete = tests.filter((t) => isInterpretedReport(t) && t.bool('test.measurements_present') === true && inWindow(t.v('test.date'), w.exerciseStart, w.asOf));
  const ev = (t: Group, role: EvidenceLink['role']) => link(role, t.ids('test.type', 'test.date', 'test.interpretation', 'test.finding_terms', 'test.final', 'test.report_present', 'test.measurements_present', 'test.report_availability'));
  const q = complete.find((t) => terms(t).some((x) => EXERCISE_QUALIFYING_TERMS.includes(x)));
  if (q) return { status: 'supported', why: `Branch B supported: complete clinician-interpreted exercise ECG dated ${q.v('test.date')}${pagesOf([q])} described as equivocal ("${q.str('test.interpretation')}")`, ev: ev(q, 'supporting') };
  const neg = complete.filter((t) => terms(t).some((x) => EXERCISE_NONQUALIFYING_TERMS.includes(x)));
  if (neg.length) return { status: 'failed', why: `Branch B not satisfied: complete in-window exercise ECG dated ${neg[0].v('test.date')}${pagesOf(neg)} is not equivocal`, ev: neg.flatMap((t) => ev(t, 'contradicting')) };
  const excluded = fs.kind('history').find((h) => h.bool('history.signed') === true && h.bool('history.exercise_ecg_branch_excluded') === true);
  if (excluded) return { status: 'failed', why: `Branch B excluded by signed test history${pagesOf([excluded])}`, ev: link('contradicting', excluded.ids('history.exercise_ecg_branch_excluded')) };
  const descr = tests.map((t) => {
    const d = t.v('test.date');
    const av = t.str('test.report_availability');
    const bits: string[] = [];
    if (av !== 'attached' || t.bool('test.report_present') !== true) bits.push(av === 'reference_only' ? 'referenced only; full report, measurements and interpretation absent' : 'report not present');
    else if (t.bool('test.measurements_present') !== true || t.bool('test.final') !== true || t.bool('test.interpretation_present') !== true) bits.push('report incomplete');
    if (typeof d === 'string' && !inWindow(d, w.exerciseStart, w.asOf)) bits.push(`dated ${d}, outside ${w.exerciseStart}..${w.asOf}`);
    if (!bits.length) bits.push('interpretation not classifiable as equivocal');
    return `exercise ECG ${d ?? 'undated'}${pagesOf([t])}: ${bits.join('; ')}`;
  });
  return { status: 'missing', why: `Branch B unsupported: ${descr.length ? descr.join('; ') : 'no exercise ECG report documented'}`, ev: tests.flatMap((t) => ev(t, 'considered')) };
}

export function evaluateQual2(fs: FactSet, w: Windows): RuleResult {
  const a = restingBranch(fs, w);
  const b = exerciseBranch(fs, w);
  let outcome: CriterionOutcome;
  let summary: string;
  if (a.status === 'supported' || b.status === 'supported') {
    outcome = 'supported';
    summary = 'QUAL-2 supported (at least one branch).';
  } else if (a.status === 'failed' && b.status === 'failed') {
    outcome = 'not_met';
    summary = 'QUAL-2 not met: dated reports/signed history establish that neither branch qualifies.';
  } else {
    outcome = 'insufficient_conflicting';
    summary = 'QUAL-2 insufficient: neither branch supported, and failure of both branches is not established (a normal result for one branch does not establish failure of a missing alternative).';
  }
  return { code: 'QUAL-2', outcome, explanation: `${summary} ${a.why}. ${b.why}.`, evidence: [...a.ev, ...b.ev], details: { branch_a: a.status, branch_b: b.status } };
}

// ---------------------------------------------------------------- REPEAT-1

export function evaluateRepeat1(fs: FactSet, w: Windows): RuleResult {
  const histories = fs
    .kind('history')
    .filter((h) => /stress_?echo/i.test(h.str('history.test_type') ?? '') && h.bool('history.signed') === true && notFuture(h.v('history.date'), w));
  const assessments = signedAssessments(fs, w);
  const performed: { date: string; src: Group; ids: string[] }[] = [];
  for (const h of histories) {
    const d = h.v('history.stress_echo_date');
    if (inWindow(d, w.exerciseStart, w.asOf)) performed.push({ date: d as string, src: h, ids: h.ids('history.stress_echo_date') });
    if (h.bool('history.performed_in_period') === true) performed.push({ date: String(d ?? 'in stated period'), src: h, ids: h.ids('history.performed_in_period') });
  }
  for (const t of fs.kind('test').filter((t) => testType(t) === 'stress_echo')) {
    if (inWindow(t.v('test.date'), w.exerciseStart, w.asOf)) performed.push({ date: t.v('test.date') as string, src: t, ids: t.ids('test.type', 'test.date') });
  }
  for (const a of assessments) {
    const d = a.v('assessment.prior_stress_echo_comparison_date');
    if (inWindow(d, w.exerciseStart, w.asOf)) performed.push({ date: d as string, src: a, ids: a.ids('assessment.prior_stress_echo_comparison_date') });
  }
  const none = histories.filter((h) => {
    const ps = h.v('history.period_start');
    const pe = h.v('history.period_end');
    return h.bool('history.performed_in_period') === false && typeof ps === 'string' && typeof pe === 'string' && ps <= w.exerciseStart && pe >= w.asOf;
  });
  const partialNone = histories.filter((h) => h.bool('history.performed_in_period') === false && !none.includes(h));

  if (performed.length && none.length)
    return {
      code: 'REPEAT-1',
      outcome: 'insufficient_conflicting',
      explanation: `Conflicting prior-test history: signed statement of no stress echo${pagesOf(none)} vs evidence of a stress echo dated ${performed.map((p) => p.date).join(', ')}${pagesOf(performed.map((p) => p.src))}.`,
      evidence: [...link('contradicting', none.flatMap((h) => h.ids('history.performed_in_period'))), ...link('contradicting', performed.flatMap((p) => p.ids))],
      details: {},
    };
  if (performed.length) {
    const changeFacts = [
      ...histories.map((h) => ({ v: h.bool('history.material_change_after_test'), g: h, id: h.fact('history.material_change_after_test')?.id })),
      ...assessments.map((a) => ({ v: a.bool('assessment.material_change_since_prior_stress_echo'), g: a, id: a.fact('assessment.material_change_since_prior_stress_echo')?.id })),
    ].filter((c) => c.v !== null);
    const vals = new Set(changeFacts.map((c) => c.v));
    const explanationGroup = [...histories, ...assessments].find((g) => g.str('history.repeat_explanation') || g.str('assessment.repeat_explanation'));
    const dates = [...new Set(performed.map((p) => p.date))].join(', ');
    const ids = [...performed.flatMap((p) => p.ids), ...changeFacts.map((c) => c.id!).filter(Boolean)];
    if (vals.size > 1)
      return { code: 'REPEAT-1', outcome: 'insufficient_conflicting', explanation: `Stress echo performed ${dates}; signed sources disagree on material symptom change since that test.`, evidence: link('contradicting', ids), details: {} };
    if (vals.has(false))
      return {
        code: 'REPEAT-1',
        outcome: 'not_met',
        explanation: `Equivalent stress echocardiogram performed ${dates} (within ${w.exerciseStart}..${w.asOf})${pagesOf(performed.map((p) => p.src))}; signed clinician documentation states no material symptom change after that test${pagesOf(changeFacts.map((c) => c.g))}. Repeat not supported (not a payer denial).`,
        evidence: link('contradicting', ids),
        details: { prior_test_dates: dates },
      };
    if (vals.has(true) && explanationGroup)
      return { code: 'REPEAT-1', outcome: 'supported', explanation: `Stress echo performed ${dates}; clinician documents material symptom change after that test and explains the repeat request${pagesOf([explanationGroup])}.`, evidence: link('supporting', ids), details: {} };
    return {
      code: 'REPEAT-1',
      outcome: 'insufficient_conflicting',
      explanation: `Stress echo performed ${dates}; ${vals.has(true) ? 'material change documented but no explanation of the repeat request' : 'no signed statement about symptom change since that test'}.`,
      evidence: link('considered', ids),
      details: {},
    };
  }
  if (none.length)
    return {
      code: 'REPEAT-1',
      outcome: 'supported',
      explanation: `Signed, dated clinician prior-test history (${none.map((h) => `${h.v('history.date')}${pagesOf([h])}`).join('; ')}) states no stress echocardiogram was performed ${none[0].v('history.period_start')}..${none[0].v('history.period_end')}, covering the ${w.exerciseStart}..${w.asOf} lookback (decision D3).`,
      evidence: link('supporting', none.flatMap((h) => h.ids('history.performed_in_period', 'history.period_start', 'history.period_end', 'history.signed', 'history.date'))),
      details: {},
    };
  return {
    code: 'REPEAT-1',
    outcome: 'insufficient_conflicting',
    explanation: partialNone.length
      ? `Signed history${pagesOf(partialNone)} does not cover the full ${w.exerciseStart}..${w.asOf} lookback.`
      : `Missing prior-test history: no signed statement of whether a stress echocardiogram was performed ${w.exerciseStart}..${w.asOf}. Absence of a history entry is not evidence of no prior test.`,
    evidence: link('considered', partialNone.flatMap((h) => h.ids('history.performed_in_period'))),
    details: { missing: ['signed prior stress-echo history'] },
  };
}

// ---------------------------------------------------------------- HMO-1

export function evaluateHmo1(fs: FactSet, w: Windows, applies: boolean): RuleResult {
  if (!applies) return { code: 'HMO-1', outcome: 'not_applicable', explanation: 'HMO-1 applies only to Harborstone Health Commercial HMO.', evidence: [], details: {} };
  const tests = fs.kind('test').filter((t) => testType(t) === 'resting_ecg');
  const complete = tests.filter((t) => isInterpretedReport(t) && t.bool('test.measurements_present') === true);
  const inW = complete.filter((t) => inWindow(t.v('test.date'), w.restEcgStart, w.asOf));
  if (inW.length) {
    const t = inW[0];
    return {
      code: 'HMO-1',
      outcome: 'supported',
      explanation: `Complete clinician-interpreted resting ECG report dated ${t.v('test.date')}${pagesOf([t])} present (within ${w.restEcgStart}..${w.asOf}); required regardless of QUAL-2 branch.`,
      evidence: link('supporting', t.ids('test.type', 'test.date', 'test.interpretation', 'test.final', 'test.measurements_present')),
      details: {},
    };
  }
  const old = complete.filter((t) => !inW.includes(t));
  return {
    code: 'HMO-1',
    outcome: 'insufficient_conflicting',
    explanation: old.length
      ? `Attached resting ECG dated ${old[0].v('test.date')}${pagesOf(old)} is older than ${w.restEcgStart}; it does not satisfy this prerequisite.`
      : `No complete clinician-interpreted resting ECG report within ${w.restEcgStart}..${w.asOf}${tests.length ? `: ${tests.map((t) => `${t.str('test.report_availability')}${pagesOf([t])}`).join(', ')}` : ''}. Absent report is insufficient evidence (required regardless of QUAL-2 exercise ECG).`,
    evidence: link('considered', tests.flatMap((t) => t.ids('test.type', 'test.report_availability'))),
    details: { missing: ['complete resting ECG report within 90 days'] },
  };
}
