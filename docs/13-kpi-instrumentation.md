# KPI instrumentation and measurement services (D20)

Approved 2026-11-28 (docs/07 D20). Source of truth for KPI definitions: `sources/03_Cardiology_Prospect_Profile.md`. This phase adds measurement only: no Dashboard pages, no new workqueues, no change to rules, gates, queue routing or Epic transmission.

## 1. Three time concepts
| Concept | Value | Used for |
|---|---|---|
| Policy evaluation date | Fixed `2026-10-01` (`config.asOfDate`) | Rules, payer windows, SC-CARD-1.1 only |
| Operational simulation time | Persisted `sim_clock` (Northpoint local wall-clock `YYYY-MM-DDTHH:MM`), default `2026-10-01T08:00`, forward-only, IT-controlled | Readiness event times, appointment proximity and event timing, aging, reporting periods |
| Real execution time | ISO UTC (`nowIso`) | Technical audit and ordering; **active handling time** |

- Advancing the clock never re-runs rules and never adds handling time.
- Backward moves are refused by the service and by a DB trigger. `npm run db:reset -- --yes` restarts the clock at `SIMULATION_DATE` (default `2026-10-01`, 08:00).
- IT controls: Integration Hub → "Operational simulation clock". The options are +1 hour, +1 business day, or advance to a target time. A reason is required; each change is audited and stored in `sim_clock_changes`.

## 2. Calendar and reporting conventions (D20-B)
- **Business days:** Monday–Friday. Holidays come from a configurable list (`BUSINESS_HOLIDAYS`, comma-separated ISO dates), empty by default.
- **Time zone:** Northpoint local, America/Detroit, wall-clock. Operational times carry no offset and are never mixed with UTC execution timestamps.
- **Elapsed business days from A to B:** the business days in [A, B).
  - Same day = 0. Sat→Mon = 0 (a weekend receipt starts Monday). Fri→Mon = 1.
  - Code: `src/lib/calendar.ts` `businessDaysBetween`.
- **Reporting period:** calendar month `YYYY-MM` in local time by default, or a custom inclusive `start..end`.
- **"As of":** an operational time at or before the clock. Historical queries replay `readiness_history` and the appointment events up to that time.

## 3. KPI definitions

### 3.1 Administrative readiness time
- **Administrative readiness (Northpoint):**
  - identity verified
  - coverage verified
  - required administrative evidence adequate (D20-A: every applicable criterion supported, as in the existing engine gate, including no-PA plans)
  - PA approved, or not required
- Clinical clearance is excluded.
- Administrative readiness is independent of Ready to Schedule (scheduling eligibility). It never grants scheduling eligibility, never overrides a clinical hold and never changes Epic transmission.
- **Receipt:** the source `referral.received_date` (`referrals.received_at`), not the import or clock time.
- **Cohort:** orders whose **first** administrative readiness falls in the period, whenever they were received. Each order is counted once.
- **Metric:** median business days from receipt to first readiness, the number of orders included, and the orders excluded (for example, no receipt date).
- **Regressions:** loss and restoration of readiness are counted separately (events and orders). They never re-enter the cohort.
- The median aspiration is not an individual-order SLA.

### 3.2 Administrative backlog
- **Definition:** every received order that is **not** administratively ready at the as-of time. This includes:
  - packets not yet processed
  - orders never ready
  - orders that lost readiness
- **Age:** business days from receipt to the as-of operational date.
- **Reported:**
  - count
  - median and oldest age
  - distribution, with configurable bucket edges (default 0–1, 2–3, 4–5, 6–10, 11+)
  - orders exceeding a **comparison threshold**, which is a parameter (API `backlogThreshold`, default `KPI_BACKLOG_THRESHOLD_DAYS` = 5) and not an SLA
  - administrative blockers per order
- Reported independently of completed-order readiness time.

### 3.3 Active administrative handling time
- **Cohort:** the same cohort as 3.1 (orders first reaching administrative readiness in the period).
- **Time counted:** time recorded for the order up to the period end (or the as-of date if earlier).
- **Two measures, always labeled separately:**
  - **Measured application handling time:** automatically measured active time in the referral workspace only.
  - **Total recorded administrative handling time:** application time **plus** manually recorded external work (payer portal, telephone, fax). Automatic and manual minutes are reported separately.
- **Included:** administrative work by any role, including clinical or IT users who set the work type to "Administrative work".
- **Excluded:**
  - clinical review and IT troubleshooting (reported separately as excluded minutes)
  - automated processing (imports, rules, outbox)
  - idle or hidden-tab time
  - elapsed waiting
  - elapsed time between audit events, which is never used as a substitute
- **Reported for each measure:** total minutes, average per measured order, measured orders, eligible orders and coverage.
  - An order is measured if it has at least one administrative segment. A 0-second segment (workspace opened, no active time) counts as measured at 0 minutes, which keeps it distinct from an unmeasured order.
  - Unmeasured orders are excluded from averages and show up as reduced coverage. They are never treated as zero.

**Tracking mechanics (D20-F):**
- The browser counts time only while the tab is visible and focused and there has been input within `HANDLING_IDLE_SECONDS` (default 60).
- It sends a heartbeat every 15 s, plus a `sendBeacon` flush when the tab is hidden or the user leaves the workspace.
- The server caps each credit at 30 s, at the real time since the session's last credit, and at the end of the same user's previous credit. A user's credited intervals therefore never overlap.
- A manual entry that overlaps any recorded interval of the same user is rejected.
- Manual entries are immutable and audited.
- Work type defaults by role:

| Role | Default work type | Can switch to |
|---|---|---|
| Intake coordinator, Authorization specialist | administrative | — |
| Clinical user | clinical | administrative |
| IT user | IT | administrative, clinical |

The IT-only Rule results and Integration messages tabs always count as IT work.

### 3.4 Late readiness-related disruptions
- **Qualifying event:** a rescheduling or cancellation (`appointment_events`) that meets all three conditions:
  - its source reason is **explicitly** `authorization_unresolved` or `documents_unresolved`
  - its **source occurrence time** (EVN-2) is no later than the affected scheduled start
  - it falls within 2 business days of that start: `businessDaysBetween(occurrence, affectedStart) ≤ 2`
- **Affected start:** the previous start for a reschedule; the cancelled start for a cancellation.
- **Reason sources:** nothing is inferred from readiness. A non-readiness reason never counts, even when PA or documents are also outstanding.
- **Booking cohort (D20-D):** bookings (external appointment IDs) whose **original** scheduled date falls in the period, including cancelled ones.
- **Rate:** qualifying bookings ÷ cohort bookings. The numerator is a subset of the denominator, and each booking counts once however many qualifying events it has. The rate is unavailable when there are no bookings.
- **Provisional:** a cohort is provisional while the period has not ended or any booking in it still has a future start.
- **Data-quality flags:**
  - `occurrence_after_receipt`
  - `reason_without_matching_blocker` (the readiness snapshot at the event shows no matching PA or documentation blocker; the event still counts on its explicit reason)
- **Reason breakdown categories:**

| Category | Meaning |
|---|---|
| `authorization_unresolved` | PA unresolved |
| `documents_unresolved` | Required documentation unresolved |
| `patient_request` | Patient-related |
| `provider_or_clinic` | Provider or scheduling-related |
| `other` | Other |
| `unknown` | Stated as unknown by the source |
| `not_stated` | No category sent |

- Bookings are never divided by orders.
- The full history is kept (raw messages, both start times, occurrence and receipt times, reasons, readiness snapshot), so the cohort convention can be changed later.

### 3.5 Upcoming appointment risk (leading indicator)
- **Scope:** active (not cancelled) appointments whose start is at or after the operational time. Current state only.
- **At risk:** within 2 business days of the start **and** either:
  - required PA unresolved (`PA_PENDING` or `PA_DENIED`), or
  - required documentation unresolved (`EVIDENCE_INSUFFICIENT:*`)
- **Reported:**
  - upcoming
  - within window
  - at risk
  - pending PA and unresolved documentation (within the window and across all upcoming appointments)
  - days until the appointment (calendar and business)
  - risk blockers
- **Broader scheduling blockers** are reported separately and do not make an appointment "at risk":
  - clinical clearance
  - identity, coverage, plan
  - criteria not met
- Distinct from confirmed disruptions. An appointment message never changes readiness gates.

## 4. Services and data contracts
| Service | Location | Returns |
|---|---|---|
| `simNow(db)`, `simToday(db)`, `advanceClock(db, {to\|minutes\|businessDays, reason}, actor)`, `clockHistory(db)` | `src/server/services/sim-clock.ts` | Operational clock |
| `administrativeReadiness(db, id)`, `schedulingReadiness(db, id)` | `src/server/services/readiness.ts` | Current state, blockers, first achieved, ready since, transitions |
| `deriveTransitions(rows)`, `historyRows(db, id?)` | same | Achieved, lost and restored transitions (administrative and scheduling) |
| `recordHeartbeat`, `recordManualHandling`, `handlingForReferral`, `totalsOf` | `src/server/services/handling.ts` | Handling time |
| `kpiContext(db, {period, asOf, calendar})` | `src/server/kpi.ts` | Validated context (asOf ≤ clock) |
| `readinessTimeKpi`, `backlogKpi(ctx, {thresholdBusinessDays, bucketEdges})`, `handlingKpi`, `disruptionKpi(ctx, {windowBusinessDays})`, `upcomingRiskKpi`, `assessDisruptionEvent` | same | Individual KPIs with referral-level detail |
| `kpiReport(db, opts)` | same | Everything above plus time metadata; contract `northpoint-kpi/D20-v1` |
| Blocker classification | `src/lib/blockers.ts` | Administrative, clinical, PA and documentation classes |
| Calendar | `src/lib/calendar.ts` | Business days, periods, local time, median |

**Unavailable versus zero.** Any value that can be undefined is a `Metric`:
- `{ available: true, value }`, or
- `{ available: false, value: null, reason }`.

Counts (backlog count, bookings, eligible orders) are plain numbers, because zero is a real count. Medians, averages, rates and coverage become unavailable when their population is empty.

**HTTP (read-only; Operations manager and IT since D21; non-technical roles get the analytics projection, docs/14 §3):**
```
GET /api/kpi?period=YYYY-MM | start=YYYY-MM-DD&end=YYYY-MM-DD
           &asOf=YYYY-MM-DDTHH:MM &backlogThreshold=N &backlogBuckets=0,2,4,6,11
```
- `POST /api/sim-clock` (IT only)
- `POST /api/referrals/:id/handling` (heartbeat)
- `POST /api/referrals/:id/handling/manual`

## 5. Data
New and changed persistence (additive; database reset required):
- `sim_clock`
- `sim_clock_changes`
- `handling_segments`
- `readiness_history.sim_at`, `readiness_history.admin_blockers_json`
- `appointment_events.sim_at`, and the `unknown` reason value

`appointment_events.source_event_at` (EVN-2) is now the source occurrence time in Northpoint local time. See docs/03 and docs/08.

## 6. Measurement limitations
- **Synthetic data.** Ten synthetic orders produce tiny cohorts. Nothing here measures Northpoint performance, and no figures were generated to show targets being met.
- **Workspace scope.** Handling time covers the referral workspace only. Time spent on queue lists, Incoming Documents and the preview sidebar isn't attributed to an order.
- **PDF viewer.** Mouse movement inside the PDF viewer iframe isn't seen by the page. Reading only the PDF for longer than the idle threshold pauses tracking.
- **Same-user time.** Two users' time on the same order is additive (multiple staff). One user in two tabs is credited once.
- **Manual entries** depend on staff reporting them and can't be checked against external systems. They can't be edited; ask IT to record a correcting note.
- **Appointments.**
  - The mock has no visit-completion events.
  - An active appointment whose start has passed is reported as `startPassedStillActive`.
  - Slot refill and revenue are not tracked.
- **Time zone.** Wall-clock arithmetic ignores DST shifts (no demo date spans a DST change before 2026-11-01).
- **Clock granularity.** All events at one clock reading share an operational time, so ordering within it uses real timestamps.
- **Policy date.** It stays at 2026-10-01 however far the clock advances, so coverage and evidence windows don't age.

## 7. Handoff for the Dashboard sessions
Implemented in D23 (docs/15). The notes below are the contract the Dashboard follows.

- Call `kpiReport` (server component) or `GET /api/kpi`. Expose the period, `asOf` and `backlogThreshold` as user settings. Configurable baselines and targets belong to the Dashboard phase; none are built in here.
- Always display `available:false` as "—" with its `reason`, never as 0.
- Show coverage beside every handling-time average. Label the two handling measures exactly as `label` gives them.
- Show `provisional` on disruption rates, and keep bookings and orders as separate populations.
- Upcoming risk is a live list: show `riskBlockers` separately from `schedulingBlockers`.
- Show the operational time (`time.operationalNow`) and the policy date (`time.policyEvaluationDate`) as separate labeled values.
- **Manual validation steps** (after reset and loading all packets):
  1. `GET /api/kpi?period=2026-10`: readiness n=1 (Dalia, 2 days); backlog 9, median 3, oldest 8.
  2. Open Dalia as intake. The tracker counts while you move the mouse, then record 5 min of external work. The KPI shows manual 5 min and application time above 0.
  3. As IT, advance 1 business day; backlog ages increase by one.
  4. Simulate an appointment for Ada (02) 3 business days out, advance 1 business day: `upcomingAppointmentRisk.atRisk`=1.
  5. Cancel it with "Authorization unresolved": `lateDisruptions` qualifying=1, rate 1 (provisional).
  6. Approve Ada's PA (authorization specialist): Ada enters the readiness cohort with her September receipt date.
