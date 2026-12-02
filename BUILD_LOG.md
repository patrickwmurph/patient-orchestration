# Build log — Northpoint V3 workbench

Build date: 2026-11-28. Environment: macOS 13 (arm64), Node v26.13.1, npm 11.20.0, SQLite 3.54.1 (via better-sqlite3 13.2.0), Next.js 16.4.6, Vitest 5.1.2, Playwright 1.65.1 with installed Google Chrome. Synthetic data only; no network services at runtime.

## Approved baseline and changes
- **Architecture as specified:** local Next.js/TypeScript, SQLite with `db/schema.sql`, Zod, transactional domain services, a pure versioned rule engine, and a mock Epic outbox/receiver.
- **One approved schema change (D1):** `clinical_clearance` adds `not_required`.
- **Approved interpretations D2–D7** are recorded in `docs/07-open-decisions.md`.
- **Adapter:** the supplied JSON uses extraction schema 1.0.0, imported through the deterministic adapter (docs/10 permits this). The mapping is in `docs/12-adapter-mapping.md`.
- No other material departures.

## Build sequence and checks at each stage
| Stage | Check performed | Result |
|---|---|---|
| Toolchain | better-sqlite3 loads on Node 26; tsx, Vitest | OK (prebuilt binary; npm skipped install scripts without impact) |
| Adapter | All ten manifests: Zod strict validation and adaptation | 220–293 observations per packet; 1 page-less record (Dalia, resting ECG "not documented"), kept as absent evidence |
| Expected results | Hand-derived `tests/expected/expected-outcomes.json`, written **before** the engine ran on patient data | 10 cases |
| Source validation | `npm run verify:pdf`: 44 decisive phrases asserted against the original PDF text layer on the cited pages | 44/44 |
| Rules engine | First engine run vs the expected fixture (no DB) | 0 differences |
| Rule boundary tests | 54 tests (windows, OR-branch, namespaces, staleness, gates) | 54/54 |
| Mutation check | 3 planted bugs (PA-pending scheduling-eligible; QUAL-2 normal-A-fails-missing-B; PRI-2 window exclusive) | All caught (5, 2 and 1 failures); code restored |
| DB services | Importer, workflow and Epic integration tests | 45/45 (9 + 11 + 11 + 14 ten-case) |
| UI | `next build`; HTTP smoke test of all pages; PDF route rejects invalid id; screenshots reviewed | OK |
| Browser | 5 Playwright tests | 5/5 |

## Final test results (exact commands)
```
npm run typecheck   -> no errors
npm test            -> Test Files 5 passed (5); Tests 99 passed (99)
npm run test:e2e    -> 5 passed
npm run validate    -> 10 packets loaded; 0 field mismatches against independent expected results
npm run verify:pdf  -> PDF evidence checks: 44 passed, 0 failed
```
**Vitest coverage by file:**
- `tests/unit/rules.test.ts` (54): rules and gates.
- `tests/integration/importer.test.ts` (9): staging, duplicate load, manifest preservation, immutability triggers, rollback on bad page, unmapped field, hash mismatch, roles.
- `tests/integration/expected-ten.test.ts` (14): all ten vs expected, urgent notifications, evidence page links, no decision leakage.
- `tests/integration/workflow.test.ts` (11): corrections, stale revision, validation, task close/reopen, blocked PA task, claim ≠ clearance, identity verification, mock supplement, role rules, stale clearance, clearance ≠ criteria.
- `tests/integration/epic.test.ts` (11): PA-pending-first, PA-approved-first, approval before dispatch, no-PA, blocked/denied, failure+retry, timeout+duplicate ACK, approval during in-flight initial, bounded retries + manual IT retry, post-send blocker hold/release, HL7 escaping/ZPA.

## Patient-level validation (initial state after Load; no simulated decisions)
| Packet | Priority | Identity | Coverage | Plan / PA | Criteria DOC/Q1/Q2/REP/HMO | Evidence | Clearance | Queues | Epic at load | vs expected |
|---|---|---|---|---|---|---|---|---|---|---|
| 01 Tessa Lornwell | routine (D5) | conflicting (DOB 06-12 ×8 vs 06-21 ×4) | pending (card only) | SCMA / required (D4) | S/S/S/I/NA | insufficient | not required | Intake, Auth (blocked) | none | MATCH |
| 02 Ada Merrin | routine | verified | verified | SCMA / required | S/S/S/S/NA | supported | not required | Auth (PA prep open) | initial ACK, PA pending, schedulingEligible=false | MATCH |
| 03 Beren Solas | expedited | verified | verified | SCMA / required | S/S/I/S/NA | insufficient | pending | Clinical, Intake, Auth (blocked) | none | MATCH |
| 04 Cora Venn | routine | verified | verified | SCMA / required | S/N/I/S/NA | not met | not required | Intake (exception + evidence), Auth (blocked) | none | MATCH |
| 05 Dalia Kest | expedited | verified | verified | PPO / not required | S/S/S/S/NA | supported | pending | Clinical | none until clearance | MATCH |
| 06 Elias Brinn | expedited | verified | verified | HMO / required | S/S/S/S/I | insufficient | pending | Clinical, Intake, Auth (blocked) | none | MATCH |
| 07 Farah Quill | urgent | verified | verified | LCH / required | S/S/S/S/NA | supported | pending | Clinical (urgent), Auth (PA prep open) | none until clearance | MATCH |
| 08 Gideon Hale | urgent (9/30 addendum) | verified | verified | SCMA / required | S/S/I/S/NA | insufficient | pending | Clinical (urgent), Intake, Auth (blocked) | none | MATCH |
| 09 Hana Orrel | routine | verified | verified | HMO / required | S/S/S/N/S | not met | not required | Intake (exception), Auth (blocked) | none | MATCH |
| 10 Imani Voss | expedited | verified | inactive | LCH / required | S/S/S/S/NA | supported | pending | Clinical, Intake, Auth (blocked) | none | MATCH |

Urgent notifications were recorded immediately for 07 and 08 only. No decision events or approvals exist at load (no decision leakage).

**Independence caveat.** The same agent wrote both the engine and the expected fixture. Three things limit that risk:
- The fixture was written before any engine run on patient data, from the table you approved.
- Its decisive facts were checked against the PDFs (`verify:pdf`).
- The suite catches planted bugs.

A human spot-check of any case is still recommended before the demo.

## Mistakes found and corrected during the build (for the debrief)
1. **Page citations too narrow.** Explanations cited only a record's first page. Gideon's urgent request is on p.5 but was cited as p.4. Fixed: explanations now use each record's full `source_pages` list.
2. **Outbox hold/release logic (found while designing scenarios).**
   - The receiver hold state counted only dispatched messages, so an unsent hold update could be followed by a duplicate or missing release.
   - The first fix detected a release by matching a "RELEASE" string. That would misclassify a release sent while PA is still pending, because it carries a default hold reason.
   - Fixed with an explicit `hold_action: hold|release` in the payload, and by cancelling unsent holds when gates pass again.
3. **Fingerprint sort** relied on `localeCompare` over mixed values (a type error, and locale-dependent). Replaced with a deterministic byte-order sort.
4. **Queue ordering** within a priority used task creation time, not referral age (Farah age 1 sorted above Gideon age 8). Caught in the screenshot review; fixed to sort oldest first.
5. **Test tooling.** Playwright's bundled Chromium is unsupported on macOS 13, so tests run on installed Chrome (`channel: 'chrome'`). One e2e selector collided with Next.js's hidden route announcer (`role=alert`); it was narrowed to the app's error element.

## Acceptance checklist status (docs/09)
- [x] Ten packets staged; load individually or "Load remaining" via the same importer; no patient-specific inputs; duplicate load creates no duplicate.
- [x] The PDF viewer jumps to the cited combined-PDF page. Every PDF observation has a page. Corrections are disclosed and the original is preserved (DB triggers block update and delete).
- [x] All 15 rule IDs; exact four products; fixed date; inclusive boundaries. Tests cover: missing and conflicting IDs, distinct namespaces, stale/inactive/mismatched benefits, signed order vs consult, newest signed priority note, the QUAL-2 OR/missing branch, HMO-independent ECG, and repeat history.
- [x] All ten through the same engine and compared to independent expected results; no fixture decision leakage.
- [x] Detail and list views show priority, exact plan, procedure, PA requirement, evidence, next action/owner, separate identity/coverage, all holds and source references.
- [x] PRI-1 escalates immediately regardless of identity/coverage; PRI-2/PRI-4 create clinical tasks; PRI-3 goes through intake (D2/D7). Multiple simultaneous queues. Edits trigger re-evaluation, task changes and audit. Stale edits are rejected (HTTP 409).
- [x] No PA prep unless PA is required and identity, coverage and evidence all pass. No-PA bypasses only PA. Clearance and payer approval are separate, labeled simulated events by role, with audit.
- [x] Epic scenarios: PA first, non-PA first, no-PA, blocked, failure/retry, duplicate ACK. A pending-PA EHR receipt is never scheduling-eligible. Receiver output is visible; IT owns failures.
- [x] Dashboard shows actual demo counts separately from the baseline/aspiration cards; aging and all blockers are visible.
- [x] Local start/reset/test documented (README).
- [ ] **Not produced:** opening slides, discovery plan, pilot plan and demo rehearsal (docs/06 step 7, docs/11). These are separate deliverables outside this build.

## Known limitations and gaps
- **PDF viewer:** an iframe of the browser's built-in viewer with a `#page=N` fragment (works in Chrome). Each page's extracted text is shown alongside as a fallback.
- **Roles:** demo cookies, checked server-side; no authentication.
- **Fault injection state** is in memory and resets when the server restarts. The worker is a single in-process loop (single-process assumption).
- **Lexical classifications** of order timing ("urgent/expedit/next available/routine") and of extractor finding terms are deterministic and documented. An unrecognized term or phrase fails safe (PRI-4 or insufficient), never passes.
- **PDF page count** is checked structurally (`/Type /Page` objects), not by a full PDF parse; the SHA-256 match is the primary integrity check.
- **PA lifecycle:** there is no separate "submitted" PA status (the schema has none); the authorization task represents preparation and submission. Denial, or blockers after transmission, produce a hold update plus manual review, as docs/08 specifies for the MVP.
- **Out of scope:** Communications Coordinator outreach (optional), real Epic/payer interfaces, production security and monitoring.
- **No git repository** exists in this folder, so nothing was committed.

## Refinement pass: workflow, UX and role-based access (D8–D14)
Scope and decisions are in `docs/07`. No schema, adapter, rule-outcome or Epic outbox/receiver changes. One engine change (D9: PRI-3 is always `not_required`). One new audit action family (`queue.referral_added/removed/returned`) in the existing audit table.

| Command | Result |
|---|---|
| `npm run typecheck` | no errors |
| `npm test` | 6 files, 122 passed (baseline before this pass: 99) |
| `npm run test:e2e` | 7 passed |
| `npm run validate` | 10 packets, 0 field mismatches |
| `npm run verify:pdf` | 44 passed, 0 failed |

Tests changed on purpose: clinical identity verification and packet loading are now allowed; clearance on PRI-3 (Cora) is now rejected, and the "clearance never overrides criteria" check moved to Gideon (PRI-1). Browser tests were rewritten for the new screens. New tests are in `tests/integration/refinements.test.ts`.

**Added limitations:**
- A supplemental assessment note is treated as the newest signed note, so it can change priority (including lowering it) and QUAL-1. The form warns; only Clinical/IT can add one.
- A newly added order or history that disagrees with an existing signed record is evaluated as conflicting; a wrongly extracted value needs a correction.
- "Unassigned" means no task claimed in that queue; there is no assign-to-someone-else or release action.
- Timeline events recorded before this pass have no queue-change entries. Reset the demo database for a clean history.
- Forms cannot add a missing field to an existing extracted record unless the extractor emitted it (null values are emitted).

## Suggested demo path (actual fixtures)
Reset first: `npm run db:reset -- --yes`, then `npm run dev`.
1. **Intake coordinator.** Workqueues → Incoming Documents → Load remaining (queue empties) → overview counts.
2. **Tessa (01).** Intake & Exceptions shows one row with three tasks. Verify identity (accept a DOB, Confirm All). Resolve COV-1 with a benefits response. Show the Timeline.
3. **Elias (06).** HMO-1 task → Add resting ECG report (name the sender). Elias leaves Intake & Exceptions and PA becomes ready.
4. **Authorization specialist.** Elias → record simulated payer approval before clearance; scheduling stays held.
5. **Clinical user.** No Dashboard. Clinical Review → Elias → record clearance → scheduling eligible; show the All Referrals filter.
6. **Farah (07).** Urgent review beside open PA preparation. **Dalia (05).** No-PA clearance path.
7. **Exceptions.** Cora (QUAL-1) and Hana (REPEAT-1): task card explains why; no clearance on PRI-3.
8. **IT user.** Rule results, integration messages, integration log → "Fail next delivery" before a decision, then watch the retry.

## Workqueue optimization and scheduling readiness (D15–D18)
No schema, adapter, rule or gate changes. No new dependencies. No database reset required.

| Command | Result |
|---|---|
| `npm run typecheck` | no errors |
| `npm test` | 8 files, 139 passed (baseline before this pass: 122) |
| `npm run test:e2e` | 9 passed (Chrome) |
| `npm run validate` | 10 packets, 0 field mismatches |
| `npm run verify:pdf` | 44 passed, 0 failed |

**Defects found by the readiness review and fixed** (four of the new tests in `tests/integration/readiness.test.ts` failed before the fix):
1. An approval that went stale while other gates still passed sent nothing; the receiver kept `schedulingEligible=true`.
2. Re-approval after the auth-approved key had been used (after stale evidence, or a hold and release) sent no readiness update.
3. An unsent approval update could be re-released later with its old payload.

Also fixed: lists showed "identity conflict" after identity had been verified.

**Added limitations:**
- A failed message retried after a newer one can reach the receiver out of order; the mock has no sequence check.
- Sort, filters and scroll are kept per browser tab and restored only on return from a referral.
- With the preview open on a narrow screen, All Referrals scrolls horizontally.
- Incoming Documents has no preview sidebar (optional); "View document" opens the PDF.
- The Dashboard still says "scheduling-eligible" (Dashboard redesign is a separate iteration).
- Entries recorded before this pass still say blocked referrals were "added to Authorization & Readiness".
- Double-click behavior is verified in Chrome only.

## Simulated inbound Epic appointment events (D19)
**Approved schema change (2026-11-28):** four additive tables (`inbound_messages`, `appointments`, `appointment_events`, `readiness_history`). No existing table, rule, gate, outbox key, event type or permission changed. **Database reset required:** `npm run db:reset -- --yes`. Decisions and defaults are in docs/07 (D19); the message format and processing are in docs/08.

| Command | Result |
|---|---|
| `npm run typecheck` | no errors |
| `npm test` | 9 files, 152 passed (baseline before this pass: 139; the 139 existing tests are unchanged and pass) |
| `npm run test:e2e` | 10 passed (Chrome) |
| `npm run validate` | 10 packets, 0 field mismatches |
| `npm run verify:pdf` | 44 passed, 0 failed |

New tests are in `tests/integration/inbound.test.ts`, plus one browser test:
- **A (Ada):** appointment accepted while PA is pending; assessment, evaluations, tasks, holds, revision, evidence, decisions and outbox are unchanged; the event snapshot records PA_PENDING. Approval makes the referral ready and sends the existing `auth_approved` update; readiness history shows `became_ready`.
- **B (Dalia):** after clearance, `not_required` initial message; the appointment shows Scheduled · ready.
- **C:** with Dalia ready and scheduled, coverage is corrected to inactive. The appointment stays, readiness becomes blocked, COVERAGE_INACTIVE is visible, the existing `hold_update` (hold) is acknowledged, and readiness history shows `became_blocked`.
- **D:** reschedule keeps the original start and full history; cancellation keeps the explicit reason. No reason is ever inferred, even when PA was outstanding. A cancelled appointment rejects changes; a new booking is allowed.
- **E:**
  - Duplicate control ID replays the ACK and creates no appointment.
  - A different payload under the same control ID is flagged.
  - Unmatched order, MRN mismatch and malformed messages are rejected and retained.
  - Older events are not applied.
  - Audit rows carry role and simulated provenance.
  - Intake, Clinical and Authorization roles get 403.
  - The history tables are immutable.

**Test harness fix:** Playwright starts `webServer` before `globalSetup`, so the e2e reset deleted the database file under a running server. That server then kept the previous run's database, and with the new schema packet loading failed. The reset now runs in the `webServer` command before Next starts. This ordering problem predates D19; it showed up because of the schema change.

**Added limitations:**
- The operational simulation date is fixed per process, so every readiness and appointment event in a demo session has the same simulation date. Real timestamps give the order. Elapsed business days to readiness, and "within two business days of the appointment" for an event, cannot vary within one session.
- Appointment times are local wall-clock with no time zone.
- One active appointment per referral; no reinstatement of a cancelled appointment.
- An S13/S15 received before its S12 is rejected rather than buffered, so it must be resent.
- Ordering uses the source event timestamp per appointment; there is no cross-appointment sequence.
- Epic is not told when an appointment exists for a referral that loses readiness beyond the existing hold update. Appointment events do not trigger outbound messages.
- No appointment-status filter on the lists. The Dashboard is unchanged.

### Northpoint KPI findings (sources/03, docs/11) relevant to the Dashboard iteration
1. **Late readiness-related disruption** (baseline 48 of about 480 booked stress-echo appointments monthly, 10%; aspiration 5%) is defined as an appointment cancelled or rescheduled within two business days of the scheduled time because PA or required documents remain unresolved, counting the original booking once. The data now holds:
   - the event type, the start before the change and the event's simulation date (for the two-business-day window);
   - an explicit reason category (`authorization_unresolved` or `documents_unresolved`; never inferred);
   - the external appointment ID, so the reschedule chain of one original booking can be counted once.
2. **Administrative readiness time** (median 5 → 3 business days) runs from first order receipt to administrative readiness: identity resolved, coverage verified, required administrative evidence adequate, and PA approved when required. **Clinical clearance is excluded.** The app's Ready to Schedule also requires clinical clearance, so history keeps `admin_ready` and `scheduling_ready` separately. Orders still waiting must show their backlog age.
3. The definition covers PA and required documents only. A cancellation because clinical clearance was pending falls outside it; the reason categories have no clinical-clearance value, so such a change would be `provider_or_clinic` or `other`. Northpoint should confirm whether clinical-review delays count.
4. The 480 bookings and 600 orders are different populations; do not divide them. "Disruption" does not mean an unfilled slot or lost revenue; slot refill is not tracked. The ten synthetic patients give tiny counts; no rate or target should be computed from them.
5. **Keep two things separate:** an upcoming appointment with unresolved readiness (fact: appointment status plus current blockers, or the snapshot at the event) and a confirmed disruption attributed to readiness (only an explicit PA or documents reason category).

### Data available for the future Dashboard
- `appointments`: external ID, referral, status, current and original start, first scheduled (real time and simulation date), reschedule count, cancellation time and simulation date.
- `appointment_events`: one row per applied event, with sequence, type, start before/after, reason category and text as sent, source/real/simulation times, and a readiness snapshot (evaluation, scheduling and admin readiness, PA requirement and state, clearance, open scheduling blockers).
- `readiness_history`: initial, became_ready, became_blocked and state_changed rows, with both readiness flags, PA, clearance, blockers, trigger, and simulation and real times. This answers "when did it become ready" and "was a ready referral later blocked".
- `inbound_messages`: integration reliability (accepted, duplicate, rejected and out-of-order counts, ACK codes).
- Existing data: `referrals.received_at` (order receipt), `holds` (opened and closed), `decision_events`, `epic_events` and `epic_attempts` (outbound delivery).

### Demo path for inbound appointments
Reset first: `npm run db:reset -- --yes`, then `npm run dev` and load all packets.
1. **IT user → Integration Hub.** Ada (02) has already been sent with PA pending. Simulate "Scheduled" for 2026-10-08 10:30.
2. **Intake coordinator → All Referrals.** Ada shows "Scheduled · blockers outstanding" in red, in 7 days (5 business), PA pending, Ready to Schedule No. Open the preview and the workspace card. No raw messages are visible.
3. **Authorization specialist.** Record the simulated payer approval for Ada. The appointment becomes Scheduled · ready. As IT, show the `auth_approved` outbound update.
4. **Dalia (05).** Clinical clearance, then (IT) simulate an appointment; it shows Scheduled · ready.
5. **Regression.** Correct Dalia's benefits status to inactive. The appointment stays, readiness is blocked, a COVERAGE_INACTIVE blocker appears, and IT sees the outbound hold update.
6. **IT.**
   - Reschedule an appointment with an explicit reason category (for example "Patient request"), then cancel it. Show the history: the original time is kept, and a reason counts as readiness-related only when Epic sends "Authorization unresolved" or "Required documents unresolved".
   - Replay a message from the raw box (duplicate).
   - Edit ORC-3 (rejected, unmatched).
   - Send an S13 with an older EVN-2 override (out of order).

## KPI instrumentation and measurement services (D20)
**Approved schema change (2026-11-28):**
- new tables `sim_clock`, `sim_clock_changes`, `handling_segments`
- `readiness_history` gains `sim_at` and `admin_blockers_json`
- `appointment_events` gains `sim_at` and reason `unknown`

No rule, gate, queue routing, outbox key, event type or permission behavior changed. One capability was added: `clock.operate` (IT). **Database reset required:** `npm run db:reset -- --yes` (done on `var/northpoint.db` 2026-11-28). Decisions: docs/07 D20. Definitions, contracts, limitations and the Dashboard handoff: docs/13.

| Command | Result |
|---|---|
| `npm run typecheck` | no errors |
| `npm test` | 11 files, 182 passed. Baseline before this pass: 152, all unchanged and passing. New: 24 in `tests/integration/kpi.test.ts`, 6 in `tests/unit/calendar.test.ts` |
| `npm run test:e2e` | 11 passed (Chrome). New D20 test: IT advances the clock; the workspace tracker counts active time with input; manual external work is recorded; `/api/kpi` reports it; Clinical gets 403 |
| `npm run validate` | 10 packets, 0 field mismatches |
| `npm run verify:pdf` | 44 passed, 0 failed |

**All ten cases through the KPI services** (fresh database, all loaded, clock 2026-10-01 08:00, period 2026-10):
- **Readiness time:** n=1. Dalia, received 9/29, first administratively ready at load, 2 business days. Clinical clearance is still pending, so she is not Ready to Schedule and has no EHR message.
- **Backlog:** 9 orders, median age 3, oldest 8 (Tessa 9/21, Gideon 9/20). Distribution 0–1:2, 2–3:5, 6–10:2. Two exceed the threshold of 5. Blockers listed are administrative only; clinical holds are excluded.
- **Handling time:** 1 eligible order, 0 measured. Averages are unavailable; coverage is 0.
- **Disruptions:** 0 bookings, so the rate is unavailable.
- **Upcoming risk:** 0 appointments.

**Defects found by the new tests and fixed:**
1. A heartbeat could extend a session's zero-length "opened" marker across another session's credit, making one user's segment ranges overlap. Active milliseconds were not double counted, but range-based checks would see an overlap. Fix: a segment is extended only if it is the user's most recent one.
2. The test expectation was wrong, not the code. After PA approval, correcting coverage to inactive makes the approval stale, because payer decisions are bound to coverage evidence. PA returns to pending, so the appointment correctly becomes "at risk".

**Behavior changes to note (approved under D20-H and clarification 3):**
- Aging columns use the operational clock date, which is the same as before until IT advances it.
- EVN-2 is now Northpoint local occurrence time; ISO overrides with `Z` are converted.
- Reason labels now read "Patient-related" and "Provider or scheduling-related"; the stored codes are unchanged.

**Limitations:** see docs/13 §6.
- Handling time covers the workspace only.
- Input inside the PDF iframe isn't detected.
- Manual entries are self-reported.
- There are no visit-completion events.
- Wall-clock arithmetic ignores DST.
- The policy date does not age with the clock.
- The D19 limitation "simulation date fixed per process" no longer applies.

**Process note:** the demo database reset ran while a `next dev` server (port 3000) still had the old file open. That server must be restarted to use the new database.

## D21 — Operations Manager role and Workflow Dashboard
No schema change; no database reset.

| Check | Result |
|---|---|
| `npm test` | 192 passed (182 before) |
| `npm run test:e2e` | 13 passed (Chrome) |
| `npm run typecheck` | clean |
| `npm run validate` | 10 packets, 0 field mismatches |
| `npm run verify:pdf` | 44 passed, 0 failed |

Operational Performance Dashboard: placeholder only. Definitions, permissions and next-phase foundations: docs/14.

**Pre-existing defect found, NOT fixed (D20):** "Record external work" with a blank end time means "now". That overlaps the time just measured in the application, so the entry is rejected; whether it was accepted depended on a race between the heartbeat and the manual request. The D20 browser test failed the same way on the unmodified source (2 of 2 runs). The test now enters an end time one hour earlier. Workaround: enter an end time before the current visit. A fix would change the D20 handling convention or the form default and should be decided separately.

**Defects found and fixed during D21:** load-all accepted a role without `packet.load` when nothing was left to load; the source PDF route had no role check; notes had no role check.

## D22 — Clinical Dashboard access and task claim/release
No schema change; no database reset. `npm test` 196 passed, `npm run test:e2e` 14 passed, typecheck clean, `npm run validate` 0 field mismatches.

**Why authorization claiming seemed missing:** the Claim link existed but sat in the seventh column ("Owner"), and the Dashboard's "unclaimed" row opened All Referrals, which has no assignment column. There was no release at all.

**Defect fixed:** a claimed task that was blocked and then unblocked returned as `open` while still assigned, so no Claim button showed and the service allowed another user to claim over it.

## D23 — Operational Performance Dashboard
**Approved before implementation (2026-11-28):** additive `kpi_benchmarks` table with required database reset; complete-handling benchmarks are not compared with recorded time. **Database reset required:** `npm run db:reset -- --yes` (not run on `var/northpoint.db`; a dev server was running).

No rule, gate, queue, permission matrix, Epic behavior or KPI definition changed. New dependencies: none. Details: docs/15.

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm test` | 14 files, 217 passed (196 before; 21 new in `tests/integration/performance.test.ts`) |
| `npm run test:e2e` | 15 passed (Chrome); one new D23 test, one D21 test updated for the removed placeholder |
| `npm run validate` | 10 packets, 0 field mismatches |
| `npm run verify:pdf` | 44 passed, 0 failed |

**Found by screenshot review and fixed:** sticky table headers hid rows; a single provisional booking was shown as "Improved / Target achieved / 200% progress".

**Known gaps:** daily or weekly handling points exclude time recorded after the interval ends (D20 definition applied per interval); `GET /api/kpi` still returns patient names to the Operations manager; the manual demo script in docs/15 §9 has not been clicked through end to end by hand.
