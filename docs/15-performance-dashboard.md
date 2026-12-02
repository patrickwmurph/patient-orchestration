# Operational Performance Dashboard (D23)

A read-only leadership view at `/performance`, with benchmark settings at `/performance/settings`. KPI definitions are unchanged and remain in docs/13. All data is synthetic.

## 1. Access
| Role | Dashboard, drilldowns, settings | Operational screens | Landing |
|---|---|---|---|
| Operations manager | yes | no | `/performance` |
| IT user | yes | yes | `/` |
| Intake, Clinical, Authorization | no (redirected; API 403) | yes | `/` |

No capability was added or changed: `view.performanceDashboard` and `configure.performance` (D21) are now both in use. Drilldowns are expandable tables on the page. They have no links into referrals or queues and no actions. Records are identified by packet reference, without patient names.

## 2. Page structure
| Section | Time basis | Content |
|---|---|---|
| Primary business measures | Reporting period | Three KPI cards and the records behind them |
| Historical trends | Reporting period | One chart per KPI with a table of values |
| Upcoming appointment readiness risk | Current | Counts and a sortable read-only appointment table |
| Operational workload and bottlenecks | Current (activity table: period) | Workload, queue load, obstacles, authorization flow, clinical workload, recorded time by activity, backlog aging |
| Projected operational impact | Scenario | Calculator |
| Data quality and measurement notes | — | Eligible records, coverage, unavailable measures, conventions |

## 3. KPI sources
| Shown | Service | Notes |
|---|---|---|
| Administrative readiness time | `readinessTimeKpi` | Median business days, receipt to first administrative readiness; clinical clearance excluded |
| Active administrative handling time | `handlingKpi` | Headline: total recorded average. Application-only average shown beside it. Coverage = measured ÷ eligible |
| Late disruption rate | `disruptionKpi` | Qualifying bookings ÷ booking cohort by original date; provisional flag |
| Upcoming risk | `upcomingRiskKpi` | Current only; never counted as disruption |
| Backlog aging | `backlogKpi` | Dashboard passes buckets 0–1, 2–3, 4–5, 6+; threshold from the "Aging threshold" control (default 5, not saved, not an SLA). `GET /api/kpi` defaults are unchanged |
| Workload, exceptions, authorization states | `workflowDashboard`, `queueRows` | Same figures as the Workflow Dashboard |
| Recorded time by activity | `server/performance.ts` | Sum of administrative `handling_segments` in the period by recorded activity, across all orders. A breakdown only, not a KPI |

Read model: `src/server/performance.ts`. It calls `kpiReport` through `analyticsProjection` and writes nothing.

## 4. Reporting and cohort conventions
- Periods: current month (default), previous month, current calendar quarter, custom range (up to three years; it cannot start after the operational date). All use the operational simulation date. The policy date stays 2026-10-01.
- An invalid range shows an error and falls back to the current month.
- Trend aggregation: daily up to 14 days (weekends omitted), weekly from Monday up to 92 days, otherwise monthly. Intervals that start after the operational date are not plotted.
- Each trend point applies the KPI definition to that interval alone, so points need not average to the period value. In particular, a handling point counts only time recorded by the end of its interval, so work done later is in the period card but not in that point.
- Unmeasured intervals are left empty: no zero and no connecting line. Hollow points are incomplete or provisional.
- Fewer than 30 records is labeled a small sample (a display convention, not a statistical test).
- Location and procedure filters are not offered: the data does not support a reliable classification.

## 5. Baselines and targets
- Stored per KPI in `kpi_benchmarks`, one immutable version per save, each with an `audit_events` row (previous and new values, actor, notes). Role, operational time and real time are kept on the version.
- Fields: baseline, target, method, source, measurement period, sample size, calculation snapshot, handling scope, effective date, notes. Rates are stored as proportions.
- **Version in use:** the latest effective date on or before the operational date, then the latest saved. It applies to every reporting period viewed, including past ones, and to trend reference lines.
- **Methods:**
  - *Manual:* value and source required; period optional.
  - *Historical:* calculated on the server by the KPI service for a completed period. Refused when unavailable, when the period has not ended, or when a disruption cohort is still provisional. Sample size and definition are saved.
  - *Keep:* carries the baseline in use forward when only the target changes.
  - *Illustrative:* the explicit "Populate illustrative Northpoint Prospect Profile assumptions" button (5→3 days, 18→12 minutes complete handling, 10%→5%). Nothing is populated automatically.
- A blank value means not configured. Zero is a real value.
- Settings never alter measurements.

### Comparison rules (all lower is better)
- Absolute change = current − baseline. Rates show percentage points and, separately, relative change. A zero baseline has no relative change.
- Target achieved = current ≤ target. Progress = (baseline − current) ÷ (baseline − target), only when the target is below the baseline.
- **Handling scope (D23-A):** "complete handling" benchmarks are not compared. "Total recorded" compares with total recorded; "application only" compares with the application average (the headline stays total recorded, and the card says which is compared).
- Small samples get neutral wording ("Lower than baseline"), not "Improved". Provisional disruption cohorts show values and change but no verdict or progress.

## 6. Projected operational impact
Scenario values stay in the browser and are never saved. Handling and disruption fields default to the configured benchmarks; volumes are always entered by the user or filled by the labeled illustrative button.

| Output | Calculation |
|---|---|
| Gross time released (monthly; ×12 annual) | orders × (baseline − projected minutes) ÷ 60 |
| Potential disruptions avoided (monthly; ×12) | bookings × (baseline − projected rate) |
| Capacity illustration | floor(orders × baseline minutes ÷ projected minutes) |

Negative results are labeled as additional time or additional disruptions. Blank inputs give "—". Check values: 600 orders, 18→12 min = 60 hours/month; 480 bookings, 10%→5% = 24 appointments/month. No staffing, revenue or ROI figure is calculated.

## 7. Database reset
D23 adds one table: `npm run db:reset -- --yes` (deletes loaded demo data), then reload packets. Restart any running dev server afterwards. Older databases show a setup error.

## 8. Limitations
- Ten synthetic orders: no value here is Northpoint performance or evidence of change.
- Handling time covers the referral workspace plus manually entered external work; it is not complete handling time (docs/13 §6).
- No PA submission event, so "ready to prepare" and "awaiting payer decision" are one count.
- Readiness history starts at the initial operational date, so a past period before it has no data.
- `GET /api/kpi` (unchanged) still returns patient names to the Operations manager, although the page does not show them.
- Not production authentication. Pages do not auto-refresh.

## 9. Manual demonstration
1. `npm run db:reset -- --yes`, `npm run dev`. As Intake, process all packets.
2. As **Operations manager**: no benchmarks configured; readiness 2 business days (n=1); handling and disruption unavailable; backlog 9, median 3, oldest 8, 2 over the threshold of 5.
3. **Configure baselines and targets** → populate the illustrative assumptions. Return: readiness shows "Lower than baseline · small sample"; handling shows "Not directly comparable".
4. As Intake, open Dalia (packet-05) and record external work (enter an end time earlier than the current visit). As Operations manager, check handling time and coverage.
5. As **IT**: Integration Hub → simulate an appointment for Ada (packet-02) on 2026-10-06; advance 1 business day. The dashboard shows 1 appointment at risk and no confirmed disruption.
6. As IT, cancel it with "Authorization unresolved". Risk clears; the disruption rate shows 1 of 1, provisional.
7. In the calculator, choose the illustrative assumptions (60 hours, 24 appointments); raise projected minutes to 24 to show the deterioration wording.
8. As IT, advance the clock to 2026-11-02. In settings, calculate a historical readiness baseline for 2026-10-01 to 2026-10-31 (2 business days, n=1). On the dashboard, choose "Previous month".
