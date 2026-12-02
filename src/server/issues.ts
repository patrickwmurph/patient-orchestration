/**
 * Task-driven issue explanations: what is wrong, why, what is documented, what is needed, and
 * which resolution workflows apply for the viewing role. Read-only; resolution always goes
 * through the domain services and the rules engine.
 */
import { fieldLabel, formatValue, KIND_LABEL, type Value } from '../lib/fields';
import { CRITERION_LABEL, PRIORITY_LABEL, PRIORITY_RULE, ROLE_OWNER, holdLabel, plainText, shortAction, taskInfo, taskTitle } from '../lib/labels';
import { can, canCorrect, canSupplement, type Role } from '../lib/permissions';
import { TEMPLATES, type TemplateId } from '../lib/supplements';
import type { GroupView, IssueAction, IssueFact, IssueView } from '../lib/view-types';

export interface IssueInput {
  role: Role;
  asOf: { asOf: string; coverageFrom: string; restingFrom: string; exerciseFrom: string };
  tasks: { id: string; task_key: string; queue: string; owner_role: string; assigned_to: string | null; action: string; priority: string; status: string }[];
  results: Record<string, { explanation: string; details: Record<string, Value>; pages: number[] }>;
  groups: GroupView[];
  assessment: Record<string, string | number | null>;
  holds: { code: string; blocks_pa: number }[];
}

const COVERAGE_FIELDS = ['insurance.product', 'insurance.member_id', 'benefits.response_date', 'benefits.product', 'benefits.member_id', 'benefits.status', 'benefits.start_date', 'benefits.end_date', 'benefits.termination_date'];
const ASSESSMENT_FIELDS = ['assessment.date', 'assessment.signed', 'assessment.symptom_course', 'assessment.relevant_history', 'assessment.exertional_chest_discomfort', 'assessment.exertional_dyspnea', 'assessment.ischemia_concern', 'assessment.postprandial_seated_discomfort_documented'];
const ORDER_FIELDS = ['order.procedure', 'order.indication', 'order.signed', 'order.date', 'order.requested_timing'];
const TEST_FIELDS = ['test.type', 'test.date', 'test.report_availability', 'test.report_present', 'test.final', 'test.interpretation', 'test.finding_terms', 'test.measurements_present', 'test.abnormal_or_nondiagnostic'];
const HISTORY_FIELDS = ['history.date', 'history.signed', 'history.period_start', 'history.period_end', 'history.performed_in_period', 'history.stress_echo_date', 'history.material_change_after_test', 'history.repeat_explanation', 'history.resting_ecg_branch_excluded', 'history.exercise_ecg_branch_excluded'];
const PRIORITY_FIELDS = ['assessment.date', 'assessment.signed', 'assessment.requested_review', 'assessment.new_rest_episode_documented', 'assessment.symptom_change_date', 'assessment.material_symptom_increase_documented', 'assessment.symptom_course', 'order.requested_timing'];

const head = (g: GroupView, key: string) => g.fields.find((f) => f.fieldKey === key)?.chain.at(-1);

/** Current effective values for the listed fields, one line per record and field. */
function documented(groups: GroupView[], kinds: string[], fields: string[], only?: (g: GroupView) => boolean): IssueFact[] {
  const out: IssueFact[] = [];
  for (const kind of kinds) {
    for (const g of groups.filter((x) => x.kind === kind && (!only || only(x)))) {
      const dateKey = `${kind}.${kind === 'benefits' ? 'response_date' : 'date'}`;
      const type = head(g, 'test.type')?.value;
      const date = head(g, dateKey)?.value;
      const record = `${type ? formatValue(type, 'test.type') : (KIND_LABEL[kind] ?? kind)}${date ? ` ${date}` : ''}`;
      for (const key of fields) {
        const item = head(g, key);
        // Absent values are only informative for a few decisive fields; skip the rest.
        if (!item || (item.value === null && !/signed|product|status|response_date|interpretation$/.test(key))) continue;
        const original = g.fields.find((f) => f.fieldKey === key)!.chain[0];
        out.push({ label: `${record} — ${fieldLabel(key)}`, value: formatValue(item.value, key), page: item.origin === 'pdf' ? (original.page ?? g.pages[0] ?? null) : null, origin: item.origin });
      }
    }
  }
  return out;
}

/** Distinct values per identifier type across identity records, with source counts. */
function identityFacts(groups: GroupView[]): IssueFact[] {
  const seen = new Map<string, { key: string; value: string; count: number; page: number | null }>();
  for (const g of groups.filter((x) => x.kind === 'identity')) {
    for (const f of g.fields) {
      const v = f.chain.at(-1)!.value;
      if (f.fieldKey.startsWith('identity.') || typeof v !== 'string') continue;
      const k = `${f.fieldKey}|${f.issuerScope ?? ''}|${v}`;
      const hit = seen.get(k) ?? { key: f.fieldKey, value: v, count: 0, page: f.chain[0].page };
      hit.count++;
      seen.set(k, hit);
    }
  }
  return [...seen.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((x) => ({ label: `${fieldLabel(x.key)} (${x.count} source${x.count === 1 ? '' : 's'})`, value: x.value, page: x.page, origin: 'pdf' }));
}

const testOfType = (type: string) => (g: GroupView) => head(g, 'test.type')?.value === type;

export function buildIssues(input: IssueInput): IssueView[] {
  const { role, groups, asOf } = input;
  const a = input.assessment;

  const blockedOrder = (t: IssueInput['tasks'][number]) => (t.status === 'blocked' ? 1 : 0);
  return [...input.tasks]
    .sort((x, y) => blockedOrder(x) - blockedOrder(y))
    .map((t) => {
      const info = taskInfo(t.task_key);
      const result = info.rule ? input.results[info.rule] : undefined;
      const actions: IssueAction[] = [];
      const notes: string[] = [];
      let what = shortAction(t.task_key, t.action);
      let why = result ? plainText(result.explanation) : '';
      let facts: IssueFact[] = [];
      let needed: string[] = [];
      let pages = result?.pages ?? [];

      const supplement = (template: TemplateId) => {
        if (canSupplement(role, TEMPLATES[template].kind)) actions.push({ type: 'supplement', template });
        else notes.push(`Recording a ${TEMPLATES[template].title.toLowerCase()} requires a Clinical user.`);
      };
      const correct = (kinds: string[], fields: string[]) => {
        const allowed = kinds.filter((k) => canCorrect(role, k));
        if (allowed.length) actions.push({ type: 'correct', kinds: allowed, fields });
        if (allowed.length < kinds.length) notes.push('Correcting extracted clinical values requires a Clinical user. Record any document received from the clinician instead.');
      };

      const key = t.task_key.split(':')[1];
      if (key === 'identity-verification') {
        what = 'The patient identity must be explicitly verified.';
        facts = identityFacts(groups);
        needed = ['An accepted value for each conflicting identifier, taken from the sources', 'Confirmation that all conflicting sources were reviewed', 'How you verified it'];
        actions.push({ type: 'identity' });
        correct(['identity'], ['patient.name', 'patient.dob', 'id.mrn', 'id.member', 'id.packet']);
      } else if (key === 'coverage-verification' || key === 'plan-verification') {
        const cov = input.results['COV-1'];
        why = key === 'plan-verification' ? 'Insurance sources do not agree on one exact product, so the prior-authorization requirement is unknown.' : plainText(cov?.explanation ?? '');
        pages = cov?.pages ?? [];
        facts = documented(groups, ['registration', 'card', 'benefits'], COVERAGE_FIELDS);
        needed = [
          `A benefits response dated ${asOf.coverageFrom} to ${asOf.asOf}`,
          `Matching the member ID and the exact product${a.exact_plan ? ` (${a.exact_plan})` : ''} on the registration and card`,
          `Stating coverage is active on ${asOf.asOf}`,
        ];
        if (!groups.some((g) => g.kind === 'benefits')) needed.unshift('No benefits response is on file');
        supplement('benefits');
        correct(['benefits', 'card', 'registration'], COVERAGE_FIELDS);
      } else if (info.rule && CRITERION_LABEL[info.rule]) {
        const missing = (result?.details.missing as string[] | undefined) ?? [];
        what = key === 'criteria-exception'
          ? `${CRITERION_LABEL[info.rule]} is documented as not met. Contact the referring clinician. Only corrected or newly received evidence changes this result.`
          : `${CRITERION_LABEL[info.rule]} documentation is missing or conflicting.`;
        if (info.rule === 'DOC-1') {
          facts = documented(groups, ['order', 'assessment'], [...ORDER_FIELDS, 'assessment.date', 'assessment.signed', 'assessment.symptom_course', 'assessment.relevant_history']);
          needed = missing.length ? missing.map((m) => `Missing: ${m}`) : ['A signed stress-echo order and a dated, signed assessment'];
          supplement('order'); supplement('assessment');
          correct(['order', 'assessment'], [...ORDER_FIELDS, 'assessment.date', 'assessment.signed', 'assessment.symptom_course', 'assessment.relevant_history']);
        } else if (info.rule === 'QUAL-1') {
          facts = [...documented(groups, ['assessment'], ASSESSMENT_FIELDS), ...documented(groups, ['order'], ['order.indication', 'order.signed'])];
          needed = ['A signed assessment documenting exertional chest discomfort or exertional dyspnea, with a signed order for that indication', 'Or the treating clinician\'s explicit concern for possible coronary ischemia'];
          supplement('assessment');
          correct(['assessment', 'order'], [...ASSESSMENT_FIELDS, 'order.indication']);
        } else if (info.rule === 'QUAL-2') {
          facts = [...documented(groups, ['test'], TEST_FIELDS, (g) => head(g, 'test.type')?.value !== 'stress_echocardiogram'), ...documented(groups, ['history'], ['history.resting_ecg_branch_excluded', 'history.exercise_ecg_branch_excluded'])];
          needed = [`A resting ECG report dated on/after ${asOf.restingFrom}, interpreted as abnormal, nondiagnostic or nonspecific ST-T changes`, `Or a complete exercise ECG report dated on/after ${asOf.exerciseFrom}, interpreted as equivocal`];
          supplement('resting_ecg'); supplement('exercise_ecg'); supplement('history');
          correct(['test'], TEST_FIELDS);
        } else if (info.rule === 'REPEAT-1') {
          facts = [...documented(groups, ['history'], HISTORY_FIELDS), ...documented(groups, ['test'], ['test.type', 'test.date'], testOfType('stress_echocardiogram')), ...documented(groups, ['assessment'], ['assessment.prior_stress_echo_comparison_date', 'assessment.material_change_since_prior_stress_echo'])];
          needed = [`A signed statement of whether a stress echo was performed ${asOf.exerciseFrom} to ${asOf.asOf}`, 'If one was: a documented material symptom change after it and the reason for repeating'];
          if (key === 'criteria-exception') notes.push('Newly added history that disagrees with the signed record is treated as conflicting, not as met. If the record was extracted wrongly, correct it.');
          supplement('history');
          correct(['history', 'assessment'], [...HISTORY_FIELDS, 'assessment.prior_stress_echo_comparison_date', 'assessment.material_change_since_prior_stress_echo']);
        } else {
          facts = documented(groups, ['test'], TEST_FIELDS, testOfType('resting_ecg'));
          needed = [`A complete clinician-interpreted resting ECG report dated ${asOf.restingFrom} to ${asOf.asOf} (required even if an exercise ECG supports another criterion)`];
          supplement('resting_ecg');
          correct(['test'], TEST_FIELDS);
        }
        if (!facts.length) facts = [{ label: 'Relevant records', value: 'None on file', page: null, origin: 'pdf' }];
      } else if (key === 'clinical-review') {
        const rule = PRIORITY_RULE[String(a.priority)];
        const pri = input.results[rule];
        what = `${PRIORITY_LABEL[String(a.priority)]} (${rule}): ${plainText(t.action)}`;
        why = plainText(pri?.explanation ?? '');
        pages = pri?.pages ?? [];
        facts = [...documented(groups, ['assessment'], PRIORITY_FIELDS), ...documented(groups, ['order'], ['order.requested_timing'])];
        needed = [a.clinical_clearance === 'held' ? 'A new clinical review of the hold' : 'A clinical clearance or hold decision', ...(rule === 'PRI-4' ? ['Priority clarification from a signed, dated note'] : [])];
        if (can(role, 'decision.clinical')) {
          actions.push({ type: 'decision', kind: 'clinical', disabledReason: null });
          supplement('assessment');
          correct(['assessment', 'order'], PRIORITY_FIELDS);
        } else notes.push('Clinical review is completed by a Clinical user. Clearance never overrides unmet criteria.');
      } else {
        const blockers = input.holds.filter((h) => h.blocks_pa).map((h) => holdLabel(h.code));
        const blocked = t.status === 'blocked';
        what = key === 'pa-denied-review' ? 'A simulated payer denial needs manual review.' : blocked ? 'Prior authorization cannot be prepared yet.' : 'Prior authorization is ready to prepare; record the payer decision when received.';
        why = `Prior authorization is required for ${a.exact_plan}. No payer approval is on record unless shown in decision history.`;
        pages = input.results['COV-1']?.pages ?? [];
        facts = [{ label: 'PA status', value: String(a.pa_state), page: null, origin: 'system' }, { label: 'Criteria evidence', value: String(a.evidence_state).replace(/_/g, ' '), page: null, origin: 'system' }];
        needed = blocked ? blockers.map((b) => `Resolve first: ${b}`) : ['A payer decision (simulated)'];
        const reason = !can(role, 'decision.payer')
          ? `Payer decisions are recorded by an ${ROLE_OWNER.auth.toLowerCase()} or IT user.`
          : blocked ? `Blocked until: ${blockers.join('; ')}.` : null;
        actions.push({ type: 'decision', kind: 'payer', disabledReason: reason });
      }

      return {
        taskId: t.id,
        taskKey: t.task_key,
        title: key === 'clinical-review' ? `Clinical review (${PRIORITY_RULE[String(a.priority)]})` : taskTitle(t.task_key),
        queue: t.queue,
        ownerRole: t.owner_role,
        assignedTo: t.assigned_to,
        status: t.status,
        priority: t.priority,
        what,
        why,
        documented: facts,
        needed,
        pages,
        actions,
        notes: [...new Set(notes)],
      };
    });
}
