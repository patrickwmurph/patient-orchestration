/**
 * Workflow Dashboard read model (D21): current operational workload only. Every figure comes from
 * existing services (queue membership, readiness services, upcoming-risk KPI); nothing here
 * decides a gate or redefines a KPI. No technical or integration payload data is returned.
 */
import type { DB } from './db';
import { incomingPackets, queueOverview } from './queries';
import { queueRows } from './queue-view';
import { upcomingRiskKpi } from './kpi';
import { ISSUE_LABEL, PA_BUCKET_LABEL, STAGE_LABEL, issueCategory, type IssueCategory, type PaBucket } from '../lib/focus';
import { PRIORITY_LABEL, ROLE_OWNER, holdLabel } from '../lib/labels';
import { isQueueWork } from '../lib/queues';
import type { ReferralRowView, TaskView } from '../lib/queue-types';

export interface OutstandingRow {
  id: string; patient: string; fixtureKey: string; procedure: string; priority: string; priorityRank: number; age: number | null;
  holds: number; primaryBlocker: string | null; nextAction: string; owner: string; assignment: string; appointmentStart: string | null; resolved: boolean;
}

export interface AppointmentRiskRow {
  referralId: string; patient: string; fixtureKey: string; procedure: string; start: string; calendarDays: number; businessDays: number;
  blockers: string[]; owner: string; nextAction: string; moreActions: number;
}

const actionable = (r: ReferralRowView) => r.tasks.filter(isQueueWork);

function assignment(r: ReferralRowView): string {
  const tasks = actionable(r);
  if (!tasks.length) return 'No actionable task';
  const claimed = tasks.filter((t) => t.assignedTo);
  if (!claimed.length) return 'Unassigned';
  return `${[...new Set(claimed.map((t) => t.assignedTo))].join(', ')}${claimed.length < tasks.length ? ` (${claimed.length} of ${tasks.length})` : ''}`;
}

/** The blocker the shown next action works on, so the two columns describe the same issue. */
function primaryBlocker(r: ReferralRowView): string | null {
  const task = actionable(r)[0];
  const [, kind, rule] = task?.key.split(':') ?? [];
  const prefix: Record<string, string> = {
    'clinical-review': 'CLINICAL_', 'identity-verification': 'IDENTITY_', 'coverage-verification': 'COVERAGE_', 'plan-verification': 'PLAN_UNKNOWN',
    'evidence-request': `EVIDENCE_INSUFFICIENT:${rule}`, 'criteria-exception': `CRITERIA_NOT_MET:${rule}`, 'pa-request': 'PA_', 'pa-denied-review': 'PA_',
  };
  const match = prefix[kind] ? r.blockers.find((b) => b.code.startsWith(prefix[kind])) : undefined;
  return (match ?? r.blockers[0])?.label ?? null;
}

/** Actionable tasks that work on the given blockers; falls back to upstream work, then anything. */
function tasksFor(r: ReferralRowView, codes: string[]): TaskView[] {
  const tasks = actionable(r);
  const rules = codes.filter((c) => c.startsWith('EVIDENCE_INSUFFICIENT:')).map((c) => c.split(':')[1]);
  const direct = tasks.filter((t) => rules.some((rule) => t.key === `intake:evidence-request:${rule}`) || (codes.some((c) => c.startsWith('PA_')) && t.queue === 'authorization'));
  if (direct.length) return direct;
  const upstream = tasks.filter((t) => t.queue === 'intake');
  return upstream.length ? upstream : tasks;
}

export function workflowDashboard(db: DB) {
  const rows = queueRows(db, 'referrals');
  const byId = new Map(rows.map((r) => [r.id, r]));
  const tagged = (tag: string) => rows.filter((r) => r.focus.includes(tag)).length;
  const risk = upcomingRiskKpi(db);
  const overview = queueOverview(db).queues;

  const queues = overview.filter((q) => q.key !== 'referrals');
  const authorizationRows = queueRows(db, 'authorization');

  const riskRow = (i: (typeof risk.items)[number], codes: string[]): AppointmentRiskRow => {
    const r = byId.get(i.referralId)!;
    const tasks = tasksFor(r, codes);
    return {
      referralId: r.id, patient: r.patient, fixtureKey: r.fixtureKey, procedure: r.procedure, start: i.start,
      calendarDays: i.calendarDaysUntil, businessDays: i.businessDaysUntil,
      blockers: codes.map(holdLabel),
      owner: tasks[0] ? ROLE_OWNER[tasks[0].ownerRole] : '—',
      nextAction: tasks[0]?.nextAction ?? 'No actionable task',
      moreActions: Math.max(0, tasks.length - 1),
    };
  };

  const outstanding: OutstandingRow[] = rows.map((r) => ({
    id: r.id, patient: r.patient, fixtureKey: r.fixtureKey, procedure: r.procedure, priority: r.priority, priorityRank: r.priorityRank, age: r.age,
    holds: r.blockers.length,
    primaryBlocker: primaryBlocker(r),
    nextAction: actionable(r).length ? r.nextAction : r.blockers.length ? 'Waiting — nothing actionable' : r.nextAction,
    owner: r.owner,
    assignment: assignment(r),
    appointmentStart: r.appointment && r.appointment.status !== 'cancelled' ? r.appointment.start : null,
    resolved: !r.focus.includes('work:outstanding'),
  }));

  const categories = (Object.keys(ISSUE_LABEL) as IssueCategory[])
    .map((key) => ({
      key,
      label: ISSUE_LABEL[key],
      referrals: tagged(`issue:${key}`),
      holds: rows.reduce((n, r) => n + r.blockers.filter((b) => issueCategory(b.code) === key).length, 0),
    }))
    .filter((c) => c.holds > 0);

  const priorities = ['urgent', 'expedited', 'unable_to_determine', 'routine'].map((key) => {
    const mine = rows.filter((r) => r.priority === key);
    return {
      key,
      label: PRIORITY_LABEL[key],
      total: mine.length,
      /** null: routine priority never has a clinical review. */
      awaitingReview: key === 'routine' ? null : mine.filter((r) => actionable(r).some((t) => t.queue === 'clinical')).length,
    };
  });

  return {
    inventory: rows.length,
    summary: {
      activeReferrals: tagged('work:actionable'),
      /** Outstanding holds or tasks but nothing anyone can act on now. */
      waitingReferrals: tagged('work:waiting'),
      urgentAwaitingReview: priorities[0].awaitingReview ?? 0,
      authorizationActionable: authorizationRows.length,
      appointmentsAtRisk: risk.atRisk,
      unassignedReferrals: tagged('work:unassigned'),
      incomingPackets: incomingPackets(db).active.length,
    },
    queues,
    authorization: (Object.keys(PA_BUCKET_LABEL) as PaBucket[]).map((key) => {
      const mine = rows.filter((r) => r.focus.includes(`pa:${key}`));
      return {
        key,
        label: PA_BUCKET_LABEL[key],
        referrals: mine.length,
        unclaimed: key === 'actionable' ? mine.filter((r) => !actionable(r).some((t) => t.queue === 'authorization' && t.assignedTo)).length : null,
      };
    }),
    readiness: (Object.keys(STAGE_LABEL) as (keyof typeof STAGE_LABEL)[]).map((key) => ({ key, label: STAGE_LABEL[key], referrals: tagged(`stage:${key}`) })),
    deliveryFailures: rows.filter((r) => r.ehrStatus.startsWith('Delivery failed')).map((r) => ({ id: r.id, patient: r.patient, fixtureKey: r.fixtureKey })),
    risk: {
      windowBusinessDays: risk.windowBusinessDays,
      atRisk: risk.items.filter((i) => i.atRisk).map((i) => riskRow(i, i.riskBlockers)),
      otherBlocked: risk.items.filter((i) => !i.atRisk && i.schedulingBlockers.length > 0).map((i) => riskRow(i, i.schedulingBlockers)),
      startPassedStillActive: risk.startPassedStillActive,
    },
    outstanding,
    exceptions: categories,
    priorities,
  };
}
