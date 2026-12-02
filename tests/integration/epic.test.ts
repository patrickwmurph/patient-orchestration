/** Mock Epic scenarios (docs/08): PA pending first, PA approved first, no-PA, blocked, failure/retry, timeout + duplicate ACK, post-send blocker. */
import { afterEach, describe, expect, it } from 'vitest';
import { recordDecision, correctObservation, addSupplement } from '../../src/server/services/mutations';
import { runWorker, manualRetry } from '../../src/server/epic/worker';
import { setFault } from '../../src/server/epic/receiver';
import { AUTH, CLINICAL, INTAKE, IT, assessmentOf, events, loadedDb, obsId, referralFor, rev } from '../helpers/testdb';
import type { DB } from '../../src/server/db';

const payload = (e: { payload_json: string }) => JSON.parse(e.payload_json);
const receipts = (db: DB) => (db.prepare('SELECT COUNT(*) c FROM epic_receipts').get() as { c: number }).c;
const makeDue = (db: DB) => db.prepare("UPDATE epic_events SET next_attempt_at='2000-01-01T00:00:00.000Z' WHERE status='failed' AND next_attempt_at IS NOT NULL").run();

afterEach(() => setFault('none'));

describe('mock Epic integration', () => {
  it('PA pending first (Ada): early EHR receipt is never scheduling-eligible; approval sends one correlated update', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02');
    runWorker(db);
    let ev = events(db, r.id);
    expect(ev).toHaveLength(1);
    expect(ev[0].status).toBe('acknowledged');
    expect(payload(ev[0]).pa.state).toBe('pending');
    expect(payload(ev[0]).scheduling_eligible).toBe(false);
    expect(payload(ev[0]).scheduling_hold).toBe(true);
    expect(payload(ev[0]).early_ehr_policy_reference).toMatch(/DEMO-EARLY-EHR/);
    expect(assessmentOf(db, r.id).scheduling_eligible).toBe(0);

    recordDecision(db, r.id, 'payer', 'approved', 'Simulated payer approval for demo', 'SIM-AUTH-0002', AUTH, rev(db, r.id));
    runWorker(db);
    ev = events(db, r.id);
    expect(ev.map((e) => e.event_type)).toEqual(['initial', 'auth_approved']);
    expect(ev[1].idempotency_key).toBe(`referral:${r.id}:auth-approved`);
    expect(payload(ev[1]).external_order_id).toBe(ev[0].external_id);
    expect(payload(ev[1]).scheduling_eligible).toBe(true);
    expect(payload(ev[1]).pa.reference).toBe('SIM-AUTH-0002');
    expect(ev[1].status).toBe('acknowledged');
    expect(assessmentOf(db, r.id).scheduling_eligible).toBe(1);
    expect(assessmentOf(db, r.id).admin_ready).toBe(1);
  });

  it('PA approved before non-PA gates pass (Farah): one initial message with approved status, no redundant update', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-07');
    recordDecision(db, r.id, 'payer', 'approved', 'Simulated approval', 'SIM-AUTH-0007', AUTH, rev(db, r.id));
    runWorker(db);
    expect(events(db, r.id)).toHaveLength(0); // urgent clinical review still pending
    recordDecision(db, r.id, 'clinical', 'cleared', 'Urgent review completed (simulated)', null, CLINICAL, rev(db, r.id));
    runWorker(db);
    const ev = events(db, r.id);
    expect(ev.map((e) => e.event_type)).toEqual(['initial']);
    expect(payload(ev[0]).pa.state).toBe('approved');
    expect(payload(ev[0]).scheduling_eligible).toBe(true);
  });

  it('approval arriving before an unsent initial is dispatched refreshes the payload (single message)', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02');
    expect(events(db, r.id)[0].status).toBe('queued'); // not yet dispatched
    recordDecision(db, r.id, 'payer', 'approved', 'Simulated approval', 'SIM-A', AUTH, rev(db, r.id));
    runWorker(db);
    const ev = events(db, r.id);
    expect(ev.map((e) => e.event_type)).toEqual(['initial']);
    expect(payload(ev[0]).pa.state).toBe('approved');
  });

  it('no-PA plan (Dalia): initial only after simulated clinical clearance, PA not_required, scheduling-eligible', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-05');
    runWorker(db);
    expect(events(db, r.id)).toHaveLength(0);
    recordDecision(db, r.id, 'clinical', 'cleared', 'Expedited review complete (simulated)', null, CLINICAL, rev(db, r.id));
    runWorker(db);
    const ev = events(db, r.id);
    expect(ev).toHaveLength(1);
    expect(payload(ev[0]).pa.state).toBe('not_required');
    expect(payload(ev[0]).scheduling_eligible).toBe(true);
    expect(ev[0].status).toBe('acknowledged');
  });

  it('blocked cases send nothing (unknown/inactive/conflicting gates; denied PA blocks initial release)', () => {
    const db = loadedDb();
    runWorker(db);
    for (const k of ['packet-01', 'packet-03', 'packet-04', 'packet-06', 'packet-08', 'packet-09', 'packet-10']) expect(events(db, referralFor(db, k).id)).toHaveLength(0);
    const f = referralFor(db, 'packet-07');
    recordDecision(db, f.id, 'payer', 'denied', 'Simulated denial', 'SIM-DENY', AUTH, rev(db, f.id));
    recordDecision(db, f.id, 'clinical', 'cleared', 'Reviewed (simulated)', null, CLINICAL, rev(db, f.id));
    runWorker(db);
    expect(events(db, f.id)).toHaveLength(0);
  });

  it('failure then automatic retry; never marked delivered before ACK; IT owns failures', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02');
    setFault('fail_next');
    runWorker(db);
    let ev = events(db, r.id)[0];
    expect(ev.status).toBe('failed');
    expect(ev.external_id).toBeNull();
    expect(receipts(db)).toBe(0);
    const fail = db.prepare("SELECT after_json FROM audit_events WHERE action='epic.delivery_failed'").get() as { after_json: string };
    expect(JSON.parse(fail.after_json).owner).toBe('IT / Integrations');
    makeDue(db);
    runWorker(db);
    ev = events(db, r.id)[0];
    expect(ev.status).toBe('acknowledged');
    const attempts = db.prepare('SELECT attempt_no, outcome FROM epic_attempts ORDER BY attempt_no').all();
    expect(attempts).toEqual([{ attempt_no: 1, outcome: 'error' }, { attempt_no: 2, outcome: 'acknowledged' }]);
  });

  it('timeout after receiver acceptance: retry gets duplicate ACK with the same external ID (dedup by key)', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02');
    setFault('timeout_after_accept_next');
    runWorker(db);
    expect(events(db, r.id)[0].status).toBe('failed');
    expect(receipts(db)).toBe(1); // receiver accepted
    makeDue(db);
    runWorker(db);
    const ev = events(db, r.id)[0];
    expect(ev.status).toBe('acknowledged');
    expect(receipts(db)).toBe(1);
    const extId = (db.prepare('SELECT external_id FROM epic_receipts').get() as { external_id: string }).external_id;
    expect(ev.external_id).toBe(extId);
    expect((db.prepare("SELECT outcome FROM epic_attempts WHERE attempt_no=2").get() as { outcome: string }).outcome).toBe('acknowledged_duplicate');
  });

  it('approval during in-flight initial (timeout): update sent after ACK because initial payload lacked approval', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02');
    setFault('timeout_after_accept_next');
    runWorker(db);
    recordDecision(db, r.id, 'payer', 'approved', 'Simulated approval', 'SIM-B', AUTH, rev(db, r.id));
    expect(payload(events(db, r.id)[0]).pa.state).toBe('pending'); // dispatched payload is immutable
    makeDue(db);
    runWorker(db);
    const ev = events(db, r.id);
    expect(ev.map((e) => [e.event_type, e.status])).toEqual([['initial', 'acknowledged'], ['auth_approved', 'acknowledged']]);
  });

  it('bounded retries then manual IT retry (audited)', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02');
    for (let i = 0; i < 3; i++) {
      setFault('fail_next');
      makeDue(db);
      runWorker(db);
    }
    const e = db.prepare('SELECT id, status, next_attempt_at, last_error FROM epic_events WHERE referral_id=?').get(r.id) as { id: string; status: string; next_attempt_at: string | null; last_error: string };
    expect(e.status).toBe('failed');
    expect(e.next_attempt_at).toBeNull();
    expect(e.last_error).toMatch(/IT manual retry required/);
    runWorker(db);
    expect(events(db, r.id)[0].status).toBe('failed'); // no further auto attempts
    const out = manualRetry(db, e.id, IT.name);
    expect(out.outcome).toBe('acknowledged');
    expect(db.prepare("SELECT 1 FROM audit_events WHERE action='epic.manual_retry'").get()).toBeTruthy();
  });

  it('new blocker after ACK sends a hold update (UI never keeps claiming eligibility); clearing it sends a release', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02');
    runWorker(db);
    const st = obsId(db, r.id, 'benefits:0', 'benefits.status');
    correctObservation(db, r.id, st, 'inactive', 'Payer portal now shows inactive (test)', INTAKE, rev(db, r.id));
    runWorker(db);
    let ev = events(db, r.id);
    expect(ev.map((e) => e.event_type)).toEqual(['initial', 'hold_update']);
    expect(payload(ev[1]).hold_action).toBe('hold');
    expect(payload(ev[1]).scheduling_eligible).toBe(false);
    expect(ev[1].status).toBe('acknowledged');
    expect(db.prepare("SELECT 1 FROM audit_events WHERE action='epic.post_send_blocker'").get()).toBeTruthy();
    addSupplement(db, r.id, 'benefits', {
      'benefits.response_date': '2026-10-01', 'benefits.member_id': 'SCMA-SYN-8202', 'benefits.product': 'Summit Crest Medicare Advantage', 'benefits.status': 'active', 'benefits.start_date': '2026-01-01', 'benefits.end_date': '2026-12-31',
    }, 'Re-verified active coverage (simulated E&B)', INTAKE, rev(db, r.id));
    runWorker(db);
    ev = events(db, r.id);
    expect(ev.map((e) => e.event_type)).toEqual(['initial', 'hold_update', 'hold_update']);
    expect(payload(ev[2]).hold_action).toBe('release');
    expect(payload(ev[2]).scheduling_eligible).toBe(false); // PA still pending
  });

  it('HL7-style message escapes delimiters and carries ZPA scheduling hold', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02');
    const m = (db.prepare('SELECT hl7_message FROM epic_events WHERE referral_id=?').get(r.id) as { hl7_message: string }).hl7_message;
    const segs = m.split('\r');
    expect(segs.map((s) => s.slice(0, 3))).toEqual(['MSH', 'PID', 'ORC', 'OBR', 'ZPA']);
    expect(segs[1]).toContain('Merrin^Ada');
    expect(segs[4]).toMatch(/^ZPA\|required\|pending\|\|N\|SCHEDULING_HOLD\|/);
  });
});
