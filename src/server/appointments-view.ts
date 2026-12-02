/** Read-side appointment projection for workqueues, preview and workspace (D19). No raw messages. */
import { simToday } from './services/sim-clock';
import type { DB } from './db';
import { appointmentDisplay, businessDaysUntil, calendarDaysBetween, type AppointmentEventView, type AppointmentView } from '../lib/appointments';

interface ApptRow { id: string; referral_id: string; external_appointment_id: string; status: AppointmentView['status']; scheduled_start: string; original_start: string; reschedule_count: number; first_scheduled_at: string }
interface EventRow {
  appointment_id: string; seq: number; event_type: AppointmentEventView['eventType']; start_before: string | null; start_after: string; reason_category: string | null; reason_text: string | null;
  recorded_at: string; sim_date: string; scheduling_ready: number; open_blockers_json: string;
}

/** Current appointment per referral: the active one, else the most recent cancelled one. */
export function appointmentsByReferral(db: DB, readyByReferral: Map<string, boolean>, referralId?: string): Map<string, AppointmentView> {
  const out = new Map<string, AppointmentView>();
  for (const [ref, v] of allAppointments(db, readyByReferral, referralId)) {
    const current = out.get(ref);
    if (current && current.status !== 'cancelled' && v.status === 'cancelled') continue;
    out.set(ref, v);
  }
  return out;
}

/** Every appointment for a referral (oldest first), with its event history. */
export function referralAppointments(db: DB, referralId: string, schedulingReady: boolean): AppointmentView[] {
  return allAppointments(db, new Map([[referralId, schedulingReady]]), referralId).map(([, v]) => v);
}

function allAppointments(db: DB, readyByReferral: Map<string, boolean>, referralId?: string): [string, AppointmentView][] {
  const appts = (referralId
    ? db.prepare('SELECT * FROM appointments WHERE referral_id=? ORDER BY first_scheduled_at, rowid').all(referralId)
    : db.prepare('SELECT * FROM appointments ORDER BY first_scheduled_at, rowid').all()) as ApptRow[];
  const events = (referralId
    ? db.prepare('SELECT * FROM appointment_events WHERE referral_id=? ORDER BY recorded_at, rowid').all(referralId)
    : db.prepare('SELECT * FROM appointment_events ORDER BY recorded_at, rowid').all()) as EventRow[];
  const out: [string, AppointmentView][] = [];
  const today = simToday(db);
  for (const a of appts) {
    const history: AppointmentEventView[] = events
      .filter((e) => e.appointment_id === a.id)
      .map((e) => ({
        seq: e.seq, eventType: e.event_type, startBefore: e.start_before, startAfter: e.start_after, reasonCategory: e.reason_category, reasonText: e.reason_text,
        readinessAttributed: e.reason_category === 'authorization_unresolved' || e.reason_category === 'documents_unresolved',
        recordedAt: e.recorded_at, simDate: e.sim_date, readyAtEvent: !!e.scheduling_ready, blockersAtEvent: JSON.parse(e.open_blockers_json) as string[],
      }));
    out.push([a.referral_id, {
      externalId: a.external_appointment_id,
      status: a.status,
      start: a.scheduled_start,
      originalStart: a.original_start,
      daysUntil: calendarDaysBetween(today, a.scheduled_start),
      businessDaysUntil: businessDaysUntil(today, a.scheduled_start),
      rescheduleCount: a.reschedule_count,
      display: appointmentDisplay(a.status, readyByReferral.get(a.referral_id) ?? false),
      history,
    }]);
  }
  return out;
}
