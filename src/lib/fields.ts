/** Human-readable labels, option lists and value formatting for evidence fields. Pure. */
import { human } from './labels';

export type Value = string | number | boolean | null | Value[] | { [k: string]: Value };
export interface Option { value: string; label: string }

/** Exact products from the supplied plan matrix (kept equal to the rules engine catalog by test). */
export const PLAN_PRODUCTS = ['Summit Crest Medicare Advantage', 'Harborstone Health Commercial PPO', 'Harborstone Health Commercial HMO', 'Lakeshore Community Health Managed Medicaid'];

const opts = (pairs: [string, string][]): Option[] => pairs.map(([value, label]) => ({ value, label }));
const PLAN_OPTIONS = PLAN_PRODUCTS.map((p) => ({ value: p, label: p }));
export const COVERAGE_STATUS = opts([['active', 'Active'], ['inactive', 'Inactive / terminated']]);
export const REVIEW_REQUEST = opts([['routine', 'Routine'], ['expedited', 'Expedited'], ['urgent', 'Urgent']]);
export const ORDER_TIMING = opts([['Next available after intake review.', 'Next available after intake review'], ['Expedited review requested.', 'Expedited review requested'], ['Urgent clinical review requested.', 'Urgent clinical review requested']]);
export const RESTING_CLASSIFICATION = opts([['nonspecific_st_t_changes', 'Nonspecific ST-T changes'], ['abnormal_ecg', 'Abnormal'], ['nondiagnostic_ecg', 'Nondiagnostic'], ['normal_ecg', 'Normal']]);
export const EXERCISE_CLASSIFICATION = opts([['equivocal_exercise_ecg', 'Equivocal'], ['normal_exercise_ecg', 'Normal'], ['negative_exercise_ecg', 'Negative'], ['positive_exercise_ecg', 'Positive']]);

export const FIELD_OPTIONS: Record<string, Option[]> = {
  'insurance.product': PLAN_OPTIONS,
  'benefits.product': PLAN_OPTIONS,
  'benefits.status': COVERAGE_STATUS,
  'assessment.requested_review': REVIEW_REQUEST,
  'order.requested_timing': ORDER_TIMING,
  'order.service_type': opts([['diagnostic', 'Diagnostic (imaging order)'], ['consult', 'Consult referral']]),
  'test.type': opts([['resting_ecg', 'Resting ECG'], ['exercise_ecg', 'Exercise ECG'], ['stress_echocardiogram', 'Stress echocardiogram']]),
  'test.report_availability': opts([['attached', 'Report attached'], ['reference_only', 'Referenced only'], ['explicitly_missing', 'Explicitly missing'], ['not_documented', 'Not documented']]),
  'history.test_type': opts([['stress_echocardiogram', 'Stress echocardiogram']]),
};

const LABELS: Record<string, string> = {
  'patient.name': 'Patient name', 'patient.dob': 'Date of birth', 'id.packet': 'Packet / referral ID', 'id.mrn': 'MRN', 'id.member': 'Insurer member ID',
  'id.untyped_record': 'Unlabeled header identifier', 'id.clinical_record': 'Clinical record identifier',
  'insurance.product': 'Exact plan product', 'insurance.member_id': 'Member ID',
  'benefits.response_date': 'Verification (response) date', 'benefits.product': 'Exact plan product', 'benefits.member_id': 'Member ID on response',
  'benefits.status': 'Coverage status', 'benefits.start_date': 'Coverage start date', 'benefits.end_date': 'Coverage end date', 'benefits.termination_date': 'Termination date', 'benefits.status_text': 'Payer status wording',
  'order.procedure': 'Ordered procedure', 'order.indication': 'Indication', 'order.requested_timing': 'Requested timing', 'order.signed': 'Order signed', 'order.date': 'Signature date', 'order.provider': 'Ordering clinician',
  'assessment.date': 'Assessment date', 'assessment.signed': 'Signed', 'assessment.signer': 'Signing clinician', 'assessment.final': 'Final', 'assessment.symptom_course': 'Symptom course', 'assessment.relevant_history': 'Relevant history',
  'assessment.requested_review': 'Clinician-requested review', 'assessment.ischemia_concern': 'Concern for possible coronary ischemia', 'assessment.exertional_chest_discomfort': 'Exertional chest discomfort',
  'assessment.exertional_dyspnea': 'Exertional dyspnea', 'assessment.new_rest_episode_documented': 'New symptoms at rest', 'assessment.symptom_change_date': 'Symptom change date',
  'assessment.material_symptom_increase_documented': 'Material symptom increase', 'assessment.postprandial_seated_discomfort_documented': 'Seated, after-meal discomfort',
  'assessment.rest_symptom_evidence': 'Rest symptom statement', 'assessment.material_change_since_prior_stress_echo': 'Material change since prior stress echo',
  'assessment.prior_stress_echo_comparison_date': 'Prior stress echo comparison date', 'assessment.repeat_explanation': 'Reason for repeat test',
  'test.type': 'Test type', 'test.date': 'Study date', 'test.report_availability': 'Report availability', 'test.report_present': 'Report received', 'test.final': 'Report is final',
  'test.interpretation_present': 'Clinician interpretation included', 'test.interpretation': 'Clinician interpretation (exact wording)', 'test.measurements_present': 'Measurements included',
  'test.finding_terms': 'Interpretation classification', 'test.abnormal_or_nondiagnostic': 'Described as abnormal or nondiagnostic', 'test.high_risk_finding': 'Clinician-flagged high-risk finding',
  'history.test_type': 'History of', 'history.date': 'History date', 'history.signed': 'Signed', 'history.signer': 'Signing clinician', 'history.period_start': 'Period covered from', 'history.period_end': 'Period covered to',
  'history.performed_in_period': 'Stress echo performed in that period', 'history.stress_echo_date': 'Prior stress echo date', 'history.material_change_after_test': 'Material symptom change after that test',
  'history.repeat_explanation': 'Reason for repeat test', 'history.resting_ecg_branch_excluded': 'History excludes a qualifying resting ECG', 'history.exercise_ecg_branch_excluded': 'History excludes a qualifying exercise ECG', 'history.text': 'History wording',
};

export function fieldLabel(key: string): string {
  if (LABELS[key]) return LABELS[key];
  const s = human(key.slice(key.indexOf('.') + 1));
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const KIND_LABEL: Record<string, string> = {
  referral: 'Referral transmission', order: 'Stress-echo order', consult: 'Consult referral (separate service)', order_signature: 'Order signature events', assessment: 'Clinical assessment', test: 'Diagnostic test / report',
  history: 'Signed prior-test history', context: 'Clinical context', registration: 'Registration face sheet', card: 'Insurance card', benefits: 'Benefits (E&B) response', identity: 'Identity record', transfer_log: 'Source transfer log',
  auth_event: 'Documented authorization event', review_event: 'Documented specialty review event', appointment_event: 'Documented appointment event',
};

export function formatValue(v: Value, key?: string): string {
  if (v === null) return 'Not documented';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) {
    if (!v.length) return 'None';
    const options = key === 'test.finding_terms' ? [...RESTING_CLASSIFICATION, ...EXERCISE_CLASSIFICATION] : [];
    return v.map((x) => options.find((o) => o.value === x)?.label ?? (typeof x === 'string' ? human(x) : String(x))).join(', ');
  }
  if (typeof v === 'object') return JSON.stringify(v);
  return (key && FIELD_OPTIONS[key]?.find((o) => o.value === v)?.label) || String(v);
}
