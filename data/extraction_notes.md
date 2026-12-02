# Tennr referral source-data handoff

**Version:** 1.0.0 | **Scope:** ten synthetic referral packets, 73 PDF pages, 20 distinct service requests. **Purpose:** JSON input to the application, not a clinical or authorization determination.

## Import contract

- Import `patient_01.json` through `patient_10.json` individually. Validate each against `patient_data_schema.json` (JSON Schema Draft 2020-12). `dataset_record_key` and `local_order_key` are generated stable ingestion keys, not real patient or order identifiers. Use them for idempotent import, not identity matching.
- The original PDFs are the source of truth. The `source_pdf` filename and SHA-256 identify the exact supplied document. `source_pages` at the root contains the original extracted page text and a 1-based PDF page number; nested `source_page` and `source_pages` fields point to those PDF pages, not printed section page numbers. Page text is extracted from the PDF text layer, not OCR or a clinical interpretation of drawings. The schematic ECG in patient 01 is not interpreted.
- Preserve every `identity_observations` entry independently, including repeated header and body observations. Patient 01 has conflicting DOB values and no explicit packet ID. Unlabeled headers and `Patient / record` are stored as `untyped_record_identifier` and `clinical_record_identifier` respectively rather than silently equating them to MRN or packet ID. Explicitly typed fields are also present. The rules engine should compare like types; it must not require a packet ID on a card or elect a winning DOB. Registration data is source-specific, not verified canonical identity.
- Dates are ISO 8601 calendar dates. Original received date, order signature, clinical assessment, symptom change/rest event, test date, response date and supplemental history date are distinct. Tessa's original fax transmission timestamp is not a receipt timestamp. Her order form and source transfer log signature dates are both retained. The other packets identify 2026-10-01 as the compilation/benefits evaluation date; a demo evaluation clock should be configurable and follow the governing instructions. Do not use today's calendar date implicitly for historical rules.
- `null` means unavailable/undocumented/not applicable in context, never a default negative. `false` in clinical facts means a documented negative/unchanged assertion (e.g. Cora's explicitly denied exertional symptoms), not an inference from silence. For document presence flags, false means the evidence is not present in this packet. Empty source event arrays mean no such event documented, not a denial, approval, waiver or completed workflow step.
- `report_availability`: `attached` = written report present; `reference_only` = mentioned without report; `explicitly_missing` = source states report is absent; `not_documented` = no report or explicit absence statement in packet. A reference-only report does not get a final clinician interpretation. `documented_finding_terms` are lexical tags for the clinician's words, not diagnoses or rule outcomes; `reference_finding_terms` are kept separate. Do not treat an exercise ECG as a resting ECG or a stress echocardiogram. A report's recency, completeness for policy and relationship to symptom change are engine evaluations.
- `rest_symptom_evidence`: `present`, `explicitly_absent`, `not_reported`, `not_documented`, `seated_post_meal` (Cora's unchanged nonexertional complaint, not a documented new rest episode). `new_rest_episode_documented`, `rest_episode_date`, `symptom_change_date` and `worsening_duration_days` are separate. Do not turn not documented into denied. `clinician_requested_review` reflects the referring clinician's words, not calculated priority or completed specialty review.
- `prior_test_history` has exact stated lookback dates when supplied. Absence of a history entry (Tessa) is not evidence of no prior test. Hana has a dated prior equivalent study and a documented no-change comparison, not a fabricated interval. Later prior-test-history addenda do not refresh earlier symptom assessment dates.
- Benefits are separate from registration and insurance cards, including when they occupy the same PDF page. Use exact product and member ID, service/facility, coverage period and dated payer response. Coverage status is the payer-reported status at its own evaluation date; eligibility for the requested service under the exercise rules is determined by the engine. No PA decisions are supplied. A signed order or an active benefits response is not a PA approval.
- `source_inventory` contains document-presence observations only. `source_assigned_team_text`, `registration_status_text`, and `source_transfer_log` are original source wording, **not** application queue membership, simulated events or current workflow state. Do not map them directly to current queue assignment.

## Rule-input coverage map (not rule results)

| Input domain | JSON location | Intended use by application |
|---|---|---|
| ID-1 identity | `identity_observations`, `registration`, `insurance_cards`, `benefits_responses` | Compare like identifiers and retain source-specific disagreement or missing evidence |
| Referral/order | `referral`, `orders`, `source_inventory` | Order/service authentication, separate service paths, original receipt and routing context |
| Clinical documentation | `clinical_assessments`, `clinical_context`, `source_pages` | Dated clinician statements, symptom types, onset/change, activity, stability, rest evidence, history, findings and requested urgency |
| Clinical chronology | `clinical_assessments`, `prior_test_history`, `diagnostic_tests` | Select applicable dated assessment without refreshing symptom chronology from unrelated addenda |
| ECG evidence | `diagnostic_tests` | Distinguish report modalities, report presence, finality, written interpretation, reference-only mentions, study dates and high-risk clinician statements |
| Repeat testing | `prior_test_history`, `diagnostic_tests`, `clinical_assessments` | Prior equivalent test date and signed history range; documented symptom change relative to study |
| Payer/eligibility | `registration`, `insurance_cards`, `benefits_responses` | Exact payer product, member identifiers, coverage dates, service and facility |
| PA/clearance/scheduling | `orders`, `documented_authorization_events`, `documented_specialty_review_events`, `documented_appointment_events` | Separate services; no invented authorization or review; application creates subsequent workflow activity |
| Evidence links/audit | `source_pdf`, `source_pages`, nested page references | Open the original page and quote evidence supporting rule evaluation |
| Operational timestamps | `referral`, `source_transfer_log`, `clinical_assessments` | Calculate aging/SLA and other operational metrics from governing rules, without precomputed values |

## Source-specific evidence checks

| Packet | Evidence intentionally retained |
|---|---|
| 01 Tessa Lornwell | DOB June 12 vs June 21 (pp. 2–3, 5, 9); MRN and member ID separately typed; card only, E&B pending (pp. 3, 9); more frequent symptoms over six weeks (p. 5); final ECG (p. 4); no explicit prior stress-echo history; signature dates on order form and transfer log (pp. 2, 8). |
| 02 Ada Merrin | Three-month exertional pressure unchanged four weeks; no rest symptoms (pp. 2, 4–5); final 9/24 resting ECG and signed 10/1 negative history over 4/4–10/1 (p. 6). |
| 03 Beren Solas | Change 9/23, lower walking threshold; expedited requested (pp. 4–5); outside 2/20 exercise ECG reference only, no current resting report (p. 6). |
| 04 Cora Venn | Seated post-meal discomfort unchanged, explicit exertional symptom denials, clinician no concern for possible ischemia; final normal resting ECG (pp. 4–6). |
| 05 Dalia Kest | Commercial PPO (pp. 3, 7); 9/20 final equivocal exercise ECG precedes 9/24 increased dyspnea (pp. 4–6); resting ECG not documented. |
| 06 Elias Brinn | Commercial HMO (pp. 3, 7); same dated symptom course and final exercise ECG as Dalia, but requested resting ECG explicitly absent (pp. 4–6). |
| 07 Farah Quill | New rest episode 9/30 and worsening over ten days; explicit urgent request and clinician-described high-risk ECG, comparison tracing referenced (pp. 4–6). |
| 08 Gideon Hale | 9/20 original signed order history retained alongside 9/30 signed urgent addendum; current resting ECG requested 9/30, missing; 10/1 history-only confirmation (pp. 2, 4–6). |
| 09 Hana Orrel | 8/15 equivalent stress echo final report (p. 7), unchanged symptoms (pp. 4–5), distinct final 9/25 resting ECG (p. 6); HMO benefits (p. 8). |
| 10 Imani Voss | 9/25 symptom increase, 9/29 assessment and resting ECG (pp. 4–6); 9/30 payer response states coverage terminated 9/15 and inactive 10/1 (p. 7). |

## Validation and limitations

All ten JSON files passed JSON Schema validation and date-format checks, page-reference bounds, separate-order checks, absence-of-fabricated-event checks, and targeted assertions for the edge cases above. The full PDF text is included for evidence review and future rule-field mapping. These are structural and targeted data checks, not a claim that every fact or future rule has been independently verified. The shared schema was designed for these packets; it is not an existing V3 application schema and will need alignment before integration.

The governing Markdown rulebook (including the full payer criteria and operational rules) could not be retrieved in this chat. Therefore the coverage map is based on the supplied patient documents and known ID-1 instructions, not a verified exhaustive crosswalk to every V3 rule. Before freezing the schema, compare every rule's required inputs to this dataset, add any missing normalized fields from the preserved page evidence, and keep the rules engine as the sole authority for pass/fail/pending, prioritization, readiness, workqueue membership, and mock Epic transmission. No policy thresholds or rule outcomes are embedded in the patient files.

Do not use these synthetic documents for clinical care, insurance transactions, or patient contact.
