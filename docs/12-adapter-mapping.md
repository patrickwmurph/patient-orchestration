# Adapter mapping — source extraction JSON 1.0.0 → canonical V3 observations

Implements the deterministic adapter permitted by docs/10. Code: `src/server/adapter.ts` (version `source-1.0.0->v3/1`). Source schema: `data/patient_data_schema.json`, mirrored strictly in Zod (`src/server/source-schema.ts`).

## Principles
- **Nothing silently discarded.** Every source leaf field becomes exactly one observation, including `null` values (null = unavailable/undocumented, never false). An unrecognized source field fails validation and the packet is marked `failed` with a visible error.
- **Original manifest preserved.** The exact JSON text is stored in `referrals.raw_manifest`. The PDF and JSON SHA-256 hashes are checked at staging and again at load.
- **Exact provenance.** Each observation's `source_key` is the JSON pointer into the original manifest (for example `/clinical_assessments/0/signed`). Keys are stable across loads.
- **One group per source record.** Each order, assessment, test report, history entry, card, benefits response and identity observation gets its own `group_key`. Facts are never joined across reports.
- **Renames only.** The adapter infers no signatures, dates, priorities, interpretations or outcomes. Every docs/10 key that is not a 1:1 rename is derived by the versioned rules engine, which explains the derivation in each rule result (table below).
- **Documents.** There is one `documents` row per PDF page (`page-N`), whose kind is the page `document_type`. An observation links to the document of its primary page (the first entry in the record's `source_pages`). Each record's full page list is kept as its own `*.source_pages` observation, and explanations cite that full list.
- **Records without a page** can't be PDF evidence (the schema requires a page for `origin='pdf'`). They are listed in the import audit's `non_observation_fields` and kept in the raw manifest. The ten packets contain one such record: Dalia's `diagnostic_tests[0]` ("resting ECG not documented"). It is absent evidence, not a negative.
- `source_inventory` (the extractor's document-presence summary) and `source_pages` (page text) are displayed from the raw manifest. They are not rule evidence.
- Documented authorization, review and appointment event arrays are all empty in the ten files. If any existed, they would be imported as display-only `auth_event:*`, `review_event:*` and `appointment_event:*` groups. The engine never treats them as approval or clearance.

## Group keys
| Source | group_key | Notes |
|---|---|---|
| `referral` | `referral` | |
| `identity_observations[i]` | `identity:NN` | Value is mapped by `identifier_type` (below); also carries `identity.source_section` and `identity.source_label` |
| `registration` | `registration` | `product` → `insurance.product`; `member_id` → `insurance.member_id`. Registration name/DOB/MRN stay `registration.*`, because ID-1 uses the identity observations (avoids double counting) |
| `insurance_cards[i]` | `card:i` | `product`/`member_id` → `insurance.*`; name/DOB → `card.*` |
| `benefits_responses[i]` | `benefits:i` | |
| `orders[i]` service_type ≠ consult | `order:<local_order_key>` | The stress-echo imaging order |
| `orders[i]` service_type = consult | `consult:<local_order_key>` | Separate service; never satisfies DOC-1 |
| `orders[i].other_signature_events[j]` | `order_signature:<key>:j` | Shown in DOC-1 (D6) |
| `clinical_assessments[i]` | `assessment:i` | |
| `diagnostic_tests[i]` | `test:i` | |
| `prior_test_history[i]` | `history:i` | |
| `clinical_context` texts | `context:history`, `context:medications`, `context:vitals`, `context:other_i` | |
| `source_transfer_log[i]` | `transfer_log:i` | Original wording; not a queue or workflow state |
| Mock supplements (UI) | `test:sup-xxxx`, `history:sup-xxxx`, `benefits:sup-xxxx`, `order:sup-xxxx`, `assessment:sup-xxxx` | `origin='mock_supplement'`, no page/document, reason prefixed `[MOCK SUPPLEMENT — not from PDF]` |

## Field keys
Identity `identifier_type` → `patient.name`, `patient.dob`, `id.packet`, `id.mrn`, `id.member`, `id.untyped_record`, `id.clinical_record`.

Issuer scope (namespace):
- MRN and packet ID: `Northpoint Regional Health`.
- Clinical record identifier: `referring clinical record`.
- Member ID: the fictional payer of the product on the same source record/page (Summit Crest, Harborstone Health, Lakeshore Community Health).
- Unlabeled header identifier: null.

ID-1 compares only like types, and member IDs only within the same payer namespace. Unlabeled and clinical-record identifiers are never equated to MRN or packet ID.

Renames to docs/10 keys: `assessment_date→assessment.date`, `course_text→assessment.symptom_course`, `history_text→assessment.relevant_history`, `clinician_concern_for_possible_coronary_ischemia→assessment.ischemia_concern`, `clinician_requested_review→assessment.requested_review`, `service_name→order.procedure`, `indication_text→order.indication`, `signed_date→order.date`, `signer→order.provider`, `requested_timing_text→order.requested_timing`, `test_type→test.type`, `study_date→test.date`, `clinician_interpretation→test.interpretation`, `report_present_in_packet→test.report_present`, `final_report→test.final`, `documented_finding_terms→test.finding_terms`, `history_date→history.date`, `prior_test_date→history.stress_echo_date`, `material_symptom_change_since_test→history.material_change_after_test`, `test_performed_in_stated_period→history.performed_in_period`, `coverage_start/end→benefits.start_date/end_date`, `payer_reported_coverage_status→benefits.status`. All other source fields keep their name under the group prefix. The complete table is `*_MAP` in `adapter.ts`.

## docs/10 keys derived by the engine (explained per evaluation, never stored as source facts)
| docs/10 key | Engine derivation |
|---|---|
| `assessment.urgent_review_requested` / `expedited_review_requested` | `assessment.requested_review` = `urgent` / `expedited` |
| `assessment.urgent_reason` | `new_rest_episode_documented=true`, or an attached, final, clinician-interpreted report with `high_risk_finding=true`. An urgent request with no identifiable reason → PRI-4 (clarify, never guessed) |
| `assessment.material_symptom_increase_date` | `symptom_change_date` when `material_symptom_increase_documented=true` |
| `assessment.ordinary_timing` | Order `requested_timing` classified lexically: "urgent" → urgent; "expedit" → expedited; "next available"/"routine" → ordinary. Note: no urgent/expedited request, no in-window material increase, no new rest episode |
| `assessment.nonexertional_complaint` | `postprandial_seated_discomfort_documented=true`, or `rest_symptom_evidence=seated_post_meal`, or both exertional symptoms explicitly `false` |
| `assessment.priority_relevant` | Signed, dated note with course, review request, change date or rest-symptom statement. History-only entries are separate `history:*` groups, so they never replace priority evidence |
| `test.complete` | attached + `report_present` + `final` + `interpretation_present` + interpretation text + `measurements_present` |
| `test.clinician_interpreted` | attached + `report_present` + `final` + `interpretation_present` + interpretation text |
| Resting ECG "abnormal / nondiagnostic / nonspecific ST-T" | `abnormal_or_nondiagnostic=true` or a finding term in {`nonspecific_st_t_changes`, `abnormal`, `abnormal_ecg`, `nondiagnostic`, `nondiagnostic_ecg`}. Negative terms {`normal_sinus_rhythm`, `no_abnormal_or_nondiagnostic_finding`, `normal`, `normal_ecg`} or flag `false` → branch failed. **Free text is never regex-matched** (Cora's "no abnormal or nondiagnostic finding" would otherwise pass). Unknown terms never pass |
| Exercise ECG "equivocal" | Finding term `equivocal_exercise_ecg` or `equivocal` on a complete report. `reference_finding_terms` (reference-only mentions) are never used |
| `history.recent_stress_echo` | Signed history `stress_echo_date`/`performed_in_period`, an attached or referenced stress-echo test date, or the assessment's `prior_stress_echo_comparison_date` within 2026-04-04..2026-10-01 |
| `history.repeat_explanation`, `history.resting_ecg_branch_excluded`, `history.exercise_ecg_branch_excluded` | No source field exists. These can only be added as mock supplements |
| `benefits.active_on_evaluation_date`, `benefits.payer` | COV-1 logic: status `active`, start ≤ 2026-10-01 ≤ end, no termination before that date |

## Validation at load
Zod strict schema, ISO calendar dates, fixture key match, PDF existence, PDF SHA-256 equal to the manifest, PDF page count (structural `/Type /Page` count) equal to the manifest, every page reference within 1..page_count and present in `source_pages`, unique observation keys, and document references. Any failure rolls back the whole load and marks the packet `failed` with the error shown in Incoming Documents.
