import { z } from 'zod';

/**
 * Zod mirror of data/patient_data_schema.json (source extraction schema v1.0.0).
 * Strict objects: an unrecognized field fails validation loudly rather than being
 * silently discarded (docs/10). Event arrays allow extra keys, as the JSON Schema does.
 */
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected ISO date YYYY-MM-DD').refine((s) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}, 'invalid calendar date');
const nDate = isoDate.nullable();
const nStr = z.string().nullable();
const nBool = z.boolean().nullable();
const nInt = z.number().int().nullable();
const pages = z.array(z.number().int().min(1));
const page = z.number().int().min(1);

const eventItem = z
  .object({ source_pages: pages, source_text: z.string(), event_date: nDate.optional() })
  .passthrough();

export const sourcePacketSchema = z
  .object({
    schema_version: z.literal('1.0.0'),
    dataset_record_key: z.string().regex(/^packet-\d{2,}$/),
    synthetic: z.literal(true),
    source_pdf: z.object({ filename: z.string(), page_count: z.number().int().min(1), sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
    referral: z
      .object({
        packet_id: nStr,
        received_date: nDate,
        received_time_local: nStr,
        transmission_sent_local: nStr,
        transmission_timezone_label: nStr,
        compilation_date: nDate,
        referring_organization: z.string(),
        receiving_organization: z.string(),
        source_pages: pages,
        subject: z.string(),
      })
      .strict(),
    identity_observations: z.array(
      z
        .object({
          identifier_type: z.enum(['patient_name', 'date_of_birth', 'packet_id', 'mrn', 'member_id', 'untyped_record_identifier', 'clinical_record_identifier']),
          value: z.string(),
          source_page: page,
          source_section: z.string(),
          source_label: z.string(),
        })
        .strict(),
    ),
    registration: z
      .object({
        source_page: page,
        patient_name: nStr,
        date_of_birth: nDate,
        mrn: nStr,
        packet_id: nStr,
        product: nStr,
        member_id: nStr,
        subscriber: nStr,
        coverage_order: nStr,
        coverage_verification_text: nStr,
        registration_status_text: nStr,
        location_preference: nStr,
        location_source_pages: pages,
        address: nStr,
        phone: nStr,
        preferred_language: nStr,
        referring_office_fax: nStr,
        source_assigned_team_text: nStr,
      })
      .strict(),
    insurance_cards: z.array(
      z.object({ source_page: page, patient_name: z.string(), date_of_birth: isoDate, product: z.string(), member_id: z.string(), group: nStr }).strict(),
    ),
    benefits_responses: z.array(
      z
        .object({
          source_page: page,
          response_date: nDate,
          member_id: z.string(),
          product: z.string(),
          query_service: z.string(),
          query_facility: z.string(),
          coverage_start: nDate,
          coverage_end: nDate,
          evaluation_date: nDate,
          payer_reported_coverage_status: nStr,
          status_text: z.string(),
          termination_date: nDate,
          authorization_decision_text: nStr,
        })
        .strict(),
    ),
    orders: z
      .array(
        z
          .object({
            local_order_key: z.string(),
            service_type: z.string(),
            service_name: z.string(),
            indication_text: nStr,
            requested_timing_text: nStr,
            signed: nBool,
            signed_date: nDate,
            signer: nStr,
            signature_text: nStr,
            referring_clinician_npi: nStr,
            referring_clinician_office: nStr,
            source_order_id: nStr,
            source_pages: pages,
            other_signature_events: z.array(
              z.object({ event_type: z.string(), date: isoDate, time_local: z.string(), source_page: page, source_text: z.string() }).strict(),
            ),
          })
          .strict(),
      )
      .min(1),
    clinical_assessments: z.array(
      z
        .object({
          assessment_date: nDate,
          document_type: z.string(),
          signed: nBool,
          signer: nStr,
          final: nBool,
          symptom: z.string(),
          trigger: z.string(),
          duration_text: nStr,
          course_text: z.string(),
          symptom_change_date: nDate,
          exertional_worsening_documented: nBool,
          rest_symptom_evidence: z.enum(['present', 'explicitly_absent', 'not_reported', 'not_documented', 'seated_post_meal']),
          new_rest_episode_documented: nBool,
          rest_episode_date: nDate,
          clinician_requested_review: nStr,
          clinician_concern_for_possible_coronary_ischemia: nBool,
          syncope_evidence: nStr,
          exertional_chest_discomfort: nBool,
          exertional_dyspnea: nBool,
          relieved_by_rest: nBool,
          material_change_since_prior_stress_echo: nBool,
          prior_stress_echo_comparison_date: nDate,
          supersedes_prior_requested_timing: nBool,
          prior_assessment_date: nDate,
          history_text: z.string(),
          assessment_text: nStr,
          source_pages: pages,
          symptom_type: z.string(),
          symptom_improves_with_rest: nBool,
          symptom_resolves_with_rest: nBool,
          symptom_stability_documented: z.string(),
          material_symptom_increase_documented: nBool,
          change_frequency_increased: nBool,
          lower_exertional_threshold_documented: nBool,
          unchanged_duration_weeks: nInt,
          symptom_duration_months: nInt,
          symptom_duration_weeks: nInt,
          worsening_duration_days: nInt,
          postprandial_seated_discomfort_documented: nBool,
          rest_symptom_evidence_text: nStr,
        })
        .strict(),
    ),
    diagnostic_tests: z.array(
      z
        .object({
          test_type: z.string(),
          study_date: nDate,
          ordered_date: nDate,
          report_availability: z.enum(['attached', 'explicitly_missing', 'reference_only', 'not_documented']),
          final_report: nBool,
          clinician_interpretation: nStr,
          reference_description: nStr,
          measurements_text: nStr,
          clinician_high_risk_finding: nBool,
          comparison_study_date: nDate,
          clinician_abnormal_or_nondiagnostic_finding: nBool,
          source_pages: pages,
          documented_finding_terms: z.array(z.string()),
          reference_finding_terms: z.array(z.string()),
          report_present_in_packet: z.boolean(),
          measurements_present_in_packet: z.boolean(),
          clinician_interpretation_present_in_packet: z.boolean(),
          ordered_documented: nBool,
          study_relationship: nStr,
        })
        .strict(),
    ),
    prior_test_history: z.array(
      z
        .object({
          test_type: z.string(),
          history_date: isoDate,
          signed: z.boolean(),
          signer: z.string(),
          period_start: nDate,
          period_end: nDate,
          test_performed_in_stated_period: nBool,
          prior_test_date: nDate,
          material_symptom_change_since_test: nBool,
          source_pages: pages,
          text: z.string(),
        })
        .strict(),
    ),
    clinical_context: z
      .object({
        history_text: z.string(),
        history_source_pages: pages,
        medications_text: z.string(),
        medications_source_pages: pages,
        vitals_text: z.string(),
        vitals_source_pages: pages,
        other_results: z.array(z.object({ source_pages: pages, text: z.string() }).strict()),
      })
      .strict(),
    documented_authorization_events: z.array(eventItem),
    documented_specialty_review_events: z.array(eventItem),
    documented_appointment_events: z.array(eventItem),
    source_transfer_log: z.array(z.object({ source_page: page, text: z.string() }).strict()),
    source_pages: z.array(z.object({ page_number: page, document_type: z.string(), raw_text: z.string() }).strict()),
    source_inventory: z
      .object({
        referral_transmission_present: z.boolean(),
        order_form_present: z.boolean(),
        registration_present: z.boolean(),
        clinical_note_present: z.boolean(),
        insurance_card_present: z.boolean(),
        dated_benefits_response_present: z.boolean(),
        signed_prior_test_history_present: z.boolean(),
        authorization_decision_present: z.boolean(),
        receiving_clinic_review_record_present: z.boolean(),
        appointment_record_present: z.boolean(),
      })
      .strict(),
  })
  .strict();

export type SourcePacket = z.infer<typeof sourcePacketSchema>;
