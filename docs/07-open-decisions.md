# Decisions and assumptions
Locked: SQLite, local app, five queues, pre-extracted JSON, immutable source evidence, editable effective evidence, independent clinical routing, simulated Epic, fixed source policy date. Proposed implementation: one local worker, Next.js, simple demo roles, conservative clinical adequacy gate for no-PA, early EHR receipt enabled for demo only with explicit policy record and scheduling hold. Validate with Northpoint: exact Epic interface and receiver work item, patient matching authority, scheduling policy, clearance ownership, clinical review SLA, missing-document owner by site, PA denial/expiry/revocation handling, KPI availability and site differences. No real outreach, clinical treatment or payer submission. Patient PDF/JSON fixtures prepared separately; verify compatibility before build. Production security, access controls, monitoring, clinical governance, interface testing and reconciliation are outside demo.

## Approved decisions (user approval recorded 2026-11-28, pre-build review)
| ID | Decision | Where implemented |
|---|---|---|
| Adapter | Supplied extraction JSON (schema 1.0.0) is imported through a deterministic adapter, as docs/10 permits. All source data, provenance, conflicting observations and the original manifests are preserved. | `src/server/adapter.ts`, docs/12 |
| D1 (schema change) | `assessment.clinical_clearance` CHECK gains `'not_required'`. | `db/schema.sql` |
| D2 | PRI-1, PRI-2 and PRI-4 require clinical clearance and route to **Clinical Review**. PRI-3 needs no clearance and follows **Intake & Exceptions** and **Authorization & Readiness** logic as applicable. Clearance and evidence sufficiency are independent; clearance never overrides an unmet or insufficient criterion. Clearance requirement and queue assignment are re-evaluated on every evidence change. | `rules/engine.ts` (gates, tasks) |
| D3 | REPEAT-1 accepts a signed, dated prior-test history documented by a clinician (not only the assessment itself). The history must cover 2026-04-04..2026-10-01. | `rules/rules.ts` `evaluateRepeat1` |
| D4 | Exact plan and PA requirement are known when every insurance source naming a product agrees and the product matches one of the four catalog products, even if coverage is pending. Coverage status is evaluated separately. (Tessa: PA required, coverage pending.) | `evaluateCoverage` |
| D5 | Worsening with no date cannot trigger PRI-2; an ordinary order timing plus a note without an urgent/expedited request is PRI-3. (Tessa: routine.) | `evaluatePriority` |
| D6 | Differing order signature dates (Tessa: order form 9/20, transfer log 9/18) are non-material when the order is signed in both and no rule depends on the order date. Both are shown in DOC-1. | `evaluateDoc1` |
| D7 | Criteria **not met** (Cora QUAL-1, Hana REPEAT-1) create an **Intake & Exceptions** task (`intake:criteria-exception:<rule>`), not a Clinical Review task. Clinical Review stays limited to PRI-1/2/4. | `rules/engine.ts` tasks |

## Approved refinements (workflow, UX and role-based access; requested by the user 2026-11-28)
| ID | Decision | Where implemented |
|---|---|---|
| D8 | Simulated role permissions, enforced server-side and reflected in the UI (matrix below). | `src/lib/permissions.ts` |
| D9 | Clinical clear/hold is accepted only while priority is PRI-1, PRI-2 or PRI-4. PRI-3 is always `not_required`, even if an earlier decision exists. **Replaces** the earlier default that a hold could apply to a PRI-3 case. | `rules/engine.ts`, `services/mutations.ts` |
| D10 | Navigation is Dashboard and Workqueues, with a workqueue overview page. A referral is one row per queue with its tasks grouped. Processed packets leave Incoming Documents (records kept). The IT integration log is a separate IT-only link. | `app/queues`, `queries.ts` |
| D11 | **No Ready to Schedule queue** (user chose a filter): scheduling eligibility is a filter on All Referrals and a link on the overview. The five existing workqueues and their routing are unchanged. | `app/referrals` |
| D12 | Administrative roles may record reports, signed history and orders received from a clinician, naming the sender. Clinical assessment notes, corrections to extracted clinical values and high-risk findings are Clinical/IT only (user decision). | `permissions.ts`, `services/mutations.ts` |
| D13 | Supplemental mock evidence also covers stress-echo orders and clinical assessment notes (for DOC-1, QUAL-1 and priority clarification), using the existing observation model. | `lib/supplements.ts` |
| D14 | Identity verification uses one **Confirm All** action. An accepted value per conflict and a reason are still required, and the server still requires every conflicting source to be acknowledged. | `components/forms.tsx` |

## Approved refinements: workqueue optimization and scheduling readiness (requested by the user 2026-11-28)
| ID | Decision | Where implemented |
|---|---|---|
| D15 | Authorization & Readiness contains only actionable authorization work. Replaces the D2/D7-era behavior of listing blocked PA requests with their blockers. Engine tasks, holds, rules and gates are unchanged; only queue membership (and its counts and timeline entries) changed. | `lib/queues.ts` `isQueueWork`, `queries.ts`, `services/evaluate.ts` |
| D16 | Workqueue-specific columns, preview sidebar, double-click navigation, column sorting and clickable overview rows (docs/04). | `components/ReferralQueue.tsx`, `server/queue-view.ts` |
| D17 | Consolidated authorization status and human-readable state labels. | `lib/labels.ts` |
| D18 | Readiness corrections to the outbox (docs/08): the receiver is told when readiness is lost or regained after the single auth-approved update; stale unsent messages are withdrawn or refreshed. Same event types, keys and schema. | `server/epic/outbox.ts` |

Defaults chosen for D15–D18:
- A denied PA stays in Authorization & Readiness for manual review.
- All Referrals shows next action and owner in one column (sorted by owner, then action).
- "Claim N" in a row claims each unclaimed task individually; task ownership and audit are unchanged.
- Non-IT users see a generic message for a failed packet; IT sees the error and file details. Fixture setup errors stay visible to everyone.

### D8 role matrix
| Capability | Clinical user | Intake coordinator | Authorization specialist | IT user |
|---|---|---|---|---|
| Dashboard | no | yes | yes | yes |
| Rule results, integration messages, raw audit data | no | no | no | yes |
| Process incoming packets; verify identity | yes | yes | yes | yes |
| Correct identity, insurance, benefits, registration, referral | yes | yes | yes | yes |
| Correct order, assessment, test, history, context | yes | no | no | yes |
| Record benefits, test report, history, order | yes | yes | yes | yes |
| Record clinical assessment note | yes | no | no | yes |
| Clinical clear / hold (PRI-1/2/4) | yes | no | no | yes |
| Payer approve / deny | no | no (status visible) | yes | yes |
| Run Epic worker, fault injection, manual retry | no | no | no | yes |
| Claim tasks | intake, clinical | intake, authorization | intake, authorization | all |

Interpretation to confirm: the request groups "Authorization Specialist / Intake Coordinator". They share all permissions except payer decisions, which only the authorization specialist (and IT) may record. Intake coordinators see the Dashboard.

## Conservative implementation defaults (routine; within the approved contract)
- **Queue names:** the three task queues are labeled Intake & Exceptions (`intake`), Clinical Review (`clinical`) and Authorization & Readiness (`authorization`). The five list views are these three plus Incoming Documents and All Referrals; the Dashboard is separate. The IT integration log is not a queue.
- **Insufficient criteria** create intake document-retrieval tasks `intake:evidence-request:<rule>`.
- **Urgent request without a documented reason** (no rest episode or clinician-interpreted high-risk finding) → PRI-4 clarification. Never guessed upward or downward.
- **Conflicting priority sources:**
  - A newest-note request that is more acute than the order wins (a newer signed note overrides older timing).
  - An order requesting more acute timing than an ordinary note → PRI-4.
  - A new rest episode without an explicit urgent request → PRI-4.
  - No signed, dated note, or missing order timing → PRI-4.
- **Identity minimum evidence:**
  - Name and DOB on registration and on the referral, order or clinical record.
  - Member ID from at least two sources.
  - A correction to identity evidence still requires explicit verification. A verification must accept one of the source values for each conflicting type and acknowledge every conflicting source. It becomes stale if identity evidence changes (fingerprint).
- **COV-1:**
  - The newest response within the window governs.
  - Same-date disagreeing responses → conflicting.
  - Registration and card disagreeing on member or product → conflicting.
  - An end or termination date before 2026-10-01 → inactive; an end date equal to 2026-10-01 is still active.
  - Responses dated after 2026-10-01 are ignored (future evidence).
- **HMO-1:** a complete resting ECG report older than 2026-07-03 is `insufficient_conflicting` (not `not_met`): it does not satisfy the prerequisite, and a newer report could be obtained.
- **QUAL-2:** an out-of-window report doesn't establish branch failure. Only an in-window normal/negative clinician report, or signed history exclusion, establishes failure.
- **Simulated payer decisions** are accepted only after PA prep gates pass (PA required, identity and coverage verified, evidence supported), because a PA cannot have been submitted before then. Clinical decisions are accepted only for PRI-1/2/4 (D9).
- **Decision staleness:**
  - A clinical clearance is bound to a fingerprint of the effective order, assessment, test, history and context facts.
  - A payer decision is bound to identity, insurance, benefits and clinical facts.
  - When those facts change, the decision is stale, the state returns to pending, and re-review is required.
- **Tasks:** humans may claim tasks (`in_progress`). Opening and closing is system-driven, so completing work never clears a gate.
- **Early EHR receipt (demo policy `DEMO-EARLY-EHR-POLICY-001`):** enabled by default; disable with `EARLY_EHR_POLICY=off`. A PA-pending transmission always carries `schedulingEligible=false` and a scheduling hold.
- **Queue entry (D15):** a task is queue work only while `open` or `in_progress`.
- **Aging:** business days from receipt to the evaluation date (2026-10-01), so the demo shows stable numbers. Simulated events keep real timestamps.
- **Epic worker:** in-process loop every 2 s, at most 3 automatic attempts with backoff, then an audited manual IT retry. Fault injection (fail next, timeout after accept) is available to the IT role and held in memory.
- **Fixture location:** `data/json` and `data/pdfs` (as supplied), not `data/packets/`. Override with `FIXTURE_JSON_DIR` / `FIXTURE_PDF_DIR`.

## Approved change: simulated inbound Epic appointment events (D19; user approval recorded 2026-11-28)
The user approved, before implementation: (1) four additive tables, (2) a fixed, configurable operational simulation date, (3) a required database reset instead of migration code.

| ID | Decision | Where implemented |
|---|---|---|
| D19a (schema change) | Additive tables `inbound_messages`, `appointments`, `appointment_events` (append-only, readiness snapshot per event) and `readiness_history` (append-only). Immutability triggers on the three history tables. No existing table, rule, gate, outbox key or event type changed. | `db/schema.sql` |
| D19b | `evaluateAndPersist` appends a `readiness_history` row only when scheduling readiness, administrative readiness, PA requirement/state, clinical clearance or the set of open scheduling blockers changes (`initial`, `became_ready`, `became_blocked`, `state_changed`). | `services/readiness.ts`, `services/evaluate.ts` |
| D19c | Simulation clock: policy evaluation date stays 2026-10-01 (rules, aging unchanged). Operational simulation date `config.simulationDate` defaults to 2026-10-01 and can be overridden with `SIMULATION_DATE=YYYY-MM-DD`. It drives "days until appointment" and is stamped on history rows. Real timestamps are stored separately and are only used for ordering and audit. Appointment times are local wall-clock (`YYYY-MM-DDTHH:MM`). | `config.ts` |
| D19d | Databases created before D19 must be reset (`npm run db:reset -- --yes`). The app shows a setup error on an old database. | `queries.ts` `dbStatus` |
| D19e | Inbound appointment events never re-run rules or change evidence, decisions, identity, coverage, PA, clearance, priority, holds, tasks, readiness or the outbound outbox. Appointment status and Ready to Schedule are shown side by side, never derived from each other. | `epic/inbound.ts` |
| D19f | IT only (`epic.operate`) may simulate or submit inbound messages. Other roles see appointment status, date, days remaining, readiness and blockers, never raw messages. | `permissions.ts` (unchanged), `epic/inbound.ts` |
| D19g | No Ready to Schedule or appointment workqueue; an "Epic appointment" column is added to the four referral lists. Dashboard unchanged. | `components/ReferralQueue.tsx` |

Conservative defaults chosen for D19 (routine, within the approved approach):
- One active (non-cancelled) appointment per referral; a new S12 while one is active is rejected (send S13/S15). A new booking after cancellation is allowed and gets a new external appointment ID.
- A cancelled appointment accepts no further changes (no reinstatement).
- Duplicates are detected by message control ID (MSH-10): the original ACK is replayed and nothing changes; a reused control ID with a different payload is flagged, not applied.
- Ordering: an event whose source timestamp (EVN-2) is not strictly newer than the last applied event for that appointment is logged `out_of_order` and not applied (ACK AA, so the sender does not retry). S13/S15 for an unknown appointment are rejected, not buffered.
- Correlation requires the external order ID returned by the mock receiver on the acknowledged initial message (ORC-3). The placer order ID (ORC-2) and MRN (PID-3) must match what was transmitted.
- A scheduled or rescheduled start before the operational simulation date is rejected.
- Reasons are stored only as explicitly sent (SCH-6 category and text). Only `authorization_unresolved` and `documents_unresolved` count as readiness-attributed; nothing is inferred from the readiness snapshot.
- The simulated sender's event clock is monotonic per appointment unless IT overrides EVN-2 (the override is how late delivery is simulated).

## Approved change: KPI instrumentation and measurement services (D20; user approval recorded 2026-11-28)
Before implementation, the user approved (1) the additive schema changes, (2) conventions A–H, and (3) a required database reset instead of migration code. Three clarifications were added at approval:
- Measured application handling time is reported separately from total recorded administrative handling time, which also includes manually recorded external work.
- The backlog comparison threshold can be configured (a service and API parameter) for the future Dashboard.
- Disruption calculations use the source appointment event occurrence time (EVN-2) when it differs from the message receipt time.

Full definitions, contracts and limitations: docs/13.

| ID | Decision | Where implemented |
|---|---|---|
| D20 (schema change) | Additive changes:<br>• `sim_clock` (one row, forward-only trigger)<br>• `sim_clock_changes` (immutable)<br>• `handling_segments` (manual rows immutable, no deletes)<br>• `readiness_history` gains `sim_at` and `admin_blockers_json`<br>• `appointment_events` gains `sim_at` and reason `unknown`<br>No rule, gate, queue, outbox key or event type changed. | `db/schema.sql` |
| D20-A | Administrative evidence adequacy keeps the existing engine gate: all applicable criteria supported, for every plan including no-PA. Administrative readiness = identity verified + coverage verified + evidence supported + PA approved or not required. Clinical clearance excluded. | `rules/engine.ts` (unchanged), `lib/blockers.ts` |
| D20-B | Calendar:<br>• Monday–Friday; configurable holidays (none by default)<br>• Northpoint local wall-clock (America/Detroit)<br>• elapsed business days counted over [start, end)<br>• readiness measured from the receipt date to the operational date of the first ready evaluation | `lib/calendar.ts` |
| D20-C | Disruption window:<br>• source occurrence time ≤ affected start<br>• `businessDaysBetween(occurrence, affectedStart) ≤ 2`<br>• affected start = previous start (reschedule) or cancelled start (cancellation)<br>• events after the start don't qualify | `server/kpi.ts` `assessDisruptionEvent` |
| D20-D | Booking cohort = original scheduled date in the period, including cancelled bookings. A booking counts once. Provisional until the period ends and no cohort booking has a future start. A reason/snapshot mismatch is flagged, never reclassified. | `disruptionKpi` |
| D20-E | Risk:<br>• PA unresolved = `PA_PENDING` / `PA_DENIED`<br>• documentation unresolved = `EVIDENCE_INSUFFICIENT:*`<br>• identity, coverage, plan, criteria-not-met and clinical blockers are broader scheduling blockers | `lib/blockers.ts`, `upcomingRiskKpi` |
| D20-F | Handling time:<br>• tracked in the workspace only; visible + focused + input within 60 s (configurable)<br>• 15 s heartbeats plus `sendBeacon`; server caps credits and removes overlaps per user<br>• work type by role, with a switch for clinical and IT users<br>• manual external entries, rejected on overlap<br>• cohort = orders first administratively ready in the period; a 0-second segment = measured | `services/handling.ts`, `components/HandlingTracker.tsx` |
| D20-G | Backlog = received orders not administratively ready at the as-of time (including unprocessed packets). Comparison threshold is a parameter (default 5). Buckets 0–1, 2–3, 4–5, 6–10, 11+. | `backlogKpi` |
| D20-H | Queue, Incoming and Dashboard aging, the appointment start check, and days-until all use the operational clock (identical values until it is advanced). Minimal UI only:<br>• header operational time<br>• IT clock control<br>• workspace tracker and manual form<br>• read-only `GET /api/kpi` | `queries.ts`, `appointments-view.ts`, `layout.tsx`, `integration/page.tsx` |

**Supersedes:**
- D19c: a fixed per-process `SIMULATION_DATE`. That variable now only seeds the clock when a database is created.
- The aging default "business days from receipt to the evaluation date". Aging now runs to the operational date.
- D19's EVN-2 = real UTC time. EVN-2 is now the source occurrence time in Northpoint local time, stamped from the operational clock unless IT overrides it.

**Database reset required (D20):** `npm run db:reset -- --yes`. Older databases show a setup error.

**Conservative defaults (routine):**
- Median of an even count = mean of the two middle values.
- A heartbeat credits at most 30 s.
- A new segment starts after a 45 s gap or when the work type changes.
- Manual entries are limited to 1–480 minutes, may not end in the future, are administrative only, and need a description.
- `asOf` later than the clock is rejected.
- Upcoming risk is current state only.
- `startPassedStillActive` is reported because no visit-completion events exist.
- Clock advance options: +minutes, +business days (same time of day), or a target time.

## Approved change: Operations Manager role and Workflow Dashboard (D21; requested by the user)
Full definitions: docs/14. No schema, rule, gate, queue-membership, task or Epic change. No database reset.

| ID | Decision |
|---|---|
| D21a | New simulated role `ops` (Operations manager): Operational Performance Dashboard only. Supersedes the Dashboard row of the D8 matrix. |
| D21b | "Dashboard" is now the Workflow Dashboard (intake, authorization, IT). `/performance` is a placeholder (Operations manager, IT). |
| D21c | **KPI access narrowed:** `GET /api/kpi` is for Operations manager and IT; intake and authorization no longer have it. Supersedes the D20 access note. |
| D21d | User decision: no PA submission is recorded, so "ready to prepare / awaiting payer decision" is one reporting bucket. No new event or workflow state. |
| D21e | Epic message statistics moved from the Dashboard to the Integration Hub. Delivery failures show on the Workflow Dashboard in plain words. |

Conservative defaults:
- The baseline/aspiration cards are moved (not removed) to `/performance`, still labeled as not measured.
- The Workqueues page keeps name, purpose, owner, active and urgent; expedited, unassigned and oldest are on the Workflow Dashboard.
- Denied and requirement-unknown PA are separate authorization rows so the rows add up to all referrals.
- Backend gaps closed while enforcing the new role: source PDF route, notes, handling-time records and load-all had no or incomplete role checks.

## Approved change: clinical Dashboard access and claim release (D22; requested by the user)
No schema change; no database reset.
- D22a: the Clinical user has the Workflow Dashboard (supersedes the D8 and D21 Dashboard access for that role) and now lands on it. No Operational Performance Dashboard or KPI API access.
- D22b: tasks can be released. Defaults: users release their own claims; IT may release anyone's.
- D22c: bug fix: a claimed task that was blocked and then unblocked came back `open` but still assigned. It now returns as claimed.
- D22d: the task queues show "Assigned to" after Priority (supersedes the D15–D18 column order). The Dashboard's actionable authorization row opens the authorization queue.

## Approved change: Operational Performance Dashboard and KPI benchmarks (D23; user approval recorded 2026-11-28)
Before implementation the user approved (1) one additive table with a required database reset, and (2) how handling-time baselines are compared. Full behavior: docs/15.

| ID | Decision |
|---|---|
| D23 (schema change) | Additive table `kpi_benchmarks` (append-only; one version per save; UPDATE and DELETE blocked), plus an `audit_events` row per save. No existing table, rule, gate, queue, outbox key, event type or KPI definition changed. Databases created before D23 must be reset: `npm run db:reset -- --yes`. |
| D23-A | A handling baseline or target scoped "complete handling" (staff estimate or time study) is shown beside the recorded average as **not directly comparable**: no change, percentage or target progress. Comparisons appear only when the scope is a recorded measure (total recorded, or application only). |
