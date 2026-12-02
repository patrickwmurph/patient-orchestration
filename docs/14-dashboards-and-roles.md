# Dashboards, Operations Manager and navigation foundations (D21)

## 1. Roles and navigation
Simulated roles only (cookie `npw_role`, default intake). The matrix lives in `src/lib/permissions.ts` and is enforced by pages, APIs and services.

| Role | Navigation | Landing |
|---|---|---|
| Intake coordinator | Workflow Dashboard, Workqueues | `/` |
| Authorization specialist | Workflow Dashboard, Workqueues | `/` |
| Clinical user | Workflow Dashboard, Workqueues | `/` |
| Operations manager | Operational Performance Dashboard | `/performance` |
| IT user | both dashboards, Workqueues, Integration Hub | `/` |

| Capability | intake | clinical | auth | ops | it | Enforced at |
|---|---|---|---|---|---|---|
| `view.workflowDashboard` | yes | yes | yes | no | yes | `/` |
| `view.performanceDashboard` | no | no | no | yes | yes | `/performance`, `GET /api/kpi` |
| `configure.performance` | no | no | no | yes | yes | `/performance/settings`, `POST /api/performance/benchmarks`, benchmark services (D23) |
| `view.operations` | yes | yes | yes | no | yes | `/queues`, `/queues/*`, `/referrals`, `/referrals/*`, `/incoming`, `workbenchView`, source PDF route |
| `referral.write` | yes | yes | yes | no | yes | notes and handling-time services |

Existing capabilities (decisions, identity, packet load, corrections, supplements, claims, Epic operation, clock, technical data) are unchanged for the earlier roles; the Operations manager has none of them. A page the role may not open redirects to its landing page; APIs return 403.

## 2. Workflow Dashboard (`/`)
Current operational state only: no targets, baselines, history or ROI. Read model: `src/server/workflow-dashboard.ts`. Buckets and drilldown tags: `src/lib/focus.ts`.

| Figure | Definition |
|---|---|
| Referrals with actionable work | Unique referrals with at least one open or claimed task |
| Waiting, nothing actionable | Outstanding holds or tasks, none actionable |
| Urgent clinical reviews | Urgent referrals with an actionable Clinical Review task |
| Actionable for authorization | Authorization & Readiness queue membership (includes denied review) |
| Appointments at risk | `upcomingRiskKpi().atRisk` (docs/13 §3.5), unchanged |
| Unassigned (secondary line) | Actionable referrals with no actionable task claimed |
| Workqueue table | `queueOverview` (unchanged). "Unassigned" = no task claimed in that queue |
| Authorization | One bucket per referral: ready to prepare / awaiting payer decision; required but blocked upstream; denied; approved; not required; requirement unknown |
| Readiness and EHR | Four independent counts: `administrativeReadiness`, `schedulingReadiness`, acknowledged initial message, non-cancelled appointment |
| Open exceptions | Unique referrals and open holds per category; a referral can be in several |
| Priority | All referrals per priority, and those with an actionable clinical review |
| Appointment risk table | At-risk appointments; other upcoming appointments with scheduling blockers are listed separately and not counted |
| Outstanding work | Unresolved referrals by default, priority then age; age = business days to the operational date |

"Ready to prepare" and "awaiting payer decision" are one bucket because the application records no PA submission (user decision, D21). It is split by claimed and unclaimed; a claim does not mean submitted.

Drilldowns go to `/referrals?focus=<tag>`, `/referrals?priority=`, `/queues/<queue>?priority=|assignment=` or the referral workspace. Every role that can see this dashboard may open all of them.

### Task assignment
Assignment is per task; a referral is still one row per queue. Claim and release are on the three task queues ("Assigned to" column) and in the preview sidebar; the referral workspace only shows the assignee.

| Queue | May claim | May release |
|---|---|---|
| Intake & Exceptions | intake, clinical, auth, IT | own claim (IT: any) |
| Clinical Review | clinical, IT | own claim (IT: any) |
| Authorization & Readiness | intake, auth, IT | own claim (IT: any) |

Services: `claimTask` / `releaseTask` (`POST /api/tasks/:id/claim|release`), audited as `task.claimed` / `task.released`. Assignment never changes evaluation, holds, authorization, readiness or Epic events. A claim is kept while its task is blocked and returns as claimed when it is unblocked.

## 3. Operational Performance Dashboard
Built in D23: docs/15. The Operations manager still has no operational or technical capability; the only writes are benchmark settings.

## 4. Limits
- Not production authentication: anyone can switch roles with the selector.
- Counts are computed on each page load; there is no auto-refresh.
- No PA submission event, visit completion or SLA threshold.
