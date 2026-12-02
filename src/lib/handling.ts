/**
 * Active handling-time classification (D20-F). Pure; shared by the browser tracker and the server.
 * Work type defaults by role; clinical and IT users may switch to "administrative" when they do
 * administrative work, which then counts toward the administrative KPI. Intake coordinators and
 * authorization specialists record administrative work only.
 */
import type { Role } from './permissions';

export const WORK_CLASSES = ['administrative', 'clinical', 'it'] as const;
export type WorkClass = (typeof WORK_CLASSES)[number];

export const WORK_CLASS_LABEL: Record<WorkClass, string> = {
  administrative: 'Administrative work',
  clinical: 'Clinical review',
  it: 'IT troubleshooting',
};

const ALLOWED: Record<Role, WorkClass[]> = {
  intake: ['administrative'],
  auth: ['administrative'],
  clinical: ['clinical', 'administrative'],
  it: ['it', 'administrative', 'clinical'],
  ops: [], // read-only analytics role: records no handling time
};
export const allowedWorkClasses = (role: Role): WorkClass[] => ALLOWED[role];
export const defaultWorkClass = (role: Role): WorkClass => ALLOWED[role][0];

/** Manually recorded external administrative work (outside this application). */
export const MANUAL_ACTIVITIES = ['payer_portal', 'telephone', 'fax_or_mail', 'other_external'] as const;
export type ManualActivity = (typeof MANUAL_ACTIVITIES)[number];
export const MANUAL_ACTIVITY_LABEL: Record<ManualActivity, string> = {
  payer_portal: 'Payer portal work',
  telephone: 'Telephone follow-up',
  fax_or_mail: 'Fax or mail handling',
  other_external: 'Other external work',
};

export interface HandlingTotals {
  /** Automatically measured administrative time in this application (ms). */
  administrativeAutoMs: number;
  /** Manually recorded external administrative work (ms). */
  administrativeManualMs: number;
  clinicalMs: number;
  itMs: number;
  /** Has at least one administrative segment (automatic or manual), even of zero duration. */
  administrativeMeasured: boolean;
  administrativeAutoMeasured: boolean;
  contributors: { actor: string; role: string; workClass: WorkClass; source: 'auto' | 'manual'; ms: number }[];
  manualEntries: { activity: string; minutes: number; actor: string; note: string | null; startedAt: string; endedAt: string; simAt: string }[];
}

export const msToMinutes = (ms: number) => Math.round((ms / 60_000) * 100) / 100;
