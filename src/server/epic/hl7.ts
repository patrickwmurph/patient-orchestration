/**
 * Illustrative HL7 v2-style text (NOT a certified interface or an actual Epic mapping).
 * MSH, PID (verified identity), ORC/OBR (stress echo order), custom ZPA (PA state,
 * reference, scheduling eligibility). Delimiters in data are escaped.
 */
export interface EpicPayload {
  message_type: 'initial' | 'auth_approved' | 'hold_update';
  work_item: string;
  receiving_system: string;
  referral_id: string;
  fixture_key: string;
  placer_order_id: string;
  external_order_id: string | null;
  patient: { name: string | null; dob: string | null; mrn: string | null; member_id: string | null };
  order: { procedure: string | null; indication: string | null; provider: string | null; signed_date: string | null };
  clinical_priority: string;
  exact_plan: string | null;
  pa: { requirement: string; state: string; reference: string | null };
  scheduling_eligible: boolean;
  scheduling_hold: boolean;
  /** For hold_update messages: explicit receiver instruction. */
  hold_action: 'hold' | 'release' | null;
  hold_reasons: string[];
  early_ehr_policy_reference: string | null;
  gates_checked: { gate: string; pass: boolean; detail: string }[];
  generated_at: string;
  simulated: true;
}

export function hl7Escape(s: string | null | undefined): string {
  return (s ?? '')
    .replace(/\\/g, '\\E\\')
    .replace(/\|/g, '\\F\\')
    .replace(/\^/g, '\\S\\')
    .replace(/&/g, '\\T\\')
    .replace(/~/g, '\\R\\')
    .replace(/[\r\n]+/g, ' ');
}

const ts = (iso: string) => iso.replace(/[-:TZ.]/g, '').slice(0, 14);

export function buildHl7(p: EpicPayload, controlId: string): string {
  const e = hl7Escape;
  const [first, ...rest] = (p.patient.name ?? '').split(' ');
  const last = rest.join(' ');
  const orc =
    p.message_type === 'initial'
      ? `ORC|NW|${e(p.placer_order_id)}|||SC`
      : `ORC|XO|${e(p.placer_order_id)}|${e(p.external_order_id)}||SC`;
  return [
    `MSH|^~\\&|NORTHPOINT_WORKBENCH|NRH_CARDIOLOGY|EPIC_MOCK|NRH|${ts(p.generated_at)}||ORM^O01|${e(controlId)}|T|2.5.1`,
    `PID|1||${e(p.patient.mrn)}^^^NRH^MR||${e(last)}^${e(first)}||${(p.patient.dob ?? '').replace(/-/g, '')}`,
    orc,
    `OBR|1|${e(p.placer_order_id)}|${e(p.external_order_id)}|STRESSECHO^${e(p.order.procedure)}^L|||||||||${e(p.order.indication)}||||${e(p.order.provider)}`,
    `ZPA|${e(p.pa.requirement)}|${e(p.pa.state)}|${e(p.pa.reference)}|${p.scheduling_eligible ? 'Y' : 'N'}|${p.scheduling_hold ? 'SCHEDULING_HOLD' : 'NO_HOLD'}|${e(p.early_ehr_policy_reference)}|${e(p.hold_reasons.join('; '))}|${p.hold_action ? p.hold_action.toUpperCase() : ''}|SIMULATED`,
  ].join('\r');
}

export function buildAck(controlId: string, externalId: string, nowIso: string): string {
  return [`MSH|^~\\&|EPIC_MOCK|NRH|NORTHPOINT_WORKBENCH|NRH_CARDIOLOGY|${ts(nowIso)}||ACK^O01|ACK-${hl7Escape(controlId)}|T|2.5.1`, `MSA|AA|${hl7Escape(controlId)}|Accepted as ${hl7Escape(externalId)} (mock)`].join('\r');
}
