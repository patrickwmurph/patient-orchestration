/**
 * Appointment display model (D19). Pure; safe on client and server. Appointment status comes from
 * simulated Epic events; scheduling readiness comes from Northpoint's evaluation. They are shown
 * side by side and never derived from each other. No SLA or risk threshold is applied: only
 * factual dates, days remaining and outstanding blockers.
 */
export type AppointmentDisplay = 'not_scheduled' | 'scheduled_ready' | 'scheduled_blocked' | 'rescheduled_ready' | 'rescheduled_blocked' | 'cancelled';

export const REASON_LABEL: Record<string, string> = {
  authorization_unresolved: 'Authorization unresolved',
  documents_unresolved: 'Required documents unresolved',
  patient_request: 'Patient-related',
  provider_or_clinic: 'Provider or scheduling-related',
  other: 'Other',
  unknown: 'Unknown (stated by source)',
};
/** Display for an event with no reason category sent (never inferred). */
export const REASON_NOT_STATED = 'Unknown (not stated by source)';

export interface AppointmentEventView {
  seq: number;
  eventType: 'scheduled' | 'rescheduled' | 'cancelled';
  startBefore: string | null;
  startAfter: string;
  reasonCategory: string | null;
  reasonText: string | null;
  /** True only when the simulated source explicitly attributed the change to PA or documents. */
  readinessAttributed: boolean;
  recordedAt: string;
  simDate: string;
  readyAtEvent: boolean;
  blockersAtEvent: string[];
}

export interface AppointmentView {
  externalId: string;
  status: 'scheduled' | 'rescheduled' | 'cancelled';
  /** Local wall-clock start, YYYY-MM-DDTHH:MM. */
  start: string;
  originalStart: string;
  /** Calendar days from the operational simulation date to the appointment date. */
  daysUntil: number;
  businessDaysUntil: number;
  rescheduleCount: number;
  display: AppointmentDisplay;
  history: AppointmentEventView[];
}

export const DISPLAY_LABEL: Record<AppointmentDisplay, string> = {
  not_scheduled: 'Not yet scheduled',
  scheduled_ready: 'Scheduled · ready',
  scheduled_blocked: 'Scheduled · blockers outstanding',
  rescheduled_ready: 'Rescheduled · ready',
  rescheduled_blocked: 'Rescheduled · blockers outstanding',
  cancelled: 'Cancelled',
};

export const DISPLAY_TONE: Record<AppointmentDisplay, 'good' | 'warn' | 'bad' | 'muted'> = {
  not_scheduled: 'muted',
  scheduled_ready: 'good',
  scheduled_blocked: 'bad',
  rescheduled_ready: 'good',
  rescheduled_blocked: 'bad',
  cancelled: 'muted',
};

export function appointmentDisplay(status: AppointmentView['status'] | null, schedulingReady: boolean): AppointmentDisplay {
  if (!status) return 'not_scheduled';
  if (status === 'cancelled') return 'cancelled';
  return `${status}_${schedulingReady ? 'ready' : 'blocked'}` as AppointmentDisplay;
}

// Business-day arithmetic lives in the shared calendar (D20); re-exported for existing callers.
export { calendarDaysBetween } from './calendar';
import { businessDaysBetween } from './calendar';
/** Business days in [fromDate, toDate) (same convention as referral aging); negative when toDate is earlier. */
export const businessDaysUntil = (fromDate: string, toDate: string): number => businessDaysBetween(fromDate, toDate);

export const formatStart = (local: string) => local.replace('T', ' ');

export function daysUntilLabel(a: Pick<AppointmentView, 'status' | 'daysUntil' | 'businessDaysUntil'>): string {
  if (a.status === 'cancelled') return '—';
  if (a.daysUntil === 0) return 'today';
  if (a.daysUntil < 0) return `${-a.daysUntil} day${a.daysUntil === -1 ? '' : 's'} ago`;
  return `in ${a.daysUntil} day${a.daysUntil === 1 ? '' : 's'} (${a.businessDaysUntil} business)`;
}
