/**
 * Queue membership: a task puts its referral in a workqueue only while it is actionable.
 * A blocked task (PA request with unresolved identity, coverage or evidence gates) stays on
 * the referral, in All Referrals and in the upstream exception queues, but is not queue work.
 */
export const isQueueWork = (t: { status: string }): boolean => t.status === 'open' || t.status === 'in_progress';

/** Descriptions of the five existing workqueues (no queues are added here). */
export const QUEUE_META = {
  incoming: { name: 'Incoming Documents', href: '/incoming', owner: 'Intake coordinator', purpose: 'Packets waiting to be processed' },
  referrals: { name: 'All Referrals', href: '/referrals', owner: 'All roles', purpose: 'Every processed referral' },
  intake: { name: 'Intake & Exceptions', href: '/queues/intake', owner: 'Intake coordinator', purpose: 'Identity, coverage and evidence exceptions' },
  clinical: { name: 'Clinical Review', href: '/queues/clinical', owner: 'Clinical user', purpose: 'Urgent, expedited and unclear priority reviews' },
  authorization: { name: 'Authorization & Readiness', href: '/queues/authorization', owner: 'Authorization specialist', purpose: 'Prior authorization ready to work' },
} as const;

/** Longer explanations, shown as tooltips. */
export const QUEUE_HELP: Record<keyof typeof QUEUE_META, string> = {
  incoming: 'Staged referral packets (PDF and pre-extracted data). Nothing is processed automatically.',
  referrals: 'Complete inventory of processed referrals, whether or not work is outstanding.',
  intake: 'Identity, coverage and plan verification, missing documentation, and criteria-not-met exceptions.',
  clinical: 'Urgent (PRI-1), expedited (PRI-2) and priority-clarification (PRI-4) reviews.',
  authorization: 'Only referrals with PA required, identity and coverage verified, evidence supported, and authorization work outstanding. Clinical clearance is not required to prepare PA.',
};
