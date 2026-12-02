export { QUEUE_LABEL, ROLE_OWNER, PRIORITY_LABEL, human } from '../lib/labels';
export const STATE_TONE: Record<string, 'good' | 'warn' | 'bad' | 'info' | 'muted'> = {
  verified: 'good', supported: 'good', cleared: 'good', approved: 'good', not_required: 'muted', acknowledged: 'good', applicable: 'info', triggered: 'info',
  pending: 'warn', insufficient_conflicting: 'warn', unknown: 'warn', queued: 'warn', sending: 'warn', held: 'bad', blocked: 'muted', open: 'warn', in_progress: 'info',
  conflicting: 'bad', inactive: 'bad', not_met: 'bad', denied: 'bad', failed: 'bad', required: 'info',
  urgent: 'bad', expedited: 'warn', routine: 'muted', unable_to_determine: 'warn', not_applicable: 'muted', not_triggered: 'muted',
};
