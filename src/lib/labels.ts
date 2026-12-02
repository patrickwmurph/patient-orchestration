/** Human-readable names for queues, priorities, tasks, holds and rule criteria. Pure. */
export const QUEUE_LABEL: Record<string, string> = { intake: 'Intake & Exceptions', clinical: 'Clinical Review', authorization: 'Authorization & Readiness' };
export const ROLE_OWNER: Record<string, string> = { intake: 'Intake coordinator', clinical: 'Clinical user', auth: 'Authorization specialist', it: 'IT user' };
export const PRIORITY_LABEL: Record<string, string> = { urgent: 'Urgent review', expedited: 'Expedited', routine: 'Routine', unable_to_determine: 'Unable to determine' };
export const PRIORITY_RULE: Record<string, string> = { urgent: 'PRI-1', expedited: 'PRI-2', routine: 'PRI-3', unable_to_determine: 'PRI-4' };

export const CRITERION_LABEL: Record<string, string> = {
  'DOC-1': 'Order and assessment documentation',
  'QUAL-1': 'Indication',
  'QUAL-2': 'Diagnostic evidence',
  'REPEAT-1': 'Prior-test history',
  'HMO-1': 'Resting ECG (HMO plan)',
};

export const human = (s: string | null | undefined) => (s ?? '—').replace(/_/g, ' ');

/** Display labels for stored state values. Unknown values fall back to plain words. */
const STATE_LABEL: Record<string, string> = {
  verified: 'Verified', supported: 'Supported', cleared: 'Cleared', approved: 'Approved', not_required: 'Not required', required: 'Required',
  pending: 'Pending', held: 'Held', denied: 'Denied', unknown: 'Unknown', conflicting: 'Conflicting', inactive: 'Inactive',
  not_met: 'Not met', insufficient_conflicting: 'Insufficient or conflicting', not_applicable: 'Not applicable',
  open: 'Open', in_progress: 'Claimed', blocked: 'Blocked', staged: 'Waiting', failed: 'Failed',
  queued: 'Queued', sending: 'Sending', acknowledged: 'Acknowledged', triggered: 'Triggered', not_triggered: 'Not triggered',
};
export const stateLabel = (s: string | null | undefined) => STATE_LABEL[s ?? ''] ?? human(s);

/** One consolidated authorization status for the PA requirement and decision. */
export function authorizationStatus(requirement: string, state: string, prepReady: boolean): { label: string; detail: string | null; tone: 'good' | 'warn' | 'bad' | 'muted'; rank: number } {
  if (requirement === 'not_required') return { label: 'PA not required', detail: null, tone: 'muted', rank: 5 };
  if (requirement === 'unknown') return { label: 'PA requirement unknown', detail: null, tone: 'warn', rank: 2 };
  if (state === 'approved') return { label: 'PA approved', detail: 'Simulated', tone: 'good', rank: 4 };
  if (state === 'denied') return { label: 'PA denied', detail: 'Manual review', tone: 'bad', rank: 0 };
  return { label: 'PA pending', detail: prepReady ? 'Ready to prepare' : 'Blocked upstream', tone: 'warn', rank: prepReady ? 1 : 3 };
}

/** Very short blocker name for list rows; holdLabel gives the full wording. */
export function shortHold(code: string): string {
  const [kind, rule] = code.split(':');
  const labels: Record<string, string> = {
    IDENTITY_CONFLICTING: 'Identity conflict', IDENTITY_PENDING: 'Identity unverified',
    COVERAGE_PENDING: 'Coverage unverified', COVERAGE_CONFLICTING: 'Coverage conflict', COVERAGE_INACTIVE: 'Coverage inactive',
    PLAN_UNKNOWN: 'Plan unconfirmed', CRITERIA_NOT_MET: `${rule} not met`, EVIDENCE_INSUFFICIENT: `${rule} documentation`,
    CLINICAL_REVIEW_PENDING: 'Clinical review', CLINICAL_HOLD: 'Clinical hold', PA_PENDING: 'PA pending', PA_DENIED: 'PA denied',
  };
  return labels[kind] ?? human(code);
}

export function taskInfo(key: string): { title: string; rule: string | null } {
  const [, kind, rule] = key.split(':');
  const criterion = rule ? (CRITERION_LABEL[rule] ?? rule) : '';
  switch (kind) {
    case 'identity-verification': return { title: 'Identity verification', rule: 'ID-1' };
    case 'coverage-verification': return { title: 'Coverage verification', rule: 'COV-1' };
    case 'plan-verification': return { title: 'Exact plan confirmation', rule: null };
    case 'evidence-request': return { title: `${criterion}: documentation needed`, rule };
    case 'criteria-exception': return { title: `${criterion}: criterion not met`, rule };
    case 'clinical-review': return { title: 'Clinical review', rule: null };
    case 'pa-request': return { title: 'Prior authorization request', rule: null };
    case 'pa-denied-review': return { title: 'Denied authorization review', rule: null };
    default: return { title: key, rule: null };
  }
}
export const taskTitle = (key: string): string => {
  const t = taskInfo(key);
  return t.rule ? `${t.title} (${t.rule})` : t.title;
};

export function holdLabel(code: string): string {
  const [kind, rule] = code.split(':');
  const labels: Record<string, string> = {
    IDENTITY_CONFLICTING: 'Identity conflicting (ID-1)',
    IDENTITY_PENDING: 'Identity not yet verified (ID-1)',
    COVERAGE_PENDING: 'Coverage not yet verified (COV-1)',
    COVERAGE_CONFLICTING: 'Coverage evidence conflicting (COV-1)',
    COVERAGE_INACTIVE: 'Coverage inactive (COV-1)',
    PLAN_UNKNOWN: 'Exact plan unconfirmed',
    CRITERIA_NOT_MET: `${CRITERION_LABEL[rule] ?? rule} not met (${rule})`,
    EVIDENCE_INSUFFICIENT: `${CRITERION_LABEL[rule] ?? rule} documentation insufficient (${rule})`,
    CLINICAL_REVIEW_PENDING: 'Clinical review pending',
    CLINICAL_HOLD: 'Clinical hold',
    PA_PENDING: 'Prior authorization pending',
    PA_DENIED: 'Prior authorization denied',
  };
  return labels[kind] ?? human(code);
}

const OBTAIN: Record<string, string> = {
  'DOC-1': 'Obtain the signed stress-echo order and signed assessment',
  'QUAL-1': 'Obtain a signed assessment documenting the indication',
  'QUAL-2': 'Obtain a qualifying resting or exercise ECG report',
  'REPEAT-1': 'Obtain signed prior stress-echo history',
  'HMO-1': 'Obtain a complete resting ECG report from the last 90 days',
};

/** One-line next action for lists. The full explanation is on the referral's task card. */
export function shortAction(taskKey: string, action: string): string {
  const [, kind, rule] = taskKey.split(':');
  if (kind === 'evidence-request') return OBTAIN[rule] ?? `Obtain documentation for ${rule}`;
  if (kind === 'criteria-exception') return `${rule} not met: contact the referring clinician`;
  if (kind === 'identity-verification') return plainText(action).replace(/\. Record explicit verification.*$/, '');
  if (kind === 'pa-request' && action.startsWith('PA preparation blocked')) return `Blocked until: ${action.split(': ')[1]?.split(/, (?=[A-Z_]{4})/).map(holdLabel).join('; ')}`;
  return plainText(action);
}

/** Remove internal build-decision references from engine text shown to users. */
export const plainText = (s: string) => s.replace(/\s*\(decision D\d+\)/g, '');
