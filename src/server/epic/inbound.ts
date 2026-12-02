/**
 * Inbound integration service for simulated Epic appointment (SIU-style) messages (D19).
 *
 * Every message is retained as received with its processing outcome and ACK. Processing:
 * parse + validate -> duplicate check (control ID) -> referral correlation (external order ID
 * from the acknowledged initial EHR message, placer order ID, patient MRN) -> ordering check
 * (source event timestamp must be newer than the last event applied to that appointment) ->
 * apply to the appointment projection and append an immutable appointment event carrying a
 * readiness snapshot.
 *
 * Appointment events never re-run rules or change evidence, decisions, readiness, priority,
 * holds, tasks or the outbound outbox. Epic scheduling a visit is not Northpoint readiness.
 */
import { z } from 'zod';
import { type DB, nowIso, uuid, ValidationError } from '../db';
import { audit, requireCapability, type Actor } from '../services/audit';
import { readinessSnapshot } from '../services/readiness';
import { simNow } from '../services/sim-clock';
import { addLocalMs, toLocal } from '../../lib/calendar';
import type { EpicPayload } from './hl7';
import { EVENT_CODE, REASON_CATEGORIES, RECEIVING_SYSTEM, SENDING_SYSTEM, SiuParseError, buildInboundAck, buildSiu, parseSiu, type AppointmentEventType, type SiuMessage } from './siu';

export type InboundStatus = 'accepted' | 'duplicate' | 'rejected' | 'out_of_order';

export interface InboundResult {
  messageId: string;
  status: InboundStatus;
  ackCode: 'AA' | 'AE' | 'AR';
  ack: string;
  error: string | null;
  referralId: string | null;
  appointmentId: string | null;
  controlId: string | null;
}

export interface AppointmentRow {
  id: string; referral_id: string; external_appointment_id: string; status: 'scheduled' | 'rescheduled' | 'cancelled'; scheduled_start: string; original_start: string;
  procedure: string | null; first_scheduled_at: string; first_scheduled_sim_date: string; first_message_id: string; last_message_id: string; last_source_event_at: string;
  reschedule_count: number; cancelled_at: string | null; cancelled_sim_date: string | null; updated_at: string;
}

interface InitialRow { referral_id: string; external_id: string; payload_json: string }

const initialFor = (db: DB, referralId: string) =>
  db.prepare("SELECT referral_id, external_id, payload_json FROM epic_events WHERE referral_id=? AND event_type='initial' AND status='acknowledged' AND external_id IS NOT NULL").get(referralId) as InitialRow | undefined;

/** Referrals the simulated Epic receiver has acknowledged (eligible to receive appointment messages). */
export function transmittedReferrals(db: DB) {
  const rows = db
    .prepare(
      `SELECT e.referral_id, e.external_id, e.payload_json, p.fixture_key FROM epic_events e JOIN referrals r ON r.id=e.referral_id JOIN incoming_packets p ON p.id=r.packet_id
       WHERE e.event_type='initial' AND e.status='acknowledged' AND e.external_id IS NOT NULL ORDER BY p.fixture_key`,
    )
    .all() as (InitialRow & { fixture_key: string })[];
  return rows.map((r) => {
    const p = JSON.parse(r.payload_json) as EpicPayload;
    const appts = db.prepare('SELECT * FROM appointments WHERE referral_id=? ORDER BY first_scheduled_at, rowid').all(r.referral_id) as AppointmentRow[];
    return { referralId: r.referral_id, fixtureKey: r.fixture_key, patient: p.patient.name, externalOrderId: r.external_id, placerOrderId: p.placer_order_id, appointments: appts };
  });
}

function insertMessage(
  db: DB,
  v: { raw: string; status: InboundStatus; error: string | null; ackCode: 'AA' | 'AE' | 'AR'; ackText: string; actor: Actor; rationale: string | null; m: Partial<SiuMessage>; parsed: SiuMessage | null; referralId: string | null; duplicateOf?: string | null; ack?: string },
): { id: string; ack: string } {
  const id = uuid();
  const now = nowIso();
  const simDate = simNow(db).slice(0, 10);
  const ack = v.ack ?? buildInboundAck(v.m.controlId ?? 'UNKNOWN', v.ackCode, v.ackText, now, v.m.eventType ? EVENT_CODE[v.m.eventType] : 'S12');
  db.prepare(
    `INSERT INTO inbound_messages(id, message_control_id, message_type, event_type, sending_system, receiving_system, external_appointment_id, correlation_id, referral_id, raw_message, parsed_json, source_event_at, status, error, duplicate_of, ack_code, ack_message, actor, actor_role, rationale, sim_date, received_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id, v.m.controlId || null, v.m.eventType ? `SIU^${{ scheduled: 'S12', rescheduled: 'S13', cancelled: 'S15' }[v.m.eventType]}` : null, v.m.eventType ?? null,
    v.m.sendingSystem || null, v.m.receivingSystem || null, v.m.externalAppointmentId || null, v.m.correlationId || null, v.referralId, v.raw,
    v.parsed ? JSON.stringify(v.parsed) : null, v.m.eventAt ?? null, v.status, v.error, v.duplicateOf ?? null, v.ackCode, ack, v.actor.name, v.actor.role, v.rationale, simDate, now,
  );
  audit(db, {
    referralId: v.referralId, actor: v.actor.name, entityType: 'inbound_message', entityId: id, action: `inbound.${v.status}`,
    after: { control_id: v.m.controlId ?? null, event_type: v.m.eventType ?? null, external_appointment_id: v.m.externalAppointmentId ?? null, correlation_id: v.m.correlationId ?? null, ack_code: v.ackCode, simulated: true, role: v.actor.role, sim_date: simDate },
    reason: v.error ?? v.rationale,
  });
  return { id, ack };
}

/**
 * Process one raw inbound SIU message. IT only. Always records the message; never throws for
 * message-level problems (they become rejected/duplicate/out_of_order outcomes with an ACK).
 */
export function processInboundSiu(db: DB, raw: string, actor: Actor, rationale: string | null = null): InboundResult {
  requireCapability(actor, 'epic.operate', 'Simulating inbound Epic appointment messages');
  if (!raw || !raw.trim()) throw new ValidationError('Message text is empty.');
  if (raw.length > 20_000) throw new ValidationError('Message too large for the mock interface.');
  const why = rationale?.trim() || null;
  return db.transaction((): InboundResult => {
    const out = (status: InboundStatus, ackCode: 'AA' | 'AE' | 'AR', error: string | null, ackText: string, m: Partial<SiuMessage>, parsed: SiuMessage | null, referralId: string | null, appointmentId: string | null = null, extra: { duplicateOf?: string; ack?: string } = {}): InboundResult => {
      const r = insertMessage(db, { raw, status, error, ackCode, ackText, actor, rationale: why ?? parsed?.rationale ?? null, m, parsed, referralId, ...extra });
      return { messageId: r.id, status, ackCode, ack: r.ack, error, referralId, appointmentId, controlId: m.controlId ?? null };
    };

    // 1. Parse and validate.
    let m: SiuMessage;
    try {
      m = parseSiu(raw);
    } catch (e) {
      const partial = e instanceof SiuParseError ? e.partial : {};
      const err = `Invalid message: ${(e as Error).message}`;
      // Control IDs are unique per processed message; a malformed message reusing one is logged without it.
      return out('rejected', partial.controlId ? 'AE' : 'AR', err, err, { ...partial, controlId: partial.controlId && !controlSeen(db, partial.controlId) ? partial.controlId : undefined }, null, null);
    }

    // 2. Duplicate message (same control ID): idempotent, replay the original ACK, change nothing.
    const orig = db.prepare("SELECT * FROM inbound_messages WHERE message_control_id=? AND status<>'duplicate'").get(m.controlId) as { id: string; raw_message: string; ack_code: 'AA' | 'AE' | 'AR'; ack_message: string; referral_id: string | null } | undefined;
    if (orig) {
      const differs = orig.raw_message.trim() !== raw.trim();
      return out('duplicate', orig.ack_code, differs ? 'Duplicate control ID with a different payload; not processed (send a new control ID for a new event)' : null, '', m, m, orig.referral_id, null, { duplicateOf: orig.id, ack: orig.ack_message });
    }

    // 3. Referral correlation.
    const initial = db.prepare("SELECT referral_id, external_id, payload_json FROM epic_events WHERE event_type='initial' AND status='acknowledged' AND external_id=?").get(m.correlationId) as InitialRow | undefined;
    if (!initial) return out('rejected', 'AE', `Unmatched referral reference: no acknowledged EHR order with external ID ${m.correlationId}`, 'Unmatched referral reference', m, m, null);
    const sent = JSON.parse(initial.payload_json) as EpicPayload;
    const referralId = initial.referral_id;
    if (m.placerOrderId && m.placerOrderId !== sent.placer_order_id) return out('rejected', 'AE', `Placer order ${m.placerOrderId} does not match ${sent.placer_order_id} for external order ${m.correlationId}`, 'Order correlation mismatch', m, m, null);
    if (sent.patient.mrn && m.mrn !== sent.patient.mrn) return out('rejected', 'AE', `Patient reference (MRN ${m.mrn ?? 'missing'}) does not match the transmitted order`, 'Patient reference mismatch', m, m, null);

    // 4. Appointment state and ordering.
    const appt = db.prepare('SELECT * FROM appointments WHERE external_appointment_id=?').get(m.externalAppointmentId) as AppointmentRow | undefined;
    if (appt && appt.referral_id !== referralId) return out('rejected', 'AE', `Appointment ${m.externalAppointmentId} belongs to a different referral`, 'Appointment correlation mismatch', m, m, null);
    if (appt && m.eventAt <= appt.last_source_event_at) {
      return out('out_of_order', 'AA', `Not applied: event time ${m.eventAt} is not newer than the last applied event (${appt.last_source_event_at}) for ${appt.external_appointment_id}`, 'Received; not applied (older than current appointment state)', m, m, referralId, appt.id);
    }
    const simDate = simNow(db).slice(0, 10);
    const startDate = m.start.slice(0, 10);
    if (m.eventType !== 'cancelled' && startDate < simDate) return out('rejected', 'AE', `Appointment start ${m.start} is before the operational simulation date ${simDate}`, 'Appointment start in the past', m, m, referralId);

    const now = nowIso();
    let apptId: string;
    let startBefore: string | null = null;
    let startAfter: string;
    if (m.eventType === 'scheduled') {
      if (appt) return out('rejected', 'AE', `Appointment ${m.externalAppointmentId} already recorded; no duplicate created (use S13 to reschedule)`, 'Appointment already exists', m, m, referralId, appt.id);
      const active = db.prepare("SELECT external_appointment_id FROM appointments WHERE referral_id=? AND status<>'cancelled'").get(referralId) as { external_appointment_id: string } | undefined;
      if (active) return out('rejected', 'AE', `Referral already has active appointment ${active.external_appointment_id}; reschedule or cancel it instead`, 'Referral already has an active appointment', m, m, referralId);
      const msg = out('accepted', 'AA', null, `Appointment ${m.externalAppointmentId} scheduled`, m, m, referralId);
      apptId = uuid();
      startAfter = m.start;
      db.prepare(
        `INSERT INTO appointments(id, referral_id, external_appointment_id, status, scheduled_start, original_start, procedure, first_scheduled_at, first_scheduled_sim_date, first_message_id, last_message_id, last_source_event_at, updated_at)
         VALUES (?,?,?,'scheduled',?,?,?,?,?,?,?,?,?)`,
      ).run(apptId, referralId, m.externalAppointmentId, m.start, m.start, m.procedure, now, simDate, msg.messageId, msg.messageId, m.eventAt, now);
      appendEvent(db, apptId, referralId, msg.messageId, m, null, m.start, 'scheduled', now);
      return { ...msg, appointmentId: apptId };
    }
    if (!appt) return out('rejected', 'AE', `Unknown appointment ${m.externalAppointmentId}: ${m.eventType === 'rescheduled' ? 'S13' : 'S15'} must reference an existing external appointment ID`, 'Unknown appointment', m, m, referralId);
    if (appt.status === 'cancelled') return out('rejected', 'AE', `Appointment ${appt.external_appointment_id} is cancelled; no further changes are accepted`, 'Appointment already cancelled', m, m, referralId, appt.id);
    apptId = appt.id;
    startBefore = appt.scheduled_start;
    if (m.eventType === 'rescheduled') {
      if (m.start === appt.scheduled_start) return out('rejected', 'AE', `Reschedule start ${m.start} equals the current start`, 'Start unchanged', m, m, referralId, appt.id);
      const msg = out('accepted', 'AA', null, `Appointment ${appt.external_appointment_id} rescheduled`, m, m, referralId, appt.id);
      startAfter = m.start;
      db.prepare("UPDATE appointments SET status='rescheduled', scheduled_start=?, reschedule_count=reschedule_count+1, last_message_id=?, last_source_event_at=?, updated_at=? WHERE id=?").run(m.start, msg.messageId, m.eventAt, now, apptId);
      appendEvent(db, apptId, referralId, msg.messageId, m, startBefore, startAfter, 'rescheduled', now);
      return msg;
    }
    const msg = out('accepted', 'AA', null, `Appointment ${appt.external_appointment_id} cancelled`, m, m, referralId, appt.id);
    startAfter = appt.scheduled_start; // the slot that was cancelled
    db.prepare("UPDATE appointments SET status='cancelled', cancelled_at=?, cancelled_sim_date=?, last_message_id=?, last_source_event_at=?, updated_at=? WHERE id=?").run(now, simDate, msg.messageId, m.eventAt, now, apptId);
    appendEvent(db, apptId, referralId, msg.messageId, m, startBefore, startAfter, 'cancelled', now);
    return msg;
  })();
}

const controlSeen = (db: DB, controlId: string) => !!db.prepare("SELECT 1 FROM inbound_messages WHERE message_control_id=? AND status<>'duplicate'").get(controlId);

function appendEvent(db: DB, appointmentId: string, referralId: string, messageId: string, m: SiuMessage, startBefore: string | null, startAfter: string, statusAfter: AppointmentEventType, now: string): void {
  const s = readinessSnapshot(db, referralId)!;
  const simAt = simNow(db); // operational time of receipt; EVN-2 (m.eventAt) is the source occurrence time
  const seq = (db.prepare('SELECT COUNT(*) c FROM appointment_events WHERE appointment_id=?').get(appointmentId) as { c: number }).c + 1;
  // Reasons are stored only as explicitly sent; a scheduling event carries none.
  const reasonText = m.eventType === 'scheduled' ? null : m.reasonText;
  const reasonCategory = m.eventType === 'scheduled' ? null : m.reasonCategory;
  db.prepare(
    `INSERT INTO appointment_events(id, appointment_id, referral_id, inbound_message_id, seq, event_type, status_after, start_before, start_after, reason_text, reason_category, source_event_at, sim_date, sim_at, recorded_at, evaluation_id, scheduling_ready, admin_ready, pa_requirement, pa_state, clinical_clearance, open_blockers_json)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    uuid(), appointmentId, referralId, messageId, seq, m.eventType, statusAfter, startBefore, startAfter, reasonText, reasonCategory, m.eventAt, simAt.slice(0, 10), simAt, now,
    s.evaluationId, s.schedulingReady ? 1 : 0, s.adminReady ? 1 : 0, s.paRequirement, s.paState, s.clinicalClearance, JSON.stringify(s.blockers),
  );
  audit(db, {
    referralId, actor: 'epic-inbound', entityType: 'appointment', entityId: appointmentId, action: `appointment.${m.eventType}`,
    before: startBefore ? { start: startBefore } : undefined,
    after: { external_appointment_id: m.externalAppointmentId, start: startAfter, status: statusAfter, reason_category: reasonCategory, reason_text: reasonText, scheduling_ready_at_event: s.schedulingReady, open_blockers_at_event: s.blockers, simulated: true, occurred_at: m.eventAt, sim_at: simAt },
    reason: reasonText,
  });
}

// ---------------------------------------------------------------------------------------------
// Simulated Epic sender (IT action). Generates an SIU message, then hands the raw text to the
// inbound service exactly as an interface engine would. It never writes appointment rows itself.

const simulateSchema = z
  .object({
    referralId: z.string().min(1, 'Select a referral'),
    eventType: z.enum(['scheduled', 'rescheduled', 'cancelled']),
    appointmentId: z.string().nullish(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Appointment date must be YYYY-MM-DD').nullish(),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Appointment time must be HH:MM (24h)').nullish(),
    reasonCategory: z.enum(REASON_CATEGORIES).nullish(),
    reasonText: z.string().max(500).nullish(),
    rationale: z.string().max(500).nullish(),
    /**
     * Optional source event occurrence time (EVN-2) to simulate late or out-of-order delivery:
     * Northpoint local `YYYY-MM-DDTHH:MM[:SS[.mmm]]`, or an absolute instant (converted to local).
     * Default: the operational clock.
     */
    eventAt: z.string().nullish(),
  })
  .superRefine((v, ctx) => {
    if (v.eventType !== 'cancelled' && (!v.date || !v.time)) ctx.addIssue({ code: 'custom', message: 'Appointment date and time are required' });
    if (v.eventType !== 'scheduled' && !v.appointmentId) ctx.addIssue({ code: 'custom', message: 'Select the existing appointment to reschedule or cancel' });
    if (v.eventAt && !toLocal(v.eventAt)) ctx.addIssue({ code: 'custom', message: 'Source event time must be YYYY-MM-DDTHH:MM (Northpoint local) or an ISO instant' });
  });
export type SimulateInput = z.input<typeof simulateSchema>;

function nextId(db: DB, prefix: string, exists: (id: string) => boolean, base: number): string {
  for (let n = base + 1; ; n++) {
    const id = `${prefix}${String(n).padStart(5, '0')}`;
    if (!exists(id)) return id;
  }
}

/** Build the SIU text for a simulated appointment event (no side effects). */
export function generateSiu(db: DB, input: SimulateInput): { raw: string; message: SiuMessage } {
  const r = simulateSchema.safeParse(input);
  if (!r.success) throw new ValidationError(r.error.issues.map((i) => i.message).join('; '));
  const v = r.data;
  const initial = initialFor(db, v.referralId);
  if (!initial) throw new ValidationError('This referral has not been successfully transmitted to the simulated Epic receiver (no acknowledged EHR order).');
  const sent = JSON.parse(initial.payload_json) as EpicPayload;
  let externalAppointmentId: string;
  let start: string;
  // Source occurrence time: the operational clock unless IT overrides it (late delivery).
  let eventAt = v.eventAt ? toLocal(v.eventAt)! : `${simNow(db)}:00.000`;
  if (v.eventType === 'scheduled') {
    const count = (db.prepare('SELECT COUNT(*) c FROM appointments').get() as { c: number }).c;
    externalAppointmentId = nextId(db, 'EPIC-MOCK-APT-', (id) => !!db.prepare('SELECT 1 FROM appointments WHERE external_appointment_id=?').get(id), count);
    start = `${v.date}T${v.time}`;
  } else {
    const appt = db.prepare('SELECT * FROM appointments WHERE id=? AND referral_id=?').get(v.appointmentId, v.referralId) as AppointmentRow | undefined;
    if (!appt) throw new ValidationError('Appointment not found for this referral');
    externalAppointmentId = appt.external_appointment_id;
    start = v.eventType === 'cancelled' ? appt.scheduled_start : `${v.date}T${v.time}`;
    // The simulated sender's own event clock is monotonic per appointment unless IT overrides it
    // (an override is how late or out-of-order delivery is simulated).
    if (!v.eventAt && eventAt <= appt.last_source_event_at) eventAt = addLocalMs(appt.last_source_event_at, 1);
  }
  const msgCount = (db.prepare('SELECT COUNT(*) c FROM inbound_messages').get() as { c: number }).c;
  const controlId = nextId(db, 'SIM-SIU-', (id) => !!db.prepare('SELECT 1 FROM inbound_messages WHERE message_control_id=?').get(id), msgCount);
  const message: SiuMessage = {
    sendingSystem: SENDING_SYSTEM, receivingSystem: RECEIVING_SYSTEM, controlId, eventType: v.eventType,
    eventAt,
    externalAppointmentId, start, status: v.eventType === 'cancelled' ? 'Cancelled' : 'Booked',
    reasonCategory: v.eventType === 'scheduled' ? null : (v.reasonCategory ?? null),
    reasonText: v.eventType === 'scheduled' ? null : v.reasonText?.trim() || null,
    mrn: sent.patient.mrn, placerOrderId: sent.placer_order_id, correlationId: initial.external_id,
    procedure: sent.order.procedure, rationale: v.rationale?.trim() || null, simulated: true,
  };
  return { raw: buildSiu(message), message };
}

/** IT action: simulate receipt of an appointment message from Epic. */
export function simulateInboundAppointment(db: DB, input: SimulateInput, actor: Actor): InboundResult & { raw: string } {
  requireCapability(actor, 'epic.operate', 'Simulating inbound Epic appointment messages');
  const { raw } = generateSiu(db, input);
  return { ...processInboundSiu(db, raw, actor, input.rationale ?? null), raw };
}
