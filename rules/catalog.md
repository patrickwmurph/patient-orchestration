# Complete rule catalog — 15 IDs
The following is the supplied operational specification verbatim. Implement every ID; do not substitute real payer rules. For each rule persist outcome, reasoning and supporting/contradicting/missing evidence references. Use inclusive date windows; ignore future evidence relative to evaluation date for source policy evaluation. Record simulated events separately with actual event time and scenario context.

<!-- Source PDF page 1 -->

# Cardiology Sample Payer Rules and Clinical Priority Protocol

Fictional, simplified rules for this interview exercise only. These rules are the operational specification for the mock. They are not an actual payer policy or clinical care guideline. Use only the supplied documents; do not infer a diagnosis or choose treatment. Policy version SC-CARD-1.1, effective 2026-09-01 through 2026-12-31. Evaluate all ten packets as of 2026-10-01. The requested service is an outpatient stress echocardiogram at Northpoint Regional Health. A cardiology consult is a separate service and is outside these imaging authorization rules.

## Clinical Priority Routing Protocol

Apply these rules to the newest dated, signed clinical evidence that addresses symptom timing, severity, or the request for clinical review. A later record limited to prior-test history or administrative data does not replace that priority evidence. Record the source file and page. Priority controls clinical routing independently of identity, coverage, authorization, and scheduling readiness.

| Rule ID | Priority | Documented trigger | Owner and action |
|---|---|---|---|
| PRI-1 | Urgent clinical review | A signed clinician note explicitly requests urgent review because of new symptoms at rest, a clinician-interpreted high-risk finding, or another stated immediate concern. | Notify the cardiology clinical triage owner immediately in the mock. Keep scheduling and routine test handoff held until that owner reviews the case. Do not wait for insurance or PA work. |
| PRI-2 | Expedited | No PRI-1 trigger, and a signed clinician note either explicitly requests expedited review or dates a material increase in symptoms to the preceding 14 calendar days (2026-09-17 through 2026-10-01, inclusive). | Send to the cardiology clinical review queue with expedited priority. Administrative work may proceed in parallel if its own gates are satisfied. |
| PRI-3 | Routine | Neither PRI-1 nor PRI-2 is supported, and the signed referral and note describe ordinary referral timing. | Route through standard cardiology intake review. |
| PRI-4 | Unable to determine | Clinical sources conflict about timing or severity, or the evidence needed to apply PRI-1 through PRI-3 is absent. | Refer to the cardiology clinical triage owner for clarification; do not choose a priority by guessing. |

A newer signed note overrides an older referral's timing when it documents a material change. A raw ECG tracing, isolated lab value, payer type, or coverage status cannot by itself trigger or lower a clinical tier. The mock must not prescribe treatment or autonomously clear a patient for testing.

---

<!-- Source PDF page 2 -->

## Coverage, Identity, and Procedure Rules

| Rule ID | Requirement |
|---|---|
| ID-1 | Compare patient name and date of birth across the referral/order, registration, clinical record, and insurance evidence. Compare packet/referral IDs and MRNs wherever the same identifier is present. Compare insurer member IDs across registration, card, and benefits evidence. Packet IDs, MRNs, and member IDs are distinct identifier types; do not compare different types for equality or require a packet ID on an insurance card. If a material identifier of the same type conflicts, mark identity conflicting, send both values and sources to intake verification, and hold PA submission and scheduling. If missing evidence prevents identity matching, mark identity pending and route for verification. Never auto-select a winning value. |
| COV-1 | Mark coverage verified only when a dated benefits response within 30 calendar days of 2026-10-01 (on or after 2026-09-01) matches the member and exact plan product and states coverage active on 2026-10-01. A card or face-sheet entry alone leaves coverage pending. A response stating the product ended before 2026-10-01 is inactive. Mismatched responses are conflicting. Verify with intake/benefits before PA submission or scheduling. |
| DOC-1 | A signed outpatient stress echocardiogram order must name the procedure and indication. A consult referral does not substitute for the imaging order. Include a dated, signed assessment with the symptom course and relevant history. Missing or conflicting required documents produce insufficient/conflicting evidence. |
| QUAL-1 | The signed assessment must document exertional chest discomfort or exertional dyspnea with a signed stress echo order for that indication, or explicitly state the treating clinician's concern for possible coronary ischemia. If the complete assessment affirmatively documents a nonexertional complaint and no such concern, this criterion is not met. |
| QUAL-2 | At least one branch must be supported: (A) a clinician-interpreted resting ECG report, dated within 90 calendar days of 2026-10-01 (on or after 2026-07-03), explicitly described by that clinician as abnormal, nondiagnostic, or showing nonspecific ST-T changes; OR (B) a complete clinician-interpreted exercise ECG report, dated within 180 calendar days (on or after 2026-04-04), explicitly described as equivocal. A note that only says a test was reviewed, without the report and interpretation, is insufficient. Normal or negative results do not satisfy either branch. QUAL-2 is supported if either branch is supported. If neither is supported, mark it not met only when dated reports or signed test history establish that neither branch qualifies; otherwise mark it insufficient/conflicting. A normal or negative result for one branch does not establish failure of a missing alternative branch. |
| REPEAT-1 | The signed assessment must state whether a stress echocardiogram was performed within 180 calendar days before 2026-10-01 (on or after 2026-04-04). If none, this criterion is supported. If one was performed, a repeat is supported only when the clinician documents a material symptom change after that test and explains the repeat request. A documented recent equivalent test with no interval change is not met. Missing prior-test history is insufficient. |

For a plan requiring PA, the common evidence test is DOC-1 AND QUAL-1 AND QUAL-2 AND REPEAT-1, plus any plan-specific requirement below. A known affirmative failure of a mandatory criterion is not met; missing or conflicting evidence with no demonstrated failure is insufficient/conflicting. Report each criterion separately. These are fictional exercise rules, not medical necessity findings.

## Payer and Plan Matrix

| Rule ID | Fictional payer and exact product | Stress echo PA requirement | Plan-specific condition |
|---|---|---|---|
| PLAN-SCMA | Summit Crest Medicare Advantage | Required | Apply the common evidence test. The separate consult has no PA requirement under this exercise rule. |
| PLAN-HSPPO | Harborstone Health Commercial PPO | Not required | Record the common evidence assessment for routing visibility, but bypass PA submission. No-PA status does not establish coverage, clinical appropriateness, or scheduling readiness. |

---

<!-- Source PDF page 3 -->

| Rule ID | Fictional payer and exact product | Stress echo PA requirement | Plan-specific condition |
|---|---|---|---|
| PLAN-HSHMO | Harborstone Health Commercial HMO | Required | Apply the common evidence test AND HMO-1. |
| PLAN-LCH | Lakeshore Community Health Managed Medicaid | Required | Apply the common evidence test. |

HMO-1: A complete clinician-interpreted resting ECG report dated within 90 calendar days of 2026-10-01 (on or after 2026-07-03) must be present, regardless of whether QUAL-2 is supported through an exercise ECG. An absent report is insufficient evidence; an attached report older than the window does not satisfy this prerequisite. No other plan has this additional prerequisite. If the exact product cannot be confirmed, PA requirement is unknown and must be verified. These rules apply only to the named outpatient stress echocardiogram and dates above. Do not infer requirements for other settings or services.

## Required Mock Outputs and Gates

For each patient, show separate fields for clinical priority (routine, expedited, urgent review, or unable to determine); identity and coverage (each verified, pending, conflicting, or inactive as applicable); PA requirement (required, not required, or unknown); clinical criteria evidence (supported, not met, or insufficient/conflicting, with rule IDs and file/page references); and next action with human owner. Criteria supported means the packet supports this sample rule; it does not mean a payer approved anything. Criteria not met is not a payer denial. Show all simultaneous holds. Clinical escalation may proceed while intake verifies identity or coverage and while staff request missing reports. Prepare a PA submission only when PA is required, identity and coverage are verified, and required evidence is supported. If PA is not required, bypass that step; proceed to the mocked downstream scheduling handoff only after identity and coverage are verified, the signed order and clinical evidence are adequate, and any clinical review has cleared the case. The mock must visibly block a failed or uncertain gate and retain an audit trail of source references and the next owner.

## Simulated Decisions and Handoffs

Keep three different things separate: source evidence from a supplied PDF, a payer authorization decision, and a clinician or receiving-clinic clearance decision. No supplied packet proves payer approval or completed receiving-clinic clearance. Evidence that supports this sample rule can make a PA request ready to prepare; it cannot be relabeled as approval. A no-PA plan removes only the PA step, not the identity, coverage, evidence, or clinical checks. You may demonstrate a later transition with an explicitly labeled mock event, such as a payer approval or a clinician clearance. Record the acting role, event timestamp, decision, and an audit entry. Show that the event was simulated and did not come from the PDFs. PA-required scheduling waits for that simulated approval and the other applicable gates. For an EHR, billing, or scheduling handoff, identify the work item sent, the receiving system, its recorded output, and the gates you checked. A real integration is not required. Do not create a new clinical treatment decision.
