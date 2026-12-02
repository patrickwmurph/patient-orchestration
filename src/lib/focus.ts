/**
 * Reporting buckets and All Referrals drilldown filters used by the Workflow Dashboard (D21).
 * Pure. Presentation only: no gate, workflow state or queue membership depends on these.
 */
import { blockerCategory } from './blockers';

export type PaBucket = 'actionable' | 'blocked' | 'denied' | 'approved' | 'not_required' | 'unknown';

/**
 * No PA submission event is recorded, so "ready to prepare" and "awaiting payer decision" are one
 * bucket (D21): PA pending with preparation gates passed.
 */
export function paBucket(requirement: string, state: string, prepReady: boolean): PaBucket {
  if (requirement === 'not_required') return 'not_required';
  if (requirement === 'unknown') return 'unknown';
  if (state === 'approved') return 'approved';
  if (state === 'denied') return 'denied';
  return prepReady ? 'actionable' : 'blocked';
}

export const PA_BUCKET_LABEL: Record<PaBucket, string> = {
  actionable: 'Ready to prepare / awaiting payer decision',
  blocked: 'PA required, blocked upstream',
  denied: 'PA denied (manual review)',
  approved: 'PA approved (simulated)',
  not_required: 'PA not required',
  unknown: 'PA requirement unknown',
};

export type IssueCategory = 'identity' | 'coverage' | 'documentation' | 'criteria' | 'clinical_review' | 'clinical_hold' | 'pa_pending' | 'pa_denied' | 'other';

export function issueCategory(code: string): IssueCategory {
  const c = blockerCategory(code);
  if (c === 'plan') return 'coverage';
  if (c === 'clinical') return code === 'CLINICAL_HOLD' ? 'clinical_hold' : 'clinical_review';
  if (c === 'pa') return code === 'PA_DENIED' ? 'pa_denied' : 'pa_pending';
  return c;
}

export const ISSUE_LABEL: Record<IssueCategory, string> = {
  identity: 'Identity',
  coverage: 'Coverage or exact plan',
  documentation: 'Missing or insufficient documentation',
  criteria: 'Criteria not met',
  clinical_review: 'Clinical review pending',
  clinical_hold: 'Clinical hold',
  pa_pending: 'Authorization pending',
  pa_denied: 'Authorization denied',
  other: 'Other',
};

export const STAGE_LABEL = {
  admin_ready: 'Administratively ready',
  scheduling_ready: 'Scheduling-ready',
  transmitted: 'Transmitted to Epic (received by the mock EHR)',
  appointment: 'Appointment scheduled in Epic',
} as const;

export const FOCUS_GROUPS: { label: string; options: [string, string][] }[] = [
  { label: 'Work', options: [['work:actionable', 'With actionable work'], ['work:outstanding', 'With anything outstanding'], ['work:unassigned', 'Actionable and unassigned'], ['work:waiting', 'Waiting, nothing actionable']] },
  { label: 'Authorization', options: Object.entries(PA_BUCKET_LABEL).map(([k, v]) => [`pa:${k}`, v]) },
  { label: 'Readiness and EHR', options: Object.entries(STAGE_LABEL).map(([k, v]) => [`stage:${k}`, v]) },
  { label: 'Open issues', options: Object.entries(ISSUE_LABEL).map(([k, v]) => [`issue:${k}`, v]) },
];
