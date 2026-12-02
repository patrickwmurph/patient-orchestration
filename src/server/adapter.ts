/**
 * Deterministic adapter: source extraction JSON (schema 1.0.0, data/patient_data_schema.json)
 * -> canonical V3 manifest (docs/10). Permitted by docs/10 ("write a deterministic adapter").
 *
 * Principles (documented in docs/12-adapter-mapping.md):
 *  - Every source leaf field becomes exactly one observation, including null values
 *    (null = unavailable/undocumented, never false). Nothing is silently discarded.
 *  - Each observation's source_key is the JSON pointer into the original manifest, so
 *    provenance is exact and keys are stable across loads.
 *  - Each structured source record gets its own group_key; facts from different reports
 *    are never joined.
 *  - The adapter renames fields only. It does not infer signatures, dates, priorities,
 *    interpretations or rule outcomes. Derived inputs (e.g. "exercise ECG complete") are
 *    computed by the versioned rules engine, where they are explained per evaluation.
 *  - Records with no source page cannot be PDF evidence; they are listed in
 *    non_observation_fields and kept in the raw manifest.
 */
import type { SourcePacket } from './source-schema';

export const ADAPTER_VERSION = 'source-1.0.0->v3/1';

export type FieldType = 'string' | 'date' | 'boolean' | 'integer' | 'string[]' | 'integer[]';
export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

export interface CanonicalDocument { key: string; kind: string; page_start: number; page_end: number }
export interface CanonicalObservation {
  key: string; // JSON pointer into source manifest; stable source_key
  document_key: string;
  group_key: string;
  field_key: string;
  raw: string | null;
  value: Json;
  page: number;
  issuer_scope: string | null;
}
export interface CanonicalManifest {
  schema_version: '3.0';
  adapter_version: string;
  fixture_key: string;
  pdf_file: string;
  pdf_sha256: string;
  page_count: number;
  received_at: string | null;
  documents: CanonicalDocument[];
  observations: CanonicalObservation[];
  extraction_corrections: never[];
  non_observation_fields: { path: string; reason: string }[];
}

/** source field -> [canonical field key, type]. Order of keys = display order. */
type Mapping = Record<string, [string, FieldType]>;

export const REFERRAL_MAP: Mapping = {
  packet_id: ['referral.packet_id', 'string'],
  received_date: ['referral.received_date', 'date'],
  received_time_local: ['referral.received_time_local', 'string'],
  transmission_sent_local: ['referral.transmission_sent_local', 'string'],
  transmission_timezone_label: ['referral.transmission_timezone_label', 'string'],
  compilation_date: ['referral.compilation_date', 'date'],
  referring_organization: ['referral.referring_organization', 'string'],
  receiving_organization: ['referral.receiving_organization', 'string'],
  source_pages: ['referral.source_pages', 'integer[]'],
  subject: ['referral.subject', 'string'],
};

export const IDENTITY_TYPE_MAP: Record<string, string> = {
  patient_name: 'patient.name',
  date_of_birth: 'patient.dob',
  packet_id: 'id.packet',
  mrn: 'id.mrn',
  member_id: 'id.member',
  untyped_record_identifier: 'id.untyped_record',
  clinical_record_identifier: 'id.clinical_record',
};

export const REGISTRATION_MAP: Mapping = {
  patient_name: ['registration.patient_name', 'string'],
  date_of_birth: ['registration.date_of_birth', 'date'],
  mrn: ['registration.mrn', 'string'],
  packet_id: ['registration.packet_id', 'string'],
  product: ['insurance.product', 'string'],
  member_id: ['insurance.member_id', 'string'],
  subscriber: ['registration.subscriber', 'string'],
  coverage_order: ['registration.coverage_order', 'string'],
  coverage_verification_text: ['registration.coverage_verification_text', 'string'],
  registration_status_text: ['registration.registration_status_text', 'string'],
  location_preference: ['registration.location_preference', 'string'],
  location_source_pages: ['registration.location_source_pages', 'integer[]'],
  address: ['registration.address', 'string'],
  phone: ['registration.phone', 'string'],
  preferred_language: ['registration.preferred_language', 'string'],
  referring_office_fax: ['registration.referring_office_fax', 'string'],
  source_assigned_team_text: ['registration.source_assigned_team_text', 'string'],
};

export const CARD_MAP: Mapping = {
  patient_name: ['card.patient_name', 'string'],
  date_of_birth: ['card.date_of_birth', 'date'],
  product: ['insurance.product', 'string'],
  member_id: ['insurance.member_id', 'string'],
  group: ['card.group', 'string'],
};

export const BENEFITS_MAP: Mapping = {
  response_date: ['benefits.response_date', 'date'],
  member_id: ['benefits.member_id', 'string'],
  product: ['benefits.product', 'string'],
  query_service: ['benefits.query_service', 'string'],
  query_facility: ['benefits.query_facility', 'string'],
  coverage_start: ['benefits.start_date', 'date'],
  coverage_end: ['benefits.end_date', 'date'],
  evaluation_date: ['benefits.evaluation_date', 'date'],
  payer_reported_coverage_status: ['benefits.status', 'string'],
  status_text: ['benefits.status_text', 'string'],
  termination_date: ['benefits.termination_date', 'date'],
  authorization_decision_text: ['benefits.authorization_decision_text', 'string'],
};

export const ORDER_MAP: Mapping = {
  local_order_key: ['order.local_order_key', 'string'],
  service_type: ['order.service_type', 'string'],
  service_name: ['order.procedure', 'string'],
  indication_text: ['order.indication', 'string'],
  requested_timing_text: ['order.requested_timing', 'string'],
  signed: ['order.signed', 'boolean'],
  signed_date: ['order.date', 'date'],
  signer: ['order.provider', 'string'],
  signature_text: ['order.signature_text', 'string'],
  referring_clinician_npi: ['order.provider_npi', 'string'],
  referring_clinician_office: ['order.provider_office', 'string'],
  source_order_id: ['order.source_order_id', 'string'],
  source_pages: ['order.source_pages', 'integer[]'],
};

export const ORDER_SIGNATURE_MAP: Mapping = {
  event_type: ['order_signature.event_type', 'string'],
  date: ['order_signature.date', 'date'],
  time_local: ['order_signature.time_local', 'string'],
  source_text: ['order_signature.source_text', 'string'],
};

export const ASSESSMENT_MAP: Mapping = {
  assessment_date: ['assessment.date', 'date'],
  document_type: ['assessment.document_type', 'string'],
  signed: ['assessment.signed', 'boolean'],
  signer: ['assessment.signer', 'string'],
  final: ['assessment.final', 'boolean'],
  symptom: ['assessment.symptom', 'string'],
  symptom_type: ['assessment.symptom_type', 'string'],
  trigger: ['assessment.trigger', 'string'],
  duration_text: ['assessment.duration_text', 'string'],
  course_text: ['assessment.symptom_course', 'string'],
  symptom_change_date: ['assessment.symptom_change_date', 'date'],
  material_symptom_increase_documented: ['assessment.material_symptom_increase_documented', 'boolean'],
  exertional_worsening_documented: ['assessment.exertional_worsening_documented', 'boolean'],
  rest_symptom_evidence: ['assessment.rest_symptom_evidence', 'string'],
  rest_symptom_evidence_text: ['assessment.rest_symptom_evidence_text', 'string'],
  new_rest_episode_documented: ['assessment.new_rest_episode_documented', 'boolean'],
  rest_episode_date: ['assessment.rest_episode_date', 'date'],
  clinician_requested_review: ['assessment.requested_review', 'string'],
  clinician_concern_for_possible_coronary_ischemia: ['assessment.ischemia_concern', 'boolean'],
  syncope_evidence: ['assessment.syncope_evidence', 'string'],
  exertional_chest_discomfort: ['assessment.exertional_chest_discomfort', 'boolean'],
  exertional_dyspnea: ['assessment.exertional_dyspnea', 'boolean'],
  relieved_by_rest: ['assessment.relieved_by_rest', 'boolean'],
  postprandial_seated_discomfort_documented: ['assessment.postprandial_seated_discomfort_documented', 'boolean'],
  material_change_since_prior_stress_echo: ['assessment.material_change_since_prior_stress_echo', 'boolean'],
  prior_stress_echo_comparison_date: ['assessment.prior_stress_echo_comparison_date', 'date'],
  supersedes_prior_requested_timing: ['assessment.supersedes_prior_requested_timing', 'boolean'],
  prior_assessment_date: ['assessment.prior_assessment_date', 'date'],
  history_text: ['assessment.relevant_history', 'string'],
  assessment_text: ['assessment.assessment_text', 'string'],
  symptom_improves_with_rest: ['assessment.symptom_improves_with_rest', 'boolean'],
  symptom_resolves_with_rest: ['assessment.symptom_resolves_with_rest', 'boolean'],
  symptom_stability_documented: ['assessment.symptom_stability_documented', 'string'],
  change_frequency_increased: ['assessment.change_frequency_increased', 'boolean'],
  lower_exertional_threshold_documented: ['assessment.lower_exertional_threshold_documented', 'boolean'],
  unchanged_duration_weeks: ['assessment.unchanged_duration_weeks', 'integer'],
  symptom_duration_months: ['assessment.symptom_duration_months', 'integer'],
  symptom_duration_weeks: ['assessment.symptom_duration_weeks', 'integer'],
  worsening_duration_days: ['assessment.worsening_duration_days', 'integer'],
  source_pages: ['assessment.source_pages', 'integer[]'],
};

export const TEST_MAP: Mapping = {
  test_type: ['test.type', 'string'],
  study_date: ['test.date', 'date'],
  ordered_date: ['test.ordered_date', 'date'],
  ordered_documented: ['test.ordered_documented', 'boolean'],
  report_availability: ['test.report_availability', 'string'],
  report_present_in_packet: ['test.report_present', 'boolean'],
  final_report: ['test.final', 'boolean'],
  clinician_interpretation_present_in_packet: ['test.interpretation_present', 'boolean'],
  clinician_interpretation: ['test.interpretation', 'string'],
  measurements_present_in_packet: ['test.measurements_present', 'boolean'],
  measurements_text: ['test.measurements', 'string'],
  documented_finding_terms: ['test.finding_terms', 'string[]'],
  reference_finding_terms: ['test.reference_finding_terms', 'string[]'],
  reference_description: ['test.reference_description', 'string'],
  clinician_abnormal_or_nondiagnostic_finding: ['test.abnormal_or_nondiagnostic', 'boolean'],
  clinician_high_risk_finding: ['test.high_risk_finding', 'boolean'],
  comparison_study_date: ['test.comparison_study_date', 'date'],
  study_relationship: ['test.study_relationship', 'string'],
  source_pages: ['test.source_pages', 'integer[]'],
};

export const HISTORY_MAP: Mapping = {
  test_type: ['history.test_type', 'string'],
  history_date: ['history.date', 'date'],
  signed: ['history.signed', 'boolean'],
  signer: ['history.signer', 'string'],
  period_start: ['history.period_start', 'date'],
  period_end: ['history.period_end', 'date'],
  test_performed_in_stated_period: ['history.performed_in_period', 'boolean'],
  prior_test_date: ['history.stress_echo_date', 'date'],
  material_symptom_change_since_test: ['history.material_change_after_test', 'boolean'],
  text: ['history.text', 'string'],
  source_pages: ['history.source_pages', 'integer[]'],
};

/**
 * Field-type registry for every canonical key, used to validate corrections and
 * supplements. Supplement-only keys (no source field) are listed explicitly.
 */
export const FIELD_TYPES: Record<string, FieldType> = (() => {
  const t: Record<string, FieldType> = {};
  for (const m of [REFERRAL_MAP, REGISTRATION_MAP, CARD_MAP, BENEFITS_MAP, ORDER_MAP, ORDER_SIGNATURE_MAP, ASSESSMENT_MAP, TEST_MAP, HISTORY_MAP]) {
    for (const [key, type] of Object.values(m)) t[key] = type;
  }
  for (const k of Object.values(IDENTITY_TYPE_MAP)) t[k] = k === 'patient.dob' ? 'date' : 'string';
  Object.assign(t, {
    'identity.source_section': 'string',
    'identity.source_label': 'string',
    'order_signature.order_key': 'string',
    'context.text': 'string',
    'context.source_pages': 'integer[]',
    'transfer_log.text': 'string',
    'event.source_text': 'string',
    'event.event_date': 'date',
    'event.source_pages': 'integer[]',
    'event.extra': 'string',
    // Supplement-only (no source field exists; may be added as labeled mock evidence):
    'assessment.repeat_explanation': 'string',
    'history.repeat_explanation': 'string',
    'history.resting_ecg_branch_excluded': 'boolean',
    'history.exercise_ecg_branch_excluded': 'boolean',
  } satisfies Record<string, FieldType>);
  return t;
})();

/** Known fictional payers (sources/04 plan matrix); used only to namespace member IDs. */
export const KNOWN_PAYERS = ['Summit Crest', 'Harborstone Health', 'Lakeshore Community Health'];
export function payerNamespace(product: string | null | undefined): string | null {
  if (!product) return null;
  const p = product.trim().toLowerCase();
  const hit = KNOWN_PAYERS.find((x) => p.startsWith(x.toLowerCase()));
  return hit ?? product.trim();
}

const NORTHPOINT = 'Northpoint Regional Health';

export class AdapterError extends Error {}

export function adaptSourcePacket(src: SourcePacket): CanonicalManifest {
  const observations: CanonicalObservation[] = [];
  const nonObs: { path: string; reason: string }[] = [];
  const pageSet = new Set(src.source_pages.map((p) => p.page_number));

  const documents: CanonicalDocument[] = src.source_pages
    .slice()
    .sort((a, b) => a.page_number - b.page_number)
    .map((p) => ({ key: `page-${p.page_number}`, kind: p.document_type, page_start: p.page_number, page_end: p.page_number }));

  const checkPage = (page: number, path: string) => {
    if (page < 1 || page > src.source_pdf.page_count) throw new AdapterError(`${path}: page ${page} outside PDF bounds 1..${src.source_pdf.page_count}`);
    if (!pageSet.has(page)) throw new AdapterError(`${path}: page ${page} has no source_pages entry`);
  };

  const emit = (path: string, groupKey: string, fieldKey: string, value: unknown, page: number, issuer: string | null = null) => {
    checkPage(page, path);
    const v = (value === undefined ? null : value) as Json;
    observations.push({
      key: path,
      document_key: `page-${page}`,
      group_key: groupKey,
      field_key: fieldKey,
      raw: v === null ? null : typeof v === 'string' ? v : JSON.stringify(v),
      value: v,
      page,
      issuer_scope: issuer,
    });
  };

  const emitRecord = (base: string, groupKey: string, rec: Record<string, unknown>, map: Mapping, page: number | undefined, extraPages: string[] = [], issuerFor?: (field: string) => string | null) => {
    const handled = new Set<string>(['source_page', 'other_signature_events', ...extraPages]);
    if (page === undefined) {
      nonObs.push({ path: base, reason: 'record has no source page; retained in raw manifest only (absent evidence, not a negative)' });
      return;
    }
    for (const [srcField, [fieldKey]] of Object.entries(map)) {
      if (!(srcField in rec)) continue;
      handled.add(srcField);
      emit(`${base}/${srcField}`, groupKey, fieldKey, rec[srcField], page, issuerFor?.(srcField) ?? null);
    }
    for (const k of Object.keys(rec)) {
      if (!handled.has(k)) throw new AdapterError(`${base}/${k}: unmapped source field (refusing to discard silently)`);
    }
  };

  // Referral
  emitRecord('/referral', 'referral', src.referral, REFERRAL_MAP, src.referral.source_pages[0]);

  // Identity observations: one group per observation; IDs carry issuer namespace.
  const productOnPage = (page: number, section: string): string | null => {
    if (section === 'registration') return src.registration.product;
    if (section === 'benefits_response') return src.benefits_responses.find((b) => b.source_page === page)?.product ?? null;
    return src.insurance_cards.find((c) => c.source_page === page)?.product ?? src.benefits_responses.find((b) => b.source_page === page)?.product ?? null;
  };
  src.identity_observations.forEach((o, i) => {
    const base = `/identity_observations/${i}`;
    const g = `identity:${String(i).padStart(2, '0')}`;
    const fk = IDENTITY_TYPE_MAP[o.identifier_type];
    let issuer: string | null = null;
    if (o.identifier_type === 'mrn' || o.identifier_type === 'packet_id') issuer = NORTHPOINT;
    if (o.identifier_type === 'clinical_record_identifier') issuer = 'referring clinical record';
    if (o.identifier_type === 'member_id') issuer = payerNamespace(productOnPage(o.source_page, o.source_section));
    emit(`${base}/value`, g, fk, o.value, o.source_page, issuer);
    emit(`${base}/source_section`, g, 'identity.source_section', o.source_section, o.source_page);
    emit(`${base}/source_label`, g, 'identity.source_label', o.source_label, o.source_page);
  });

  // Registration face sheet
  emitRecord('/registration', 'registration', src.registration, REGISTRATION_MAP, src.registration.source_page, [], (f) =>
    f === 'member_id' ? payerNamespace(src.registration.product) : null,
  );

  src.insurance_cards.forEach((c, i) =>
    emitRecord(`/insurance_cards/${i}`, `card:${i}`, c, CARD_MAP, c.source_page, [], (f) => (f === 'member_id' ? payerNamespace(c.product) : null)),
  );
  src.benefits_responses.forEach((b, i) =>
    emitRecord(`/benefits_responses/${i}`, `benefits:${i}`, b, BENEFITS_MAP, b.source_page, [], (f) => (f === 'member_id' ? payerNamespace(b.product) : null)),
  );

  // Orders: stress-echo (diagnostic) orders and consults are separate groups (DOC-1).
  src.orders.forEach((o, i) => {
    const kind = o.service_type === 'consult' ? 'consult' : 'order';
    const g = `${kind}:${o.local_order_key}`;
    emitRecord(`/orders/${i}`, g, o, ORDER_MAP, o.source_pages[0]);
    o.other_signature_events.forEach((e, j) => {
      const sg = `order_signature:${o.local_order_key}:${j}`;
      emit(`/orders/${i}/other_signature_events/${j}/order_key`, sg, 'order_signature.order_key', o.local_order_key, e.source_page);
      emitRecord(`/orders/${i}/other_signature_events/${j}`, sg, e, ORDER_SIGNATURE_MAP, e.source_page);
    });
  });

  src.clinical_assessments.forEach((a, i) => emitRecord(`/clinical_assessments/${i}`, `assessment:${i}`, a, ASSESSMENT_MAP, a.source_pages[0]));
  src.diagnostic_tests.forEach((t, i) => emitRecord(`/diagnostic_tests/${i}`, `test:${i}`, t, TEST_MAP, t.source_pages[0]));
  src.prior_test_history.forEach((h, i) => emitRecord(`/prior_test_history/${i}`, `history:${i}`, h, HISTORY_MAP, h.source_pages[0]));

  // Clinical context: each text has its own pages, so each is its own group.
  const cc = src.clinical_context;
  for (const part of ['history', 'medications', 'vitals'] as const) {
    const pagesArr = cc[`${part}_source_pages`];
    const base = `/clinical_context/${part}_text`;
    if (!pagesArr.length) { nonObs.push({ path: base, reason: 'no source page' }); continue; }
    emit(base, `context:${part}`, 'context.text', cc[`${part}_text`], pagesArr[0]);
    emit(`/clinical_context/${part}_source_pages`, `context:${part}`, 'context.source_pages', pagesArr, pagesArr[0]);
  }
  cc.other_results.forEach((r, i) => {
    if (!r.source_pages.length) { nonObs.push({ path: `/clinical_context/other_results/${i}`, reason: 'no source page' }); return; }
    emit(`/clinical_context/other_results/${i}/text`, `context:other_${i}`, 'context.text', r.text, r.source_pages[0]);
    emit(`/clinical_context/other_results/${i}/source_pages`, `context:other_${i}`, 'context.source_pages', r.source_pages, r.source_pages[0]);
  });

  // Documented source events: display-only; the engine never treats them as approval/clearance.
  for (const [arr, kind] of [
    ['documented_authorization_events', 'auth_event'],
    ['documented_specialty_review_events', 'review_event'],
    ['documented_appointment_events', 'appointment_event'],
  ] as const) {
    src[arr].forEach((e, i) => {
      const base = `/${arr}/${i}`;
      if (!e.source_pages.length) { nonObs.push({ path: base, reason: 'no source page' }); return; }
      const p = e.source_pages[0];
      const g = `${kind}:${i}`;
      emit(`${base}/source_text`, g, 'event.source_text', e.source_text, p);
      emit(`${base}/event_date`, g, 'event.event_date', e.event_date ?? null, p);
      emit(`${base}/source_pages`, g, 'event.source_pages', e.source_pages, p);
      const extra = Object.fromEntries(Object.entries(e).filter(([k]) => !['source_text', 'event_date', 'source_pages'].includes(k)));
      if (Object.keys(extra).length) emit(`${base}/extra`, g, 'event.extra', JSON.stringify(extra), p);
    });
  }

  src.source_transfer_log.forEach((l, i) => emit(`/source_transfer_log/${i}/text`, `transfer_log:${i}`, 'transfer_log.text', l.text, l.source_page));

  nonObs.push({ path: '/source_inventory', reason: 'extractor document-presence summary without page references; displayed from raw manifest, not used as rule evidence' });
  nonObs.push({ path: '/source_pages', reason: 'page text; stored as documents (one per PDF page) and in raw manifest' });

  // Uniqueness of local keys
  const seen = new Set<string>();
  for (const o of observations) {
    if (seen.has(o.key)) throw new AdapterError(`duplicate observation key ${o.key}`);
    seen.add(o.key);
  }

  const r = src.referral;
  const receivedAt = r.received_date ? `${r.received_date}${r.received_time_local ? `T${r.received_time_local}` : ''}` : null;

  return {
    schema_version: '3.0',
    adapter_version: ADAPTER_VERSION,
    fixture_key: src.dataset_record_key,
    pdf_file: src.source_pdf.filename,
    pdf_sha256: src.source_pdf.sha256,
    page_count: src.source_pdf.page_count,
    received_at: receivedAt,
    documents,
    observations,
    extraction_corrections: [],
    non_observation_fields: nonObs,
  };
}

/** Validate a canonical value against the field type registry. Returns normalized value. */
export function validateFieldValue(fieldKey: string, value: unknown): Json {
  const type = FIELD_TYPES[fieldKey];
  if (!type) throw new AdapterError(`Unknown field key "${fieldKey}"`);
  if (value === null) return null;
  switch (type) {
    case 'string':
      if (typeof value !== 'string' || !value.trim()) throw new AdapterError(`${fieldKey} expects non-empty text`);
      return value.trim();
    case 'date': {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AdapterError(`${fieldKey} expects ISO date YYYY-MM-DD`);
      const d = new Date(`${value}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new AdapterError(`${fieldKey}: invalid calendar date`);
      return value;
    }
    case 'boolean':
      if (typeof value !== 'boolean') throw new AdapterError(`${fieldKey} expects true/false (or null for unknown)`);
      return value;
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) throw new AdapterError(`${fieldKey} expects an integer`);
      return value;
    case 'string[]':
      if (!Array.isArray(value) || value.some((x) => typeof x !== 'string')) throw new AdapterError(`${fieldKey} expects a list of text values`);
      return value as string[];
    case 'integer[]':
      if (!Array.isArray(value) || value.some((x) => !Number.isInteger(x) || x < 1)) throw new AdapterError(`${fieldKey} expects a list of page numbers`);
      return value as number[];
  }
}
