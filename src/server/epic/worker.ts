/**
 * Single-process outbox worker. Claims are serialized (in-process lock + transactional
 * status claim). No network inside DB transactions. Never marks delivered before ACK.
 * Bounded automatic retries; after that, IT owns a manual retry (audited).
 */
import { config } from '../config';
import { type DB, nowIso, uuid } from '../db';
import { audit } from '../services/audit';
import { epicGateView, reconcileEpic, type EventRow } from './outbox';
import { receive, ReceiverError } from './receiver';
import type { EpicPayload } from './hl7';

const g = globalThis as unknown as { __epicWorkerBusy?: boolean };

export interface DispatchResult { key: string; outcome: 'acknowledged' | 'failed' | 'held' | 'skipped'; detail: string }

function attemptsCount(db: DB, eventId: string): number {
  return (db.prepare('SELECT COUNT(*) c FROM epic_attempts WHERE event_id=?').get(eventId) as { c: number }).c;
}

function claimNext(db: DB, onlyEventId?: string): { event: EventRow; attemptNo: number; attemptId: string } | { held: DispatchResult } | null {
  return db.transaction(() => {
    const now = nowIso();
    const rows = (onlyEventId
      ? db.prepare("SELECT * FROM epic_events WHERE id=? AND status IN ('queued','failed')").all(onlyEventId)
      : db.prepare("SELECT * FROM epic_events WHERE status IN ('queued','failed') AND next_attempt_at IS NOT NULL AND next_attempt_at<=? ORDER BY created_at, rowid").all(now)) as EventRow[];
    for (const e of rows) {
      const view = epicGateView(db, e.referral_id);
      // Recheck gates immediately before dispatch.
      if (e.event_type !== 'hold_update' && !e.first_dispatched_at) {
        const ok = e.event_type === 'initial' ? view?.initialAllowed : view?.approvalAllowed;
        if (!ok) {
          db.prepare("UPDATE epic_events SET status='held', last_error=? WHERE id=?").run('Gates failed at pre-dispatch recheck', e.id);
          audit(db, { referralId: e.referral_id, actor: 'epic-worker', entityType: 'epic_event', entityId: e.id, action: 'epic.event_held', reason: 'Gates failed at pre-dispatch recheck' });
          return { held: { key: e.idempotency_key, outcome: 'held' as const, detail: 'gates failed at pre-dispatch recheck' } };
        }
      }
      if (e.event_type !== 'initial') {
        const initial = db.prepare("SELECT status FROM epic_events WHERE referral_id=? AND event_type='initial'").get(e.referral_id) as { status: string } | undefined;
        if (initial?.status !== 'acknowledged') continue; // updates wait for initial ACK
      }
      const attemptNo = attemptsCount(db, e.id) + 1;
      const attemptId = uuid();
      db.prepare("UPDATE epic_events SET status='sending', first_dispatched_at=COALESCE(first_dispatched_at, ?), next_attempt_at=NULL WHERE id=?").run(now, e.id);
      db.prepare('INSERT INTO epic_attempts(id, event_id, attempt_no, started_at) VALUES (?,?,?,?)').run(attemptId, e.id, attemptNo, now);
      return { event: { ...e, first_dispatched_at: e.first_dispatched_at ?? now }, attemptNo, attemptId };
    }
    return null;
  })();
}

function dispatchOne(db: DB, onlyEventId?: string): DispatchResult | null {
  const claim = claimNext(db, onlyEventId);
  if (!claim) return null;
  if ('held' in claim) return claim.held;
  const { event, attemptNo, attemptId } = claim;
  const payload = JSON.parse(event.payload_json) as EpicPayload;
  try {
    const r = receive(db, event.idempotency_key, payload); // "network" call, outside sender transaction
    db.transaction(() => {
      const now = nowIso();
      db.prepare('UPDATE epic_attempts SET finished_at=?, outcome=?, ack_message=? WHERE id=?').run(now, r.duplicate ? 'acknowledged_duplicate' : 'acknowledged', r.ack, attemptId);
      db.prepare("UPDATE epic_events SET status='acknowledged', acknowledged_at=?, external_id=?, last_error=NULL WHERE id=?").run(now, r.externalId, event.id);
      audit(db, { referralId: event.referral_id, actor: 'epic-worker', entityType: 'epic_event', entityId: event.id, action: 'epic.acknowledged', after: { key: event.idempotency_key, external_id: r.externalId, duplicate: r.duplicate, attempt: attemptNo } });
      reconcileEpic(db, event.referral_id, 'epic-worker'); // e.g. approval arrived while initial was in flight
    })();
    return { key: event.idempotency_key, outcome: 'acknowledged', detail: `${r.externalId}${r.duplicate ? ' (duplicate key; same external ID returned)' : ''}` };
  } catch (err) {
    const msg = (err as Error).message;
    const accepted = err instanceof ReceiverError && err.accepted;
    db.transaction(() => {
      const now = nowIso();
      const exhausted = attemptNo >= config.epic.maxAutoAttempts;
      db.prepare('UPDATE epic_attempts SET finished_at=?, outcome=?, error=? WHERE id=?').run(now, accepted ? 'timeout' : 'error', msg, attemptId);
      db.prepare("UPDATE epic_events SET status='failed', last_error=?, next_attempt_at=? WHERE id=?").run(
        `${msg}${exhausted ? ' — automatic retries exhausted; IT manual retry required' : ''}`,
        exhausted ? null : new Date(Date.now() + config.epic.retryBackoffMs * attemptNo).toISOString(),
        event.id,
      );
      audit(db, { referralId: event.referral_id, actor: 'epic-worker', entityType: 'epic_event', entityId: event.id, action: 'epic.delivery_failed', after: { key: event.idempotency_key, attempt: attemptNo, error: msg, owner: 'IT / Integrations', exhausted } });
    })();
    return { key: event.idempotency_key, outcome: 'failed', detail: msg };
  }
}

/** Dispatch all due events once. Serialized: concurrent calls return immediately. */
export function runWorker(db: DB, max = 50): DispatchResult[] {
  if (g.__epicWorkerBusy) return [];
  g.__epicWorkerBusy = true;
  const out: DispatchResult[] = [];
  try {
    for (let i = 0; i < max; i++) {
      const r = dispatchOne(db);
      if (!r) break;
      out.push(r);
    }
  } finally {
    g.__epicWorkerBusy = false;
  }
  return out;
}

/** IT manual retry of a failed event (audited). */
export function manualRetry(db: DB, eventId: string, actor: string): DispatchResult {
  const e = db.prepare('SELECT * FROM epic_events WHERE id=?').get(eventId) as EventRow | undefined;
  if (!e) throw new Error('Event not found');
  if (e.status !== 'failed') throw new Error(`Only failed events can be retried (status ${e.status})`);
  audit(db, { referralId: e.referral_id, actor, entityType: 'epic_event', entityId: e.id, action: 'epic.manual_retry', reason: 'IT manual retry' });
  return dispatchOne(db, eventId) ?? { key: e.idempotency_key, outcome: 'skipped', detail: 'Not dispatchable (waiting for initial ACK)' };
}

/** Process-level auto-dispatch loop (started from instrumentation in the Next server). */
export function startWorkerLoop(getDb: () => DB): void {
  const gg = globalThis as unknown as { __epicLoop?: NodeJS.Timeout };
  if (gg.__epicLoop) return;
  gg.__epicLoop = setInterval(() => {
    try {
      runWorker(getDb());
    } catch {
      /* DB not initialized yet; surfaced in UI setup checks */
    }
  }, config.epic.workerIntervalMs);
}
