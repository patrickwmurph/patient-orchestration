/** Scheduling readiness and receiver state (docs/08): the receiver must never be left with a wrong readiness. */
import { afterEach, describe, expect, it } from 'vitest';
import { addSupplement, correctObservation, recordDecision } from '../../src/server/services/mutations';
import { runWorker } from '../../src/server/epic/worker';
import { setFault } from '../../src/server/epic/receiver';
import { AUTH, CLINICAL, INTAKE, assessmentOf, events, loadedDb, obsId, referralFor, rev } from '../helpers/testdb';
import type { DB } from '../../src/server/db';

afterEach(() => setFault('none'));

const payload = (e: { payload_json: string }) => JSON.parse(e.payload_json);
/** What the mock receiver was last told, in send order. */
const lastReceived = (db: DB, id: string) =>
  JSON.parse((db.prepare('SELECT r.received_payload p FROM epic_receipts r JOIN epic_events e ON e.idempotency_key=r.idempotency_key WHERE e.referral_id=? ORDER BY r.rowid DESC LIMIT 1').get(id) as { p: string }).p);
const approve = (db: DB, id: string, ref: string) => recordDecision(db, id, 'payer', 'approved', 'Simulated approval (test)', ref, AUTH, rev(db, id));
/** Changes payer-relevant evidence while coverage stays verified, so only the approval goes stale. */
const staleApproval = (db: DB, id: string, endDate = '2027-01-31') =>
  correctObservation(db, id, obsId(db, id, 'benefits:0', 'benefits.end_date'), endDate, 'Coverage end date re-keyed (test)', INTAKE, rev(db, id));
const coverage = (db: DB, id: string, status: 'active' | 'inactive') =>
  correctObservation(db, id, obsId(db, id, 'benefits:0', 'benefits.status'), status, 'Payer portal change (test)', INTAKE, rev(db, id));
const reverify = (db: DB, id: string) =>
  addSupplement(db, id, 'benefits', {
    'benefits.response_date': '2026-10-01', 'benefits.member_id': 'SCMA-SYN-8202', 'benefits.product': 'Summit Crest Medicare Advantage', 'benefits.status': 'active', 'benefits.start_date': '2026-01-01', 'benefits.end_date': '2026-12-31',
  }, 'Re-verified active coverage (test)', INTAKE, rev(db, id));

function sentApproved() {
  const db = loadedDb();
  const { id } = referralFor(db, 'packet-02');
  runWorker(db);
  approve(db, id, 'SIM-1');
  runWorker(db);
  expect(lastReceived(db, id).scheduling_eligible).toBe(true);
  return { db, id };
}

describe('scheduling readiness reaches the receiver accurately', () => {
  it('an approval that goes stale (other gates still pass) sends a scheduling hold', () => {
    const { db, id } = sentApproved();
    staleApproval(db, id);
    expect(assessmentOf(db, id)).toMatchObject({ pa_state: 'pending', scheduling_eligible: 0, non_pa_gates_pass: 1 });
    runWorker(db);
    expect(lastReceived(db, id)).toMatchObject({ scheduling_eligible: false, scheduling_hold: true, hold_action: 'hold' });
    // No flapping: further evidence changes while PA is pending send nothing more.
    const n = events(db, id).length;
    staleApproval(db, id, '2027-02-28');
    runWorker(db);
    expect(events(db, id)).toHaveLength(n);
  });

  it('re-approval after the single auth-approved key is used still sends a readiness update', () => {
    const { db, id } = sentApproved();
    staleApproval(db, id);
    runWorker(db);
    approve(db, id, 'SIM-2');
    runWorker(db);
    expect(lastReceived(db, id)).toMatchObject({ scheduling_eligible: true, scheduling_hold: false, pa: { state: 'approved', reference: 'SIM-2' } });
    expect(events(db, id).filter((e) => e.event_type === 'auth_approved')).toHaveLength(1);
    expect(new Set(events(db, id).map((e) => e.idempotency_key)).size).toBe(events(db, id).length);
  });

  it('re-approval after a gate hold and release sends a readiness update', () => {
    const { db, id } = sentApproved();
    coverage(db, id, 'inactive');
    runWorker(db);
    reverify(db, id);
    runWorker(db);
    approve(db, id, 'SIM-3');
    runWorker(db);
    expect(lastReceived(db, id)).toMatchObject({ scheduling_eligible: true, pa: { state: 'approved', reference: 'SIM-3' } });
  });

  it('an unsent approval update that goes stale is never dispatched, and a new approval refreshes it', () => {
    const db = loadedDb();
    const { id } = referralFor(db, 'packet-02');
    runWorker(db);
    approve(db, id, 'SIM-OLD'); // update queued, not dispatched
    staleApproval(db, id);
    runWorker(db);
    expect(lastReceived(db, id)).toMatchObject({ message_type: 'initial', scheduling_eligible: false });
    approve(db, id, 'SIM-NEW');
    runWorker(db);
    expect(lastReceived(db, id)).toMatchObject({ message_type: 'auth_approved', scheduling_eligible: true, pa: { reference: 'SIM-NEW' } });
    expect(events(db, id).map((e) => e.event_type)).toEqual(['initial', 'auth_approved']);
  });

  it('an unsent readiness release is withdrawn when a new blocker arrives', () => {
    const { db, id } = sentApproved();
    staleApproval(db, id);
    runWorker(db);
    approve(db, id, 'SIM-4'); // release queued, not dispatched
    coverage(db, id, 'inactive');
    runWorker(db);
    expect(lastReceived(db, id)).toMatchObject({ scheduling_eligible: false, scheduling_hold: true });
    const sentEligibleAfterApproval = events(db, id).filter((e) => e.event_type === 'hold_update' && e.first_dispatched_at && payload(e).scheduling_eligible);
    expect(sentEligibleAfterApproval).toHaveLength(0);
  });

  it('no-PA referral stays blocked while any other requirement is outstanding', () => {
    const db = loadedDb();
    const { id } = referralFor(db, 'packet-05'); // Dalia, PPO
    correctObservation(db, id, obsId(db, id, 'benefits:0', 'benefits.status'), 'inactive', 'Terminated (test)', INTAKE, rev(db, id));
    recordDecision(db, id, 'clinical', 'cleared', 'Reviewed (test)', null, CLINICAL, rev(db, id));
    runWorker(db);
    expect(assessmentOf(db, id)).toMatchObject({ pa_requirement: 'not_required', scheduling_eligible: 0 });
    expect(events(db, id)).toHaveLength(0);
  });
});
