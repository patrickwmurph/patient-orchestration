# Workqueues and UI
Dashboard plus five list views. Incoming Documents = staged packet inventory with Load, status/error, PDF preview. All Referrals = every loaded referral. Other queues query open tasks, allowing overlap. No manually assigned queue in fixture. PRI-1/2/4 always generate clinical task (urgent/expedited/clarify); PRI-3 follows standard intake rules, not automatic clearance. Intake task for identity/coverage/unknown plan or document retrieval; clinical task for interpretation/criteria failure or unresolved clearance; auth task for confirmed required PA preparation/submission/decision, show blockers and retain after early Epic receipt. Do not create PA submission task as actionable until gates pass. Routine review task if receiving-clinic clearance needed. Assign default role even if user unassigned. Show all holds, not just first. Urgent notification recorded immediately in mock, regardless of coverage/identity.
Queue columns: patient display (conflict badge and candidates), packet/referral ID, exact plan, requested procedure, priority, identity, coverage, PA requirement/status, evidence assessment, next action, owner, age, Epic status. Tailor emphasis by queue. Filters, search, sort priority then age. All referrals accessible on demand.
Detail: split PDF (jump to combined PDF page) and editable evidence, rule results, holds, tasks, timeline, integration messages. Show raw and effective values; allow correction with reason and role, validation, save and immediate reevaluation; append correction and audit, never modify PDF. For identity conflict require explicit human verification referencing all conflicting evidence and accepted values; correction alone is not automatic winner. Missing clinical evidence may be added only as explicitly labeled supplemental mock evidence with actor/time/reason, not attributed to PDF. Do not fabricate signed reports or approval. Separate clinical clearance and payer decision buttons, labeled simulated, audit and reevaluate. Clinical review decisions by clinical role; payer decisions recorded by auth role. Task completion alone cannot clear a gate. Reopen if evidence changes. UI shows what changed after save, current queue membership and message status; failure leaves previous committed state intact.
Dashboard: actual demo counts by priority, holds, queue and aging (overlap disclosed), PA pending, Epic ACK/failures; baseline/aspiration cards clearly separate from measured mock outcomes. IT integration log reachable from dashboard/detail, not sixth operational queue.

**V3 build note (approved D2/D7):**
- **Queues:** Intake & Exceptions (`intake`), Clinical Review (`clinical`), Authorization & Readiness (`authorization`).
- **Clinical Review** receives only PRI-1/2/4 clearance reviews.
- **Intake & Exceptions** receives identity, coverage and plan verification, missing-evidence retrieval (`evidence-request:<rule>`), and criteria-not-met exceptions (`criteria-exception:<rule>`) for every priority.
- **Authorization & Readiness** holds `pa-request` (blocked, listing its blockers, until PA prep gates pass) and `pa-denied-review`.

**Refinement note (D8–D14, supersedes the layout described above where they differ):**
- Primary navigation is Dashboard (hidden from the Clinical user) and Workqueues. The overview lists the five workqueues with purpose, owner, active/urgent/expedited/unassigned referrals and oldest age; unsupported statistics show "—".
- Task queues show one row per referral with its open tasks grouped; counts are unique referrals.
- Incoming Documents lists only unprocessed or failed packets; processed ones are in a collapsed history.
- Referral detail leads with task cards (issue, why, documented values, what is needed, source pages, owner, resolution actions). Tabs: Tasks, Evidence, Add evidence, Decisions & notes, Timeline; Rule results and Integration messages for IT only.
- Timeline entries are plain-language descriptions generated from audit events, including queue removal/return; raw audit JSON is IT only.
- Scheduling eligibility is a filter on All Referrals, not a queue (D11).

**Workqueue optimization (D15–D18, supersedes the layout described above where it differs):**
- Authorization & Readiness lists only actionable authorization work: PA required, identity and coverage verified, all applicable criteria supported, and a PA request or denied-PA review outstanding. Clinical clearance is not a prerequisite. A blocked PA request remains a task on the referral (visible in All Referrals, the preview and the detail view) but does not put the referral in the queue.
- Overview rows are clickable and show name, short purpose, owner, active, urgent, expedited, unassigned and oldest age, with explanations in tooltips. No KPI cards.
- Columns by queue. Incoming: document/packet, received, age, processing status, processing action (file names and hashes are IT-only details). All Referrals: patient and referral ID, priority, procedure, payer/plan, workflow status, blockers, next action and owner, age, authorization, Ready to Schedule, EHR transmission. Intake: patient, priority, procedure, issues and count, payer/plan, owner, age. Clinical: patient, priority, procedure, reason, clearance, other blockers, owner, age. Authorization: patient, priority, procedure, payer/plan, authorization status, next action, owner, age.
- Single click (or Enter) previews in a sidebar; double click, "Open Referral" or a second Enter opens the referral. The preview triages only; resolution stays in the referral workspace.
- Column headers sort (first click ascending, then reversed; priority by urgency; stable over the default order). Sort, filters, selection and scroll are restored on return from a referral.
- "Ready to Schedule" is the label for scheduling eligibility: a column and filter, never a queue.

See docs/07 for all approved decisions and defaults.

**Inbound appointments (D19):**
- An "Epic appointment" column (sortable by current start; unscheduled and cancelled sort last) appears in All Referrals, Intake & Exceptions, Clinical Review and Authorization & Readiness, and in the preview sidebar.
- Statuses: Not yet scheduled · Scheduled · ready · Scheduled · blockers outstanding · Rescheduled · ready/blockers outstanding · Cancelled. Days until the appointment are calendar days (with business days) from the operational simulation date. Rows with an appointment and outstanding blockers are shown in red with the blocker count. No SLA or risk threshold is applied.
- The referral workspace has an "Epic appointment (simulated)" card: status, date and time, original time, days until, Ready to Schedule, outstanding blockers, and the appointment history with reasons as sent and readiness at each event. The Timeline lists appointment events in plain language.
- Raw messages, ACKs and processing errors are IT-only (Integration Hub and the Integration messages tab).
- No Ready to Schedule or appointment-management workqueue. The Dashboard is unchanged.

**Dashboards and roles (D21, supersedes the Dashboard descriptions above):**
- Workflow Dashboard (`/`) for intake, authorization and IT; Operational Performance Dashboard placeholder (`/performance`) for the Operations manager and IT. See docs/14.
- Prospect baseline/aspiration cards are on `/performance`; the Workflow Dashboard has no targets. Epic message statistics are in the Integration Hub.
- The Workqueues page is navigation: name, purpose, owner, active, urgent.

**Assignment and clinical access (D22):** the Clinical user also has the Workflow Dashboard. Task queues show "Assigned to" after Priority with Claim and Release; see docs/14.

**KPI instrumentation (D20):**
- The header shows the operational simulation time; aging, days-until and the appointment start check use it. Dashboard layout unchanged (its aging caption names the operational date).
- The referral workspace shows an "Active handling time" card: counting/paused state, this visit's active time, work-type selector (clinical and IT users), this order's recorded totals, and a form to record external administrative work (payer portal, phone, fax). Rule results / Integration messages tabs count as IT work.
- Integration Hub (IT) has the operational clock control (+1 hour, +1 business day, advance to; reason required; history).
- KPI results are available from `GET /api/kpi` for Dashboard roles; no new pages or queues (docs/13).

**Operational Performance Dashboard (D23, replaces the D21 placeholder):** three primary KPI cards, trends, upcoming appointment risk, workload and bottlenecks, and projected impact, all read-only, with benchmark settings at `/performance/settings`. The prospect baseline/aspiration cards are gone; those figures are loaded only by an explicit, labeled action. See docs/15.
