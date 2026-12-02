/**
 * Supplemental MOCK evidence entry forms. Each maps friendly inputs onto existing evidence
 * fields; nothing is pre-affirmed (checkboxes start unchecked, selects start empty).
 */
import { COVERAGE_STATUS, EXERCISE_CLASSIFICATION, ORDER_TIMING, PLAN_PRODUCTS, RESTING_CLASSIFICATION, REVIEW_REQUEST, fieldLabel, type Option, type Value } from './fields';
import type { SupplementKind } from './permissions';

export interface FormField {
  key: string;
  label: string;
  input: 'date' | 'text' | 'textarea' | 'checkbox' | 'select' | 'yesno';
  options?: Option[];
  required?: boolean;
  hint?: string;
  /** The field is stored as a one-item list. */
  list?: boolean;
}
export type TemplateId = 'benefits' | 'resting_ecg' | 'exercise_ecg' | 'history' | 'order' | 'assessment';
export interface Template {
  id: TemplateId;
  kind: SupplementKind;
  title: string;
  warning?: string;
  /** Values implied by choosing this form. */
  fixed: Record<string, Value>;
  fields: FormField[];
}

const f = (key: string, input: FormField['input'], extra: Partial<FormField> = {}): FormField => ({ key, label: fieldLabel(key), input, ...extra });
const yesno = (key: string, extra: Partial<FormField> = {}) => f(key, 'yesno', extra);

const ecgFields = (classification: Option[], dateHint: string): FormField[] => [
  f('test.date', 'date', { required: true, hint: dateHint }),
  f('test.report_present', 'checkbox'),
  f('test.final', 'checkbox'),
  f('test.interpretation_present', 'checkbox'),
  f('test.measurements_present', 'checkbox'),
  f('test.interpretation', 'textarea', { required: true }),
  f('test.finding_terms', 'select', { options: classification, list: true, hint: 'Only as stated by the interpreting clinician' }),
];

export const TEMPLATES: Record<TemplateId, Template> = {
  benefits: {
    id: 'benefits', kind: 'benefits', title: 'Benefits verification (E&B) response',
    fixed: {},
    fields: [
      f('benefits.response_date', 'date', { required: true, hint: 'Must be 2026-09-01 to 2026-10-01 to count' }),
      f('benefits.product', 'select', { required: true, options: PLAN_PRODUCTS.map((p) => ({ value: p, label: p })) }),
      f('benefits.member_id', 'text', { required: true, hint: 'Exactly as shown on the response' }),
      f('benefits.status', 'select', { required: true, options: COVERAGE_STATUS }),
      f('benefits.start_date', 'date'),
      f('benefits.end_date', 'date'),
      f('benefits.termination_date', 'date'),
      f('benefits.status_text', 'text'),
    ],
  },
  resting_ecg: {
    id: 'resting_ecg', kind: 'test', title: 'Resting ECG report',
    fixed: { 'test.type': 'resting_ecg', 'test.report_availability': 'attached' },
    fields: ecgFields(RESTING_CLASSIFICATION, 'Must be 2026-07-03 to 2026-10-01 to count'),
  },
  exercise_ecg: {
    id: 'exercise_ecg', kind: 'test', title: 'Exercise ECG report',
    fixed: { 'test.type': 'exercise_ecg', 'test.report_availability': 'attached' },
    fields: ecgFields(EXERCISE_CLASSIFICATION, 'Must be 2026-04-04 to 2026-10-01 to count'),
  },
  history: {
    id: 'history', kind: 'history', title: 'Signed prior stress-echo history',
    fixed: { 'history.test_type': 'stress_echocardiogram' },
    fields: [
      f('history.date', 'date', { required: true }),
      f('history.signed', 'checkbox'),
      f('history.signer', 'text', { required: true }),
      f('history.period_start', 'date', { hint: 'Lookback starts 2026-04-04' }),
      f('history.period_end', 'date', { hint: 'Evaluation date 2026-10-01' }),
      yesno('history.performed_in_period'),
      f('history.stress_echo_date', 'date'),
      yesno('history.material_change_after_test'),
      f('history.repeat_explanation', 'textarea'),
      f('history.resting_ecg_branch_excluded', 'checkbox'),
      f('history.exercise_ecg_branch_excluded', 'checkbox'),
      f('history.text', 'textarea'),
    ],
  },
  order: {
    id: 'order', kind: 'order', title: 'Stress-echo order',
    warning: 'An order that disagrees with an existing order on signature status is treated as conflicting.',
    fixed: { 'order.procedure': 'Outpatient stress echocardiogram', 'order.service_type': 'diagnostic' },
    fields: [
      f('order.indication', 'textarea', { required: true }),
      f('order.requested_timing', 'select', { required: true, options: ORDER_TIMING }),
      f('order.signed', 'checkbox'),
      f('order.date', 'date', { required: true }),
      f('order.provider', 'text', { required: true }),
    ],
  },
  assessment: {
    id: 'assessment', kind: 'assessment', title: 'Clinical assessment note',
    warning: 'A newer signed note replaces earlier notes for priority and the indication criterion. Record everything the note states.',
    fixed: {},
    fields: [
      f('assessment.date', 'date', { required: true }),
      f('assessment.signed', 'checkbox'),
      f('assessment.signer', 'text', { required: true }),
      f('assessment.final', 'checkbox'),
      f('assessment.symptom_course', 'textarea', { required: true }),
      f('assessment.relevant_history', 'textarea'),
      yesno('assessment.exertional_chest_discomfort'),
      yesno('assessment.exertional_dyspnea'),
      yesno('assessment.ischemia_concern'),
      f('assessment.requested_review', 'select', { options: REVIEW_REQUEST }),
      yesno('assessment.new_rest_episode_documented'),
      yesno('assessment.material_symptom_increase_documented'),
      f('assessment.symptom_change_date', 'date'),
    ],
  },
};

/**
 * Convert form state to the fields submitted to the supplement service. Blank = not documented
 * (omitted). Report checkboxes record an explicit No when unchecked; history exclusions are only
 * recorded when affirmed.
 */
export function toSupplementFields(t: Template, state: Record<string, string | boolean>): Record<string, Value> {
  const out: Record<string, Value> = { ...t.fixed };
  for (const field of t.fields) {
    const v = state[field.key];
    if (field.input === 'checkbox') {
      if (v === true) out[field.key] = true;
      else if (!field.key.endsWith('_excluded')) out[field.key] = false;
      continue;
    }
    if (typeof v !== 'string' || !v.trim()) continue;
    out[field.key] = field.input === 'yesno' ? v === 'true' : field.list ? [v] : v.trim();
  }
  return out;
}

export const missingRequired = (t: Template, state: Record<string, string | boolean>): string[] =>
  t.fields.filter((x) => x.required && !String(state[x.key] ?? '').trim()).map((x) => x.label);
