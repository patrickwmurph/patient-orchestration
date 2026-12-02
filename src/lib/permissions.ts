/**
 * Demo role permissions (decision D8). The single source of truth for both server-side
 * enforcement (services, API routes, pages) and UI visibility. Pure; safe on client and server.
 * Simulated roles only — not production authentication.
 */
export type Role = 'intake' | 'clinical' | 'auth' | 'ops' | 'it';
export const ROLES: Role[] = ['intake', 'clinical', 'auth', 'ops', 'it'];

export const ROLE_LABEL: Record<Role, string> = { intake: 'Intake coordinator', clinical: 'Clinical user', auth: 'Authorization specialist', ops: 'Operations manager', it: 'IT user' };

/** Demo actor names recorded on audit events. */
export const DEMO_ACTORS: Record<Role, string> = { intake: 'intake.demo', clinical: 'rn.demo', auth: 'auth.demo', ops: 'ops.demo', it: 'it.demo' };

export type Capability =
  | 'view.workflowDashboard'
  | 'view.performanceDashboard' // Operational Performance Dashboard and its analytical data (D21)
  | 'configure.performance' // baselines and targets; nothing uses it yet (D21)
  | 'view.operations' // workqueues, referral workspace, Incoming Documents, source PDFs
  | 'referral.write' // notes and handling-time records
  | 'view.technical' // rule results, integration messages, raw audit data
  | 'packet.load'
  | 'identity.verify'
  | 'decision.clinical'
  | 'decision.payer'
  | 'epic.operate'
  | 'clock.operate'; // advance the operational simulation clock (D20)

const CAPABILITIES: Record<Capability, Role[]> = {
  'view.workflowDashboard': ['intake', 'clinical', 'auth', 'it'],
  'view.performanceDashboard': ['ops', 'it'],
  'configure.performance': ['ops', 'it'],
  'view.operations': ['intake', 'clinical', 'auth', 'it'],
  'referral.write': ['intake', 'clinical', 'auth', 'it'],
  'view.technical': ['it'],
  'packet.load': ['intake', 'clinical', 'auth', 'it'],
  'identity.verify': ['intake', 'clinical', 'auth', 'it'],
  'decision.clinical': ['clinical', 'it'],
  'decision.payer': ['auth', 'it'],
  'epic.operate': ['it'],
  'clock.operate': ['it'],
};

export const rolesFor = (c: Capability): Role[] => CAPABILITIES[c];
export const can = (role: Role, c: Capability): boolean => CAPABILITIES[c].includes(role);

/** Where a role lands, and where a page it may not open sends it. */
export const landingPath = (role: Role): string => (can(role, 'view.workflowDashboard') ? '/' : can(role, 'view.performanceDashboard') ? '/performance' : '/queues');

/** Intake coordinators and authorization specialists: administrative and clerical work only. */
export const isAdministrative = (role: Role): boolean => role === 'intake' || role === 'auth';

/** Evidence groups any role may correct. Everything else is clinical content (Clinical / IT only). */
export const ADMINISTRATIVE_KINDS = ['identity', 'registration', 'card', 'benefits', 'referral'];

export const correctRoles = (groupKind: string): Role[] => (ADMINISTRATIVE_KINDS.includes(groupKind) ? ['intake', 'clinical', 'auth', 'it'] : ['clinical', 'it']);
export const canCorrect = (role: Role, groupKind: string): boolean => correctRoles(groupKind).includes(role);

export const SUPPLEMENT_KINDS = ['benefits', 'test', 'history', 'order', 'assessment'] as const;
export type SupplementKind = (typeof SUPPLEMENT_KINDS)[number];

/**
 * Administrative users may record reports, signed history and orders received from a clinician,
 * but not clinical assessment notes (which drive priority and the indication criterion).
 */
export const supplementRoles = (kind: SupplementKind): Role[] => (kind === 'assessment' ? ['clinical', 'it'] : ['intake', 'clinical', 'auth', 'it']);
export const canSupplement = (role: Role, kind: SupplementKind): boolean => supplementRoles(kind).includes(role);

/** Administrative users recording clinician-originated evidence must name who it came from. */
export const needsAttribution = (role: Role, kind: SupplementKind): boolean => isAdministrative(role) && kind !== 'benefits';

const CLAIM: Record<string, Role[]> = {
  intake: ['intake', 'clinical', 'auth', 'it'],
  clinical: ['clinical', 'it'],
  authorization: ['intake', 'auth', 'it'],
};
export const canClaim = (role: Role, queue: string): boolean => (CLAIM[queue] ?? ['it']).includes(role);
/** Users release their own claims in queues they may claim from; IT may also release another user's. */
export const canRelease = (role: Role, queue: string, assignedTo: string | null): boolean => !!assignedTo && canClaim(role, queue) && (assignedTo === DEMO_ACTORS[role] || role === 'it');
