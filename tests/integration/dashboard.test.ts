/**
 * D21: Operations Manager permissions and the Workflow Dashboard read model.
 * Appointment messages below are TEST FIXTURES, never written to the demo database.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { addNote, addSupplement, claimTask, correctObservation, recordDecision, resolveIdentity } from '../../src/server/services/mutations';
import { loadPacket } from '../../src/server/services/importer';
import { recordHeartbeat, recordManualHandling } from '../../src/server/services/handling';
import { advanceClock } from '../../src/server/services/sim-clock';
import { simulateInboundAppointment } from '../../src/server/epic/inbound';
import { runWorker } from '../../src/server/epic/worker';
import { setFault } from '../../src/server/epic/receiver';
import { workflowDashboard } from '../../src/server/workflow-dashboard';
import { workbenchView } from '../../src/server/workbench-view';
import { queueRows } from '../../src/server/queue-view';
import { workqueue } from '../../src/server/queries';
import { kpiReport, upcomingRiskKpi } from '../../src/server/kpi';
import { analyticsProjection } from '../../src/server/kpi-projection';
import { administrativeReadiness, schedulingReadiness } from '../../src/server/services/readiness';
import { can, canClaim, canCorrect, canSupplement, landingPath, ROLES, SUPPLEMENT_KINDS, ADMINISTRATIVE_KINDS, type Capability } from '../../src/lib/permissions';
import { ForbiddenError, type DB } from '../../src/server/db';
import type { Actor } from '../../src/server/services/audit';
import { AUTH, CLINICAL, INTAKE, IT, freshDb, loadedDb, obsId, referralFor, rev } from '../helpers/testdb';

const OPS: Actor = { name: 'ops.test', role: 'ops' };
afterEach(() => setFault('none'));

const count = (db: DB, table: string) => (db.prepare(`SELECT COUNT(*) c FROM ${table}`).get() as { c: number }).c;
const bucket = (db: DB, key: string) => workflowDashboard(db).authorization.find((a) => a.key === key)!.referrals;
const stage = (db: DB, key: string) => workflowDashboard(db).readiness.find((a) => a.key === key)!.referrals;
const book = (db: DB, referralId: string, date: string) => {
  const r = simulateInboundAppointment(db, { referralId, eventType: 'scheduled', date, time: '10:30', rationale: 'TEST FIXTURE booking' }, IT);
  expect(r.status, r.error ?? '').toBe('accepted');
};

describe('D21 role matrix', () => {
  it('grants dashboards, operations and landing pages as specified', () => {
    const matrix = (c: Capability) => ROLES.filter((r) => can(r, c));
    expect(matrix('view.workflowDashboard')).toEqual(['intake', 'clinical', 'auth', 'it']);
    expect(matrix('view.performanceDashboard')).toEqual(['ops', 'it']);
    expect(matrix('view.operations')).toEqual(['intake', 'clinical', 'auth', 'it']);
    expect(ROLES.map(landingPath)).toEqual(['/', '/', '/', '/performance', '/']);
    for (const c of ['view.technical', 'packet.load', 'identity.verify', 'decision.clinical', 'decision.payer', 'epic.operate', 'clock.operate', 'referral.write'] as const) expect(can('ops', c), c).toBe(false);
    expect(SUPPLEMENT_KINDS.some((k) => canSupplement('ops', k))).toBe(false);
    expect([...ADMINISTRATIVE_KINDS, 'order', 'assessment', 'test'].some((k) => canCorrect('ops', k))).toBe(false);
    expect(['intake', 'clinical', 'authorization'].some((q) => canClaim('ops', q))).toBe(false);
  });

  it('services refuse every Operations Manager write and nothing changes', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-02');
    const task = db.prepare("SELECT id FROM tasks WHERE referral_id=? AND status='open' LIMIT 1").get(r.id) as { id: string };
    const before = ['observations', 'audit_events', 'notes', 'handling_segments', 'decision_events', 'sim_clock_changes', 'inbound_messages'].map((t) => count(db, t));
    const attempts = [
      () => addNote(db, r.id, 'note', OPS),
      () => claimTask(db, task.id, OPS),
      () => correctObservation(db, r.id, obsId(db, r.id, 'benefits:0', 'benefits.status'), 'inactive', 'TEST FIXTURE', OPS, rev(db, r.id)),
      () => addSupplement(db, r.id, 'history', {}, 'TEST FIXTURE', OPS, rev(db, r.id), 'x'),
      () => resolveIdentity(db, r.id, {}, [], 'TEST FIXTURE', OPS, rev(db, r.id)),
      () => recordDecision(db, r.id, 'payer', 'approved', 'TEST FIXTURE', null, OPS, rev(db, r.id)),
      () => recordDecision(db, r.id, 'clinical', 'cleared', 'TEST FIXTURE', null, OPS, rev(db, r.id)),
      () => recordHeartbeat(db, r.id, { sessionId: 'abcdefgh1234', workClass: 'administrative', activeMs: 1000 }, OPS),
      () => recordManualHandling(db, r.id, { minutes: 5, activity: 'telephone', note: 'TEST FIXTURE' }, OPS),
      () => advanceClock(db, { minutes: 60, reason: 'TEST FIXTURE' }, OPS),
      () => simulateInboundAppointment(db, { referralId: r.id, eventType: 'scheduled', date: '2026-10-08', time: '10:30' }, OPS),
      () => workbenchView(db, r.id, 'ops'),
    ];
    for (const a of attempts) expect(a).toThrow(ForbiddenError);
    expect(['observations', 'audit_events', 'notes', 'handling_segments', 'decision_events', 'sim_clock_changes', 'inbound_messages'].map((t) => count(db, t))).toEqual(before);
    const fresh = freshDb();
    const packet = fresh.prepare('SELECT id FROM incoming_packets LIMIT 1').get() as { id: string };
    expect(() => loadPacket(fresh, packet.id, OPS)).toThrow(ForbiddenError);
  });

  it('analytics projection keeps KPI values and drops internal identifiers and per-user time', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-05');
    recordManualHandling(db, r.id, { minutes: 5, activity: 'telephone', note: 'TEST FIXTURE call' }, INTAKE);
    const full = kpiReport(db);
    const ops = analyticsProjection(full);
    expect(JSON.stringify(full)).toContain('contributors');
    expect(JSON.stringify(ops)).not.toMatch(/contributors|evaluationId|intake\.test|MSH\|/);
    expect(ops.handlingTime.totalRecorded).toEqual(full.handlingTime.totalRecorded);
    expect(ops.administrativeBacklog).toEqual(full.administrativeBacklog);
  });
});

describe('Workflow Dashboard read model', () => {
  it('counts unique referrals from current state, not summed queues', () => {
    const db = loadedDb();
    const d = workflowDashboard(db);
    const queued = new Set((['intake', 'clinical', 'authorization'] as const).flatMap((q) => workqueue(db, q).map((r) => r.referral.id)));
    const summed = d.queues.filter((q) => q.key !== 'incoming').reduce((n, q) => n + q.active, 0);
    expect(d.inventory).toBe(10);
    expect(d.summary.activeReferrals).toBe(queued.size);
    expect(summed).toBeGreaterThan(queued.size);
    for (const q of ['intake', 'clinical', 'authorization'] as const) expect(d.queues.find((x) => x.key === q)!.active).toBe(workqueue(db, q).length);
    expect(d.queues.map((q) => q.key)).toEqual(['incoming', 'intake', 'clinical', 'authorization']);
    expect(d.summary.authorizationActionable).toBe(workqueue(db, 'authorization').length);
    expect(d.summary.urgentAwaitingReview).toBe(queueRows(db, 'clinical').filter((r) => r.priority === 'urgent').length);
    expect(d.priorities.reduce((n, p) => n + p.total, 0)).toBe(10);
    expect(JSON.stringify(d)).not.toMatch(/MSH\||idempotency|fingerprint|factIds|snapshot|acknowledged|AIM-|SIM-APPT/i);
  });

  it('every drilldown count matches the All Referrals filter it links to', () => {
    const db = loadedDb();
    const d = workflowDashboard(db);
    const tagged = (t: string) => queueRows(db, 'referrals').filter((r) => r.focus.includes(t)).length;
    for (const a of d.authorization) expect(a.referrals).toBe(tagged(`pa:${a.key}`));
    for (const e of d.exceptions) expect(e.referrals).toBe(tagged(`issue:${e.key}`));
    expect(d.exceptions.reduce((n, e) => n + e.holds, 0)).toBe((db.prepare('SELECT COUNT(*) c FROM holds WHERE closed_at IS NULL').get() as { c: number }).c);
  });

  it('separates actionable authorization from blocked, approved, denied and not required', () => {
    const db = loadedDb();
    const d = workflowDashboard(db);
    expect(d.authorization.reduce((n, a) => n + a.referrals, 0)).toBe(10);
    expect(bucket(db, 'actionable')).toBe(2); // Ada, Farah
    expect(bucket(db, 'blocked')).toBeGreaterThan(0);
    expect(bucket(db, 'not_required')).toBeGreaterThan(0);
    const ada = referralFor(db, 'packet-02');
    const task = db.prepare("SELECT id FROM tasks WHERE referral_id=? AND task_key='auth:pa-request'").get(ada.id) as { id: string };
    claimTask(db, task.id, AUTH);
    expect(d.authorization.find((a) => a.key === 'actionable')!.unclaimed).toBe(2);
    expect(workflowDashboard(db).authorization.find((a) => a.key === 'actionable')!.unclaimed).toBe(1);
    recordDecision(db, ada.id, 'payer', 'approved', 'TEST FIXTURE approve', 'SIM', AUTH, rev(db, ada.id));
    const farah = referralFor(db, 'packet-07');
    recordDecision(db, farah.id, 'payer', 'denied', 'TEST FIXTURE deny', 'SIM', AUTH, rev(db, farah.id));
    expect([bucket(db, 'actionable'), bucket(db, 'approved'), bucket(db, 'denied')]).toEqual([0, 1, 1]);
    expect(workflowDashboard(db).summary.authorizationActionable).toBe(1); // denied review stays in the queue
  });

  it('reports administrative readiness, scheduling readiness, transmission and appointment separately', () => {
    const db = loadedDb();
    const ids = queueRows(db, 'referrals').map((r) => r.id);
    expect(stage(db, 'admin_ready')).toBe(ids.filter((id) => administrativeReadiness(db, id)!.ready).length);
    expect(stage(db, 'scheduling_ready')).toBe(ids.filter((id) => schedulingReadiness(db, id)!.ready).length);
    // Dalia (no PA) is administratively ready but not scheduling-ready while clearance is pending.
    expect([stage(db, 'admin_ready'), stage(db, 'scheduling_ready'), stage(db, 'transmitted'), stage(db, 'appointment')]).toEqual([1, 0, 0, 0]);
    runWorker(db);
    expect(stage(db, 'transmitted')).toBeGreaterThan(0); // early EHR receipt is not scheduling readiness
    expect(stage(db, 'scheduling_ready')).toBe(0);
    book(db, referralFor(db, 'packet-02').id, '2026-10-08');
    expect(stage(db, 'appointment')).toBe(1);
  });

  it('appointment risk follows the simulated appointment, the clock and open blockers', () => {
    const db = loadedDb();
    runWorker(db);
    const ada = referralFor(db, 'packet-02').id;
    book(db, ada, '2026-10-08');
    let d = workflowDashboard(db);
    expect([d.summary.appointmentsAtRisk, d.risk.atRisk.length, d.risk.otherBlocked.length]).toEqual([0, 0, 1]);
    advanceClock(db, { to: '2026-10-06T08:00', reason: 'TEST FIXTURE' }, IT);
    d = workflowDashboard(db);
    expect(d.summary.appointmentsAtRisk).toBe(upcomingRiskKpi(db).atRisk);
    expect(d.risk.atRisk).toHaveLength(1);
    expect(d.risk.atRisk[0]).toMatchObject({ referralId: ada, start: '2026-10-08T10:30', businessDays: 2, owner: 'Authorization specialist', blockers: ['Prior authorization pending'] });
    expect(d.risk.atRisk[0].nextAction).toMatch(/PA request/);
    expect(d.outstanding.find((r) => r.id === ada)!.appointmentStart).toBe('2026-10-08T10:30');
    recordDecision(db, ada, 'payer', 'approved', 'TEST FIXTURE approve', 'SIM', AUTH, rev(db, ada));
    expect(workflowDashboard(db).summary.appointmentsAtRisk).toBe(0);
  });

  it('pairs the primary blocker with the next action it belongs to', () => {
    const rows = workflowDashboard(loadedDb()).outstanding;
    for (const r of rows.filter((x) => x.owner === 'Clinical user')) expect(r.primaryBlocker).toBe('Clinical review pending');
    expect(rows.find((r) => r.fixtureKey === 'packet-01')!.primaryBlocker).toMatch(/^Identity conflicting/);
  });

  it('lists only unresolved referrals by default and shows delivery failure in plain words', () => {
    const db = loadedDb();
    const dalia = referralFor(db, 'packet-05').id;
    recordDecision(db, dalia, 'clinical', 'cleared', 'TEST FIXTURE reviewed', null, CLINICAL, rev(db, dalia));
    const d = workflowDashboard(db);
    expect(d.outstanding.find((r) => r.id === dalia)!.resolved).toBe(true);
    expect(d.outstanding.filter((r) => !r.resolved)).toHaveLength(9);
    expect(d.deliveryFailures).toEqual([]);
    for (let i = 0; i < 3; i++) {
      setFault('fail_next');
      db.prepare("UPDATE epic_events SET next_attempt_at='2000-01-01T00:00:00.000Z' WHERE status='failed' AND next_attempt_at IS NOT NULL").run();
      runWorker(db, 1);
    }
    const failed = (db.prepare("SELECT COUNT(*) c FROM epic_events WHERE status='failed'").get() as { c: number }).c;
    expect(failed).toBeGreaterThan(0);
    expect(workflowDashboard(db).deliveryFailures).toHaveLength(failed);
    expect(JSON.stringify(workflowDashboard(db))).not.toMatch(/MSH\||timeout|idempotency/);
  });
});
