/**
 * Simplified HL7 v2 SIU-style scheduling message (D19). Illustrative only: NOT a certified
 * interface and NOT an actual Epic mapping. Segments:
 *   MSH  sending/receiving system, message type SIU^S12|S13|S15, control ID
 *   EVN  event type code, EVN-2 source event OCCURRENCE time, Northpoint local wall-clock
 *        (D20; fractional seconds kept for ordering). Receipt time is recorded separately.
 *   SCH  SCH-2 filler (external) appointment ID, SCH-6 event reason (category^text),
 *        SCH-11.4 appointment start, SCH-25 filler status (Booked | Cancelled)
 *   PID  PID-3 MRN (patient reference)
 *   ORC  ORC-2 placer order (NPW-…), ORC-3 filler order (external order ID) = referral correlation
 *   AIS  AIS-3 procedure, AIS-4 start
 *   ZSI  custom: SIMULATED flag and simulation rationale
 * Delimiters in data are escaped with the same rules as the outbound messages.
 */
import { z } from 'zod';
import { hl7Escape } from './hl7';

export type AppointmentEventType = 'scheduled' | 'rescheduled' | 'cancelled';
export const EVENT_CODE: Record<AppointmentEventType, 'S12' | 'S13' | 'S15'> = { scheduled: 'S12', rescheduled: 'S13', cancelled: 'S15' };
const CODE_EVENT: Record<string, AppointmentEventType> = { S12: 'scheduled', S13: 'rescheduled', S15: 'cancelled' };

/** Explicit reason categories a simulated source may send. Absent = not stated (never inferred). */
export const REASON_CATEGORIES = ['authorization_unresolved', 'documents_unresolved', 'patient_request', 'provider_or_clinic', 'other', 'unknown'] as const;
export type ReasonCategory = (typeof REASON_CATEGORIES)[number];

export const SENDING_SYSTEM = 'EPIC_MOCK';
export const RECEIVING_SYSTEM = 'NORTHPOINT_WORKBENCH';

export interface SiuMessage {
  sendingSystem: string;
  receivingSystem: string;
  controlId: string;
  eventType: AppointmentEventType;
  /** Source event occurrence time (EVN-2), Northpoint local wall-clock `YYYY-MM-DDTHH:MM:SS.mmm` (D20). */
  eventAt: string;
  externalAppointmentId: string;
  /** Appointment start, local wall-clock time YYYY-MM-DDTHH:MM. */
  start: string;
  status: 'Booked' | 'Cancelled';
  reasonCategory: ReasonCategory | null;
  reasonText: string | null;
  mrn: string | null;
  placerOrderId: string | null;
  /** External order ID returned by the mock Epic receiver on the initial message. */
  correlationId: string;
  procedure: string | null;
  rationale: string | null;
  simulated: boolean;
}

/** Local `YYYY-MM-DDTHH:MM:SS.mmm` → HL7 `YYYYMMDDHHMMSS.mmm` (no offset: Northpoint local). */
const tsIso = (local: string) => local.replace(/[-:T]/g, '');
const tsLocal = (local: string) => local.replace(/[-:T]/g, '').slice(0, 12);

export function buildSiu(m: SiuMessage): string {
  const e = hl7Escape;
  const sch = Array<string>(26).fill('');
  sch[0] = 'SCH';
  sch[2] = `${e(m.externalAppointmentId)}^${SENDING_SYSTEM}`;
  sch[6] = m.reasonCategory || m.reasonText ? `${e(m.reasonCategory)}^${e(m.reasonText)}` : '';
  sch[11] = `^^^${tsLocal(m.start)}`;
  sch[25] = m.status;
  return [
    `MSH|^~\\&|${e(m.sendingSystem)}|NRH|${e(m.receivingSystem)}|NRH_CARDIOLOGY|${tsIso(m.eventAt).slice(0, 14)}||SIU^${EVENT_CODE[m.eventType]}|${e(m.controlId)}|T|2.5.1`,
    `EVN|${EVENT_CODE[m.eventType]}|${tsIso(m.eventAt)}`,
    sch.join('|'),
    `PID|1||${e(m.mrn)}^^^NRH^MR`,
    `ORC|SC|${e(m.placerOrderId)}|${e(m.correlationId)}`,
    `AIS|1||STRESSECHO^${e(m.procedure)}^L|${tsLocal(m.start)}`,
    `ZSI|${m.simulated ? 'SIMULATED' : ''}|${e(m.rationale)}`,
  ].join('\r');
}

const unescape = (s: string | undefined) =>
  (s ?? '').replace(/\\F\\/g, '|').replace(/\\S\\/g, '^').replace(/\\T\\/g, '&').replace(/\\R\\/g, '~').replace(/\\E\\/g, '\\');
const blank = (s: string) => (s === '' ? null : s);

function parseTs(v: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d{1,3}))?$/.exec(v);
  if (!m) return null;
  const local = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${(m[7] ?? '0').padEnd(3, '0')}`;
  return new Date(`${local}Z`).toISOString().slice(0, 23) === local ? local : null;
}
function parseLocal(v: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(v);
  if (!m) return null;
  const local = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
  const d = new Date(`${local}:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 16) !== local ? null : local;
}

const parsedSchema = z.object({
  sendingSystem: z.string().min(1, 'MSH-3 sending system is required'),
  receivingSystem: z.literal(RECEIVING_SYSTEM, { error: `MSH-5 receiving system must be ${RECEIVING_SYSTEM}` }),
  controlId: z.string().min(1, 'MSH-10 message control ID is required').max(64),
  eventType: z.enum(['scheduled', 'rescheduled', 'cancelled'], { error: 'MSH-9 must be SIU^S12, SIU^S13 or SIU^S15' }),
  eventAt: z.string({ error: 'EVN-2 event timestamp is missing or invalid' }),
  externalAppointmentId: z.string().min(1, 'SCH-2 external appointment ID is required').max(64),
  start: z.string({ error: 'SCH-11 appointment start is missing or invalid (YYYYMMDDHHMM)' }),
  status: z.enum(['Booked', 'Cancelled'], { error: 'SCH-25 status must be Booked or Cancelled' }),
  reasonCategory: z.enum(REASON_CATEGORIES, { error: `SCH-6 reason category must be one of ${REASON_CATEGORIES.join(', ')}` }).nullable(),
  reasonText: z.string().max(500).nullable(),
  mrn: z.string().nullable(),
  placerOrderId: z.string().nullable(),
  correlationId: z.string({ error: 'ORC-3 referral correlation (external order ID) is required' }).min(1, 'ORC-3 referral correlation (external order ID) is required'),
  procedure: z.string().nullable(),
  rationale: z.string().nullable(),
  simulated: z.literal(true, { error: 'ZSI-1 must mark the message SIMULATED' }),
});

export class SiuParseError extends Error {
  constructor(message: string, public partial: Partial<SiuMessage>) {
    super(message);
  }
}

/** Parse and validate. Throws SiuParseError with whatever could be read (for the IT log). */
export function parseSiu(raw: string): SiuMessage {
  const segs = raw.replace(/\r\n|\n/g, '\r').split('\r').filter((s) => s.trim() !== '');
  const seg = (id: string) => segs.find((s) => s.startsWith(`${id}|`))?.split('|');
  const msh = seg('MSH');
  const partial: Partial<SiuMessage> = {};
  if (!msh) throw new SiuParseError('Not an HL7 message: MSH segment missing', partial);
  // MSH-1 is the field separator itself, so MSH-n is index n-1.
  const msgType = msh[8] ?? '';
  partial.sendingSystem = unescape(msh[2]);
  partial.receivingSystem = unescape(msh[4]);
  partial.controlId = unescape(msh[9]);
  const code = msgType.startsWith('SIU^') ? msgType.slice(4) : '';
  partial.eventType = CODE_EVENT[code];
  const evn = seg('EVN');
  const sch = seg('SCH');
  const pid = seg('PID');
  const orc = seg('ORC');
  const ais = seg('AIS');
  const zsi = seg('ZSI');
  const missing = [!evn && 'EVN', !sch && 'SCH', !orc && 'ORC'].filter(Boolean);
  if (partial.eventType && missing.length) throw new SiuParseError(`Required segment(s) missing: ${missing.join(', ')}`, partial);
  if (sch) {
    partial.externalAppointmentId = unescape(sch[2]?.split('^')[0]);
    const [cat, text] = (sch[6] ?? '').split('^');
    partial.reasonCategory = blank(unescape(cat)) as ReasonCategory | null;
    partial.reasonText = blank(unescape(text));
    partial.start = parseLocal((sch[11] ?? '').split('^')[3] ?? '') ?? undefined;
    partial.status = sch[25] as SiuMessage['status'];
  }
  if (evn) partial.eventAt = parseTs(evn[2] ?? '') ?? undefined;
  partial.mrn = pid ? blank(unescape(pid[3]?.split('^')[0])) : null;
  if (orc) {
    partial.placerOrderId = blank(unescape(orc[2]));
    partial.correlationId = unescape(orc[3]);
  }
  partial.procedure = ais ? blank(unescape(ais[3]?.split('^')[1])) : null;
  partial.simulated = zsi?.[1] === 'SIMULATED';
  partial.rationale = zsi ? blank(unescape(zsi[2])) : null;
  const r = parsedSchema.safeParse(partial);
  if (!r.success) throw new SiuParseError(r.error.issues.map((i) => i.message).join('; '), partial);
  const m = r.data as SiuMessage;
  if ((m.eventType === 'cancelled') !== (m.status === 'Cancelled')) throw new SiuParseError(`SCH-25 status ${m.status} is inconsistent with ${EVENT_CODE[m.eventType]}`, partial);
  return m;
}

export function buildInboundAck(controlId: string, code: 'AA' | 'AE' | 'AR', text: string, nowIso: string, trigger: string = 'S12'): string {
  const ts = nowIso.replace(/[-:TZ.]/g, '').slice(0, 14);
  return [`MSH|^~\\&|${RECEIVING_SYSTEM}|NRH_CARDIOLOGY|${SENDING_SYSTEM}|NRH|${ts}||ACK^${trigger}|ACK-${hl7Escape(controlId)}|T|2.5.1`, `MSA|${code}|${hl7Escape(controlId)}|${hl7Escape(text)} (mock)`].join('\r');
}
