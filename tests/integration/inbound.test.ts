/**
 * D19 simulated inbound Epic appointment events: acceptance scenarios A–E plus invariants.
 * Appointment events never change readiness, evidence, decisions, holds, tasks or the outbox.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { recordDecision, correctObservation } from '../../src/server/services/mutations';
import { runWorker } from '../../src/server/epic/worker';
import { setFault } from '../../src/server/epic/receiver';
import { generateSiu, processInboundSiu, simulateInboundAppointment, transmittedReferrals } from '../../src/server/epic/inbound';
import { parseSiu } from '../../src/server/epic/siu';
import { appointmentsByReferral } from '../../src/server/appointments-view';
import { queueRows } from '../../src/server/queue-view';
import { workbenchView } from '../../src/server/workbench-view';
import { ForbiddenError, ValidationError, type DB } from '../../src/server/db';
import { AUTH, CLINICAL, INTAKE, IT, assessmentOf, events, loadedDb, obsId, openHolds, openTasks, referralFor, rev } from '../helpers/testdb';

afterEach(() => setFault('none'));

const payload = (e: { payload_json: string }) => JSON.parse(e.payload_json);
const count = (db: DB, table: string, where = '1=1', ...args: unknown[]) => (db.prepare(`SELECT COUNT(*) c FROM ${table} WHERE ${where}`).get(...args) as { c: number }).c;
const appt = (db: DB, referralId: string) => db.prepare("SELECT * FROM appointments WHERE referral_id=? ORDER BY rowid DESC LIMIT 1").get(referralId) as Record<string, string | number | null>;
const view = (db: DB, referralId: string) => {
  const ready = new Map([[referralId, !!assessmentOf(db, referralId).scheduling_eligible]]);
  return appointmentsByReferral(db, ready, referralId).get(referralId)!;
};
const history = (db: DB, referralId: string) => db.prepare('SELECT change, scheduling_ready, open_blockers_json FROM readiness_history WHERE referral_id=? ORDER BY rowid').all(referralId) as { change: string; scheduling_ready: number; open_blockers_json: string }[];
const schedule = (db: DB, referralId: string, date = '2026-10-08', time = '10:30', extra: Record<string, unknown> = {}) =>
  simulateInboundAppointment(db, { referralId, eventType: 'scheduled', date, time, rationale: 'Demo: Epic scheduler booked the visit', ...extra }, IT);

/** Ada (PA required, early EHR receipt with PA pending). */
function adaTransmitted() {
  const db = loadedDb();
  const r = referralFor(db, 'packet-02');
  runWorker(db);
  return { db, r };
}
/** Dalia (no PA) after simulated clinical clearance: scheduling-ready and transmitted. */
function daliaReady() {
  const db = loadedDb();
  const r = referralFor(db, 'packet-05');
  recordDecision(db, r.id, 'clinical', 'cleared', 'Expedited review complete (simulated)', null, CLINICAL, rev(db, r.id));
  runWorker(db);
  return { db, r };
}

describe('Scenario A — early transmission with PA pending (Ada)', () => {
  it('appointment is recorded and displayed while the referral stays not ready; approval then updates readiness and sends the existing outbound update', () => {
    const { db, r } = adaTransmitted();
    expect(events(db, r.id).map((e) => [e.event_type, e.status])).toEqual([['initial', 'acknowledged']]);
    expect(transmittedReferrals(db).map((x) => x.fixtureKey)).toContain('packet-02');

    const before = { a: assessmentOf(db, r.id), evals: count(db, 'evaluations', 'referral_id=?', r.id), epic: count(db, 'epic_events'), tasks: openTasks(db, r.id), holds: openHolds(db, r.id), revision: rev(db, r.id), obs: count(db, 'observations'), decisions: count(db, 'decision_events') };
    const res = schedule(db, r.id);
    expect(res.status).toBe('accepted');
    expect(res.ackCode).toBe('AA');

    // Accepting the appointment changed nothing on the Northpoint side.
    expect(assessmentOf(db, r.id)).toEqual(before.a);
    expect(count(db, 'evaluations', 'referral_id=?', r.id)).toBe(before.evals);
    expect(count(db, 'epic_events')).toBe(before.epic);
    expect(openTasks(db, r.id)).toEqual(before.tasks);
    expect(openHolds(db, r.id)).toEqual(before.holds);
    expect(rev(db, r.id)).toBe(before.revision);
    expect(count(db, 'observations')).toBe(before.obs);
    expect(count(db, 'decision_events')).toBe(before.decisions);

    const v = view(db, r.id);
    expect(v.start).toBe('2026-10-08T10:30');
    expect(v.display).toBe('scheduled_blocked');
    expect(v.daysUntil).toBe(7);
    expect(v.businessDaysUntil).toBe(5);
    expect(v.history[0].readyAtEvent).toBe(false);
    expect(v.history[0].blockersAtEvent).toEqual(['PA_PENDING']);
    expect(assessmentOf(db, r.id).scheduling_eligible).toBe(0);
    expect(assessmentOf(db, r.id).pa_state).toBe('pending');

    // Workqueue row and workspace show it, with the outstanding authorization blocker.
    const row = queueRows(db, 'referrals').find((x) => x.id === r.id)!;
    expect(row.appointment?.display).toBe('scheduled_blocked');
    expect(row.blockers.map((b) => b.code)).toContain('PA_PENDING');
    const wb = workbenchView(db, r.id, 'intake')!;
    expect(wb.appointments).toHaveLength(1);
    expect(JSON.stringify(wb)).not.toContain('SIU^S12'); // raw messages stay IT-only
    expect(wb.technical).toBeNull();
    expect(wb.timeline.some((t) => /Epic appointment scheduled for 2026-10-08 10:30 \(simulated; referral was not Ready to Schedule\)/.test(t.headline))).toBe(true);
    expect(workbenchView(db, r.id, 'it')!.technical!.inbound).toHaveLength(1);

    recordDecision(db, r.id, 'payer', 'approved', 'Simulated payer approval', 'SIM-AUTH-0002', AUTH, rev(db, r.id));
    runWorker(db);
    expect(assessmentOf(db, r.id).scheduling_eligible).toBe(1);
    const ev = events(db, r.id);
    expect(ev.map((e) => [e.event_type, e.status])).toEqual([['initial', 'acknowledged'], ['auth_approved', 'acknowledged']]);
    expect(payload(ev[1]).scheduling_eligible).toBe(true);
    expect(view(db, r.id).display).toBe('scheduled_ready');
    expect(history(db, r.id).map((h) => h.change)).toEqual(['initial', 'became_ready']);
    // The event's readiness snapshot is historical: it still says PA was outstanding when booked.
    expect(view(db, r.id).history[0].blockersAtEvent).toEqual(['PA_PENDING']);
  });
});

describe('Scenario B — no authorization required (Dalia)', () => {
  it('ready referral sends the not_required initial message; inbound appointment shows scheduled and ready', () => {
    const { db, r } = daliaReady();
    expect(assessmentOf(db, r.id).scheduling_eligible).toBe(1);
    const ev = events(db, r.id);
    expect(ev).toHaveLength(1);
    expect(payload(ev[0]).pa.state).toBe('not_required');
    expect(payload(ev[0]).scheduling_eligible).toBe(true);
    expect(schedule(db, r.id).status).toBe('accepted');
    const v = view(db, r.id);
    expect(v.display).toBe('scheduled_ready');
    expect(v.history[0].readyAtEvent).toBe(true);
    expect(v.history[0].blockersAtEvent).toEqual([]);
  });
});

describe('Scenario C — readiness regression after scheduling', () => {
  it('appointment remains, readiness becomes blocked, new blocker visible, hold update sent', () => {
    const { db, r } = daliaReady();
    schedule(db, r.id);
    const st = obsId(db, r.id, 'benefits:0', 'benefits.status');
    correctObservation(db, r.id, st, 'inactive', 'Payer portal now shows coverage inactive (test)', INTAKE, rev(db, r.id));
    runWorker(db);
    expect(appt(db, r.id).status).toBe('scheduled');
    expect(assessmentOf(db, r.id).scheduling_eligible).toBe(0);
    expect(openHolds(db, r.id)).toContain('COVERAGE_INACTIVE');
    const v = view(db, r.id);
    expect(v.display).toBe('scheduled_blocked');
    const row = queueRows(db, 'referrals').find((x) => x.id === r.id)!;
    expect(row.blockers.map((b) => b.code)).toContain('COVERAGE_INACTIVE');
    const ev = events(db, r.id);
    expect(ev.map((e) => e.event_type)).toEqual(['initial', 'hold_update']);
    expect(payload(ev[1]).hold_action).toBe('hold');
    expect(ev[1].status).toBe('acknowledged');
    const h = history(db, r.id);
    expect(h.map((x) => x.change)).toEqual(['initial', 'became_ready', 'became_blocked']);
    expect(JSON.parse(h[2].open_blockers_json)).toContain('COVERAGE_INACTIVE');
  });
});

describe('Scenario D — rescheduling and cancellation', () => {
  it('reschedule changes the current date and keeps history; cancellation keeps status and the explicit reason', () => {
    const { db, r } = adaTransmitted();
    const first = schedule(db, r.id);
    const a = appt(db, r.id);
    const re = simulateInboundAppointment(db, { referralId: r.id, eventType: 'rescheduled', appointmentId: String(a.id), date: '2026-10-12', time: '09:00', reasonCategory: 'authorization_unresolved', reasonText: 'PA still pending at the payer' }, IT);
    expect(re.status).toBe('accepted');
    let v = view(db, r.id);
    expect(v.start).toBe('2026-10-12T09:00');
    expect(v.originalStart).toBe('2026-10-08T10:30');
    expect(v.display).toBe('rescheduled_blocked');
    expect(v.rescheduleCount).toBe(1);
    expect(v.history.map((e) => [e.eventType, e.startBefore, e.startAfter])).toEqual([['scheduled', null, '2026-10-08T10:30'], ['rescheduled', '2026-10-08T10:30', '2026-10-12T09:00']]);
    expect(v.history[1].readinessAttributed).toBe(true);
    expect(count(db, 'appointments')).toBe(1);

    const c = simulateInboundAppointment(db, { referralId: r.id, eventType: 'cancelled', appointmentId: String(a.id), reasonCategory: 'patient_request', reasonText: 'Patient travelling' }, IT);
    expect(c.status).toBe('accepted');
    v = view(db, r.id);
    expect(v.status).toBe('cancelled');
    expect(v.display).toBe('cancelled');
    expect(v.history).toHaveLength(3);
    expect(v.history[2]).toMatchObject({ eventType: 'cancelled', reasonCategory: 'patient_request', reasonText: 'Patient travelling', readinessAttributed: false, startAfter: '2026-10-12T09:00' });
    // First scheduled time is preserved.
    expect(appt(db, r.id).first_message_id).toBe(first.messageId);
    // A cancelled appointment accepts no further change; a new booking is allowed.
    const after = simulateInboundAppointment(db, { referralId: r.id, eventType: 'rescheduled', appointmentId: String(a.id), date: '2026-10-20', time: '09:00' }, IT);
    expect(after.status).toBe('rejected');
    expect(schedule(db, r.id, '2026-10-21', '08:15').status).toBe('accepted');
    expect(view(db, r.id).start).toBe('2026-10-21T08:15');
  });

  it('a reason is never inferred: a cancellation without a category is not readiness-attributed', () => {
    const { db, r } = adaTransmitted();
    schedule(db, r.id);
    const a = appt(db, r.id);
    simulateInboundAppointment(db, { referralId: r.id, eventType: 'cancelled', appointmentId: String(a.id) }, IT);
    const e = view(db, r.id).history[1];
    expect(e).toMatchObject({ reasonCategory: null, reasonText: null, readinessAttributed: false });
    // ...even though PA was outstanding at the time (recorded separately as a fact).
    expect(e.blockersAtEvent).toContain('PA_PENDING');
  });
});

describe('Scenario E — integration reliability', () => {
  it('duplicate message is idempotent: same ACK, no second appointment', () => {
    const { db, r } = adaTransmitted();
    const { raw } = generateSiu(db, { referralId: r.id, eventType: 'scheduled', date: '2026-10-08', time: '10:30' });
    const one = processInboundSiu(db, raw, IT);
    const two = processInboundSiu(db, raw, IT);
    expect(one.status).toBe('accepted');
    expect(two.status).toBe('duplicate');
    expect(two.ack).toBe(one.ack);
    expect(count(db, 'appointments')).toBe(1);
    expect(count(db, 'appointment_events')).toBe(1);
    expect(count(db, 'inbound_messages')).toBe(2); // both receipts retained
    // Same control ID with a different payload is flagged, not applied.
    const changed = processInboundSiu(db, raw.replace('202610081030', '202610091030'), IT);
    expect(changed.status).toBe('duplicate');
    expect(changed.error).toMatch(/different payload/);
    expect(view(db, r.id).start).toBe('2026-10-08T10:30');
    // A new control ID booking the same appointment ID creates no duplicate either: a replay with the
    // same event time is out of order; a later one is rejected as already booked.
    const again = processInboundSiu(db, raw.replace(/SIM-SIU-\d+/, 'SIM-SIU-REPLAY'), IT);
    expect(again.status).toBe('out_of_order');
    const later = processInboundSiu(db, raw.replace(/SIM-SIU-\d+/, 'SIM-SIU-REPLAY2').replace(/EVN\|S12\|\d{4}/, 'EVN|S12|2099'), IT);
    expect(later.status).toBe('rejected');
    expect(later.error).toMatch(/already recorded; no duplicate created/);
    expect(count(db, 'appointments')).toBe(1);
    expect(count(db, 'appointment_events')).toBe(1);
  });

  it('invalid or unmatched referral references are rejected visibly and retained', () => {
    const { db, r } = adaTransmitted();
    const { raw, message } = generateSiu(db, { referralId: r.id, eventType: 'scheduled', date: '2026-10-08', time: '10:30' });
    const bad = processInboundSiu(db, raw.replace(message.correlationId, 'EPIC-MOCK-ORD-99999'), IT);
    expect(bad.status).toBe('rejected');
    expect(bad.ackCode).toBe('AE');
    expect(bad.error).toMatch(/Unmatched referral reference/);
    expect(bad.referralId).toBeNull();
    const stored = db.prepare('SELECT status, error, raw_message FROM inbound_messages WHERE id=?').get(bad.messageId) as { status: string; error: string; raw_message: string };
    expect(stored.status).toBe('rejected');
    expect(stored.raw_message).toContain('EPIC-MOCK-ORD-99999');
    expect(count(db, 'appointments')).toBe(0);
    // Patient reference mismatch and malformed messages.
    const { raw: raw2 } = generateSiu(db, { referralId: r.id, eventType: 'scheduled', date: '2026-10-08', time: '10:30' });
    const mrn = parseSiu(raw2).mrn!;
    expect(processInboundSiu(db, raw2.replace(`PID|1||${mrn}`, 'PID|1||WRONG-MRN'), IT).error).toMatch(/Patient reference/);
    expect(processInboundSiu(db, 'hello', IT)).toMatchObject({ status: 'rejected', ackCode: 'AR' });
    const noAppt = processInboundSiu(db, raw2.replace(/SIM-SIU-\d+/, 'SIM-SIU-X1').replace(/SCH\|\|[^|]*/, 'SCH||'), IT);
    expect(noAppt.status).toBe('rejected');
    expect(noAppt.error).toMatch(/external appointment ID/);
    // Referral never transmitted: the simulator refuses to generate a message.
    expect(() => generateSiu(db, { referralId: referralFor(db, 'packet-01').id, eventType: 'scheduled', date: '2026-10-08', time: '10:30' })).toThrow(ValidationError);
    // Appointment start before the operational simulation date.
    expect(schedule(db, r.id, '2026-09-30').status).toBe('rejected');
  });

  it('older or out-of-order events cannot overwrite a newer appointment state', () => {
    const { db, r } = adaTransmitted();
    schedule(db, r.id, '2026-10-08', '10:30', { eventAt: '2026-10-01T09:00:00.000Z' });
    const a = appt(db, r.id);
    const newer = simulateInboundAppointment(db, { referralId: r.id, eventType: 'rescheduled', appointmentId: String(a.id), date: '2026-10-15', time: '11:00', eventAt: '2026-10-01T12:00:00.000Z' }, IT);
    expect(newer.status).toBe('accepted');
    const older = simulateInboundAppointment(db, { referralId: r.id, eventType: 'rescheduled', appointmentId: String(a.id), date: '2026-10-09', time: '08:00', eventAt: '2026-10-01T10:00:00.000Z' }, IT);
    expect(older.status).toBe('out_of_order');
    expect(older.error).toMatch(/not newer/);
    expect(view(db, r.id).start).toBe('2026-10-15T11:00');
    // An older cancellation is also not applied.
    const oldCancel = simulateInboundAppointment(db, { referralId: r.id, eventType: 'cancelled', appointmentId: String(a.id), eventAt: '2026-10-01T11:00:00.000Z' }, IT);
    expect(oldCancel.status).toBe('out_of_order');
    expect(view(db, r.id).status).toBe('rescheduled');
    expect(count(db, 'appointment_events')).toBe(2);
    expect(count(db, 'inbound_messages')).toBe(4);
  });

  it('audit records carry acting role, simulated provenance and outcome', () => {
    const { db, r } = adaTransmitted();
    const res = schedule(db, r.id);
    const rows = db.prepare("SELECT actor, action, after_json, reason FROM audit_events WHERE action LIKE 'inbound.%' OR action LIKE 'appointment.%' ORDER BY rowid").all() as { actor: string; action: string; after_json: string; reason: string | null }[];
    expect(rows.map((x) => x.action)).toEqual(['inbound.accepted', 'appointment.scheduled']);
    expect(JSON.parse(rows[0].after_json)).toMatchObject({ role: 'it', simulated: true, sim_date: '2026-10-01', control_id: res.controlId });
    expect(rows[0].actor).toBe(IT.name);
    expect(rows[0].reason).toMatch(/Epic scheduler booked/);
    const m = db.prepare('SELECT actor_role, simulated, sim_date, received_at, source_event_at, ack_message FROM inbound_messages WHERE id=?').get(res.messageId) as Record<string, string | number>;
    expect(m).toMatchObject({ actor_role: 'it', simulated: 1, sim_date: '2026-10-01' });
    expect(String(m.ack_message)).toMatch(/MSA\|AA\|/);
  });

  it('only IT may generate or submit simulated inbound messages', () => {
    const { db, r } = adaTransmitted();
    const { raw } = generateSiu(db, { referralId: r.id, eventType: 'scheduled', date: '2026-10-08', time: '10:30' });
    for (const actor of [INTAKE, CLINICAL, AUTH]) {
      expect(() => simulateInboundAppointment(db, { referralId: r.id, eventType: 'scheduled', date: '2026-10-08', time: '10:30' }, actor)).toThrow(ForbiddenError);
      expect(() => processInboundSiu(db, raw, actor)).toThrow(ForbiddenError);
    }
    expect(count(db, 'inbound_messages')).toBe(0);
  });

  it('message history, appointment events and readiness history are immutable', () => {
    const { db, r } = adaTransmitted();
    schedule(db, r.id);
    expect(() => db.prepare("UPDATE inbound_messages SET status='rejected'").run()).toThrow(/immutable/);
    expect(() => db.prepare('DELETE FROM appointment_events').run()).toThrow(/immutable/);
    expect(() => db.prepare('DELETE FROM readiness_history').run()).toThrow(/immutable/);
  });
});

describe('SIU message format', () => {
  it('round-trips, escapes delimiters and carries the required fields', () => {
    const { db, r } = adaTransmitted();
    const { raw, message } = generateSiu(db, { referralId: r.id, eventType: 'scheduled', date: '2026-10-08', time: '10:30', rationale: 'Test | with ^ delimiters' });
    const segs = raw.split('\r');
    expect(segs.map((s) => s.slice(0, 3))).toEqual(['MSH', 'EVN', 'SCH', 'PID', 'ORC', 'AIS', 'ZSI']);
    expect(segs[0]).toMatch(/^MSH\|\^~\\&\|EPIC_MOCK\|NRH\|NORTHPOINT_WORKBENCH\|NRH_CARDIOLOGY\|\d{14}\|\|SIU\^S12\|SIM-SIU-\d+\|T\|2\.5\.1$/);
    expect(segs[6]).toContain('Test \\F\\ with \\S\\ delimiters');
    expect(segs[6].startsWith('ZSI|SIMULATED|')).toBe(true);
    const back = parseSiu(raw);
    expect(back).toEqual(message);
    expect(back.correlationId).toMatch(/^EPIC-MOCK-ORD-/);
    expect(back.placerOrderId).toMatch(/^NPW-/);
  });
});

describe('readiness history', () => {
  it('every loaded referral has an initial readiness row; unchanged re-evaluations append nothing', () => {
    const db = loadedDb();
    expect(count(db, 'readiness_history', "change='initial'")).toBe(10);
    expect(count(db, 'readiness_history')).toBe(10);
    const r = referralFor(db, 'packet-02');
    runWorker(db); // outbox activity does not change readiness
    expect(history(db, r.id)).toHaveLength(1);
  });
});
