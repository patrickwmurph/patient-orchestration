/**
 * Mock Epic receiver. Simulates the remote system: deduplicates by idempotency key
 * (same key -> same external ID and ACK), records the received work item with its
 * scheduling hold, and supports fault injection (failure before acceptance; timeout
 * after acceptance). Uses its own transaction, separate from the sender.
 */
import { type DB, nowIso } from '../db';
import { buildAck, type EpicPayload } from './hl7';

export type Fault = 'none' | 'fail_next' | 'timeout_after_accept_next';
const g = globalThis as unknown as { __epicFault?: Fault };
export const getFault = (): Fault => g.__epicFault ?? 'none';
export const setFault = (f: Fault) => {
  g.__epicFault = f;
};

export class ReceiverError extends Error {
  constructor(message: string, public accepted: boolean) {
    super(message);
  }
}

export interface ReceiverAck { externalId: string; ack: string; duplicate: boolean }

export function receive(db: DB, key: string, payload: EpicPayload): ReceiverAck {
  const fault = getFault();
  if (fault === 'fail_next') {
    setFault('none');
    throw new ReceiverError('Mock receiver unavailable (simulated connection failure; not accepted)', false);
  }
  const result = db.transaction((): ReceiverAck => {
    const existing = db.prepare('SELECT external_id, ack_message FROM epic_receipts WHERE idempotency_key=?').get(key) as { external_id: string; ack_message: string } | undefined;
    if (existing) return { externalId: existing.external_id, ack: existing.ack_message, duplicate: true };
    let externalId: string;
    if (payload.message_type === 'initial') {
      const n = (db.prepare('SELECT COUNT(*) c FROM epic_receipts').get() as { c: number }).c + 1;
      externalId = `EPIC-MOCK-ORD-${String(n).padStart(5, '0')}`;
    } else {
      if (!payload.external_order_id) throw new ReceiverError('Update rejected: missing external order correlation', false);
      externalId = payload.external_order_id;
    }
    const ack = buildAck(key, externalId, nowIso());
    db.prepare('INSERT INTO epic_receipts(idempotency_key, external_id, received_payload, ack_message, received_at) VALUES (?,?,?,?,?)').run(
      key, externalId, JSON.stringify({ ...payload, receiver_work_item: { external_order_id: externalId, scheduling_hold: payload.scheduling_hold, scheduling_eligible: payload.scheduling_eligible } }), ack, nowIso(),
    );
    return { externalId, ack, duplicate: false };
  })();
  if (fault === 'timeout_after_accept_next') {
    setFault('none');
    throw new ReceiverError('Timeout waiting for ACK (simulated; receiver had accepted the message)', true);
  }
  return result;
}
