/** Authorization & Readiness entry rules, row view model and column sorting. */
import { describe, expect, it } from 'vitest';
import { addSupplement, correctObservation, recordDecision, resolveIdentity } from '../../src/server/services/mutations';
import { computeCurrent } from '../../src/server/services/evaluate';
import { queueOverview, workqueue } from '../../src/server/queries';
import { workflowDashboard } from '../../src/server/workflow-dashboard';
import { queueRows } from '../../src/server/queue-view';
import { workbenchView } from '../../src/server/workbench-view';
import { sortRows, nextSort } from '../../src/components/SortHeader';
import { TEMPLATES, toSupplementFields } from '../../src/lib/supplements';
import { AUTH, CLINICAL, INTAKE, assessmentOf, loadedDb, obsId, openTasks, referralFor, rev } from '../helpers/testdb';
import type { DB } from '../../src/server/db';

const inQueue = (db: DB, q: string) => workqueue(db, q).map((r) => r.referral.fixture_key).sort();
const restingEcg = toSupplementFields(TEMPLATES.resting_ecg, {
  'test.date': '2026-09-30', 'test.report_present': true, 'test.final': true, 'test.interpretation_present': true, 'test.measurements_present': true,
  'test.interpretation': 'Sinus rhythm (MOCK)', 'test.finding_terms': 'normal_ecg',
});

describe('Authorization & Readiness entry rules', () => {
  it('initially holds only Ada and Farah; blocked requests stay on the referral and in All Referrals', () => {
    const db = loadedDb();
    expect(inQueue(db, 'authorization')).toEqual(['packet-02', 'packet-07']);
    expect(queueOverview(db).queues.find((q) => q.key === 'authorization')!.active).toBe(2);
    expect(workflowDashboard(db).summary.authorizationActionable).toBe(2);
    const tessa = queueRows(db, 'referrals').find((r) => r.fixtureKey === 'packet-01')!;
    expect(tessa.tasks.find((t) => t.key === 'auth:pa-request')!.status).toBe('blocked');
    expect(tessa.authorization).toMatchObject({ label: 'PA pending', detail: 'Blocked upstream' });
    expect(tessa.workflowStatus).toBe('Intake & Exceptions');
    expect(tessa.blockers.map((b) => b.code)).toContain('PA_PENDING');
    expect(openTasks(db, tessa.id)['auth:pa-request']).toBe('blocked');
  });

  it('clinical review and PA preparation proceed independently (Farah)', () => {
    const db = loadedDb();
    expect(inQueue(db, 'clinical')).toContain('packet-07');
    expect(inQueue(db, 'authorization')).toContain('packet-07');
  });

  it('a referral enters when its last applicable blocker is resolved, with clearance still pending (Elias)', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-06');
    addSupplement(db, r.id, 'test', restingEcg, 'Report received (test)', INTAKE, rev(db, r.id), 'Referring office (mock)');
    expect(inQueue(db, 'authorization')).toContain('packet-06');
    expect(assessmentOf(db, r.id).clinical_clearance).toBe('pending');
    expect(workbenchView(db, r.id, 'auth')!.timeline[0].details).toContain('Added to Authorization & Readiness');
  });

  it('stays out until every blocker is resolved, then leaves and returns with evidence changes (Tessa)', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-01');
    const conflicts = computeCurrent(db, r.id).identity.conflicts;
    resolveIdentity(db, r.id, { 'patient.dob': '1958-06-12' }, conflicts.flatMap((c) => c.values.flatMap((v) => v.factIds)), 'Verified (test)', INTAKE, rev(db, r.id));
    const member = JSON.parse((db.prepare("SELECT normalized_value v FROM observations WHERE referral_id=? AND field_key='insurance.member_id' LIMIT 1").get(r.id) as { v: string }).v);
    addSupplement(db, r.id, 'benefits', toSupplementFields(TEMPLATES.benefits, { 'benefits.response_date': '2026-09-30', 'benefits.product': 'Summit Crest Medicare Advantage', 'benefits.member_id': member, 'benefits.status': 'active' }), 'E&B (test)', AUTH, rev(db, r.id));
    expect(inQueue(db, 'authorization')).not.toContain('packet-01'); // REPEAT-1 still open
    addSupplement(db, r.id, 'history', toSupplementFields(TEMPLATES.history, { 'history.date': '2026-09-30', 'history.signed': true, 'history.signer': 'Dr. Mock', 'history.period_start': '2026-04-04', 'history.period_end': '2026-10-01', 'history.performed_in_period': 'false' }), 'History (test)', INTAKE, rev(db, r.id), 'Referring office (mock)');
    expect(inQueue(db, 'authorization')).toContain('packet-01');
    const group = (db.prepare("SELECT group_key g FROM observations WHERE referral_id=? AND field_key='benefits.status' LIMIT 1").get(r.id) as { g: string }).g;
    correctObservation(db, r.id, obsId(db, r.id, group, 'benefits.status'), 'inactive', 'Terminated (test)', INTAKE, rev(db, r.id));
    expect(inQueue(db, 'authorization')).not.toContain('packet-01');
    correctObservation(db, r.id, obsId(db, r.id, group, 'benefits.status'), 'active', 'Reinstated (test)', INTAKE, rev(db, r.id));
    expect(inQueue(db, 'authorization')).toContain('packet-01');
    const timeline = workbenchView(db, r.id, 'auth')!.timeline.map((e) => e.details.join(' | '));
    expect(timeline[0]).toContain('Referral returned to Authorization & Readiness');
    expect(timeline[1]).toContain('Referral removed from Authorization & Readiness');
  });

  it('payer denial stays for follow-up; approval removes the referral', () => {
    const db = loadedDb();
    const farah = referralFor(db, 'packet-07');
    recordDecision(db, farah.id, 'payer', 'denied', 'Denied (test)', 'SIM-D', AUTH, rev(db, farah.id));
    const row = queueRows(db, 'authorization').find((r) => r.fixtureKey === 'packet-07')!;
    expect(row.authorization.label).toBe('PA denied');
    expect(row.tasks.map((t) => t.key)).toContain('auth:pa-denied-review');
    const ada = referralFor(db, 'packet-02');
    recordDecision(db, ada.id, 'payer', 'approved', 'Approved (test)', 'SIM-A', AUTH, rev(db, ada.id));
    expect(inQueue(db, 'authorization')).toEqual(['packet-07']);
  });
});

describe('row view model', () => {
  it('has one row per referral per queue, with procedure names and readiness', () => {
    const db = loadedDb();
    for (const kind of ['referrals', 'intake', 'clinical', 'authorization'] as const) {
      const rows = queueRows(db, kind);
      expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
      expect(rows.every((r) => /stress/i.test(r.procedure))).toBe(true);
    }
    expect(queueRows(db, 'referrals').every((r) => !r.ready)).toBe(true);
  });

  it('gives a concise clinical reason and no technical data', () => {
    const db = loadedDb();
    for (const row of queueRows(db, 'clinical')) {
      expect(row.clinicalReason).toMatch(/^PRI-[124] · /);
      expect(row.clinicalReason!.length).toBeLessThan(170);
      for (const t of row.tasks) expect(t.explanation.length).toBeLessThanOrEqual(190);
    }
    expect(JSON.stringify(queueRows(db, 'referrals'))).not.toMatch(/MSH\||idempotency|fingerprint|factIds|snapshot/);
  });

  it('marks a no-PA referral ready once cleared (Dalia), never a PA-pending one', () => {
    const db = loadedDb();
    const dalia = referralFor(db, 'packet-05');
    recordDecision(db, dalia.id, 'clinical', 'cleared', 'Reviewed (test)', null, CLINICAL, rev(db, dalia.id));
    const rows = queueRows(db, 'referrals');
    expect(rows.find((r) => r.fixtureKey === 'packet-05')).toMatchObject({ ready: true, workflowStatus: 'Handed off to EHR' });
    expect(rows.find((r) => r.fixtureKey === 'packet-02')).toMatchObject({ ready: false });
  });
});

describe('column sorting', () => {
  it('sorts numbers both ways, keeps ties in default order and missing values last', () => {
    const rows = [{ k: 'a', n: 2 }, { k: 'b', n: null }, { k: 'c', n: 10 }, { k: 'd', n: 2 }];
    const by = (dir: 1 | -1) => sortRows(rows, { key: 'n', dir }, (r) => r.n).map((r) => r.k);
    expect(by(1)).toEqual(['a', 'd', 'c', 'b']);
    expect(by(-1)).toEqual(['c', 'a', 'd', 'b']);
    expect(sortRows(rows, null, undefined)).toBe(rows);
    expect(nextSort(nextSort(null, 'n'), 'n')).toEqual({ key: 'n', dir: -1 });
    expect(nextSort({ key: 'n', dir: -1 }, 'other')).toEqual({ key: 'other', dir: 1 });
  });

  it('orders clinical priority by urgency, not alphabetically', () => {
    const db = loadedDb();
    const sorted = sortRows(queueRows(db, 'referrals'), { key: 'priority', dir: 1 }, (r) => r.priorityRank).map((r) => r.priority);
    expect([...new Set(sorted)]).toEqual(['urgent', 'expedited', 'routine']);
  });
});

describe('identity conflict flag', () => {
  it('is dropped from rows once identity is verified, and PA holds are listed last', () => {
    const db = loadedDb();
    const r = referralFor(db, 'packet-01');
    const row = () => queueRows(db, 'referrals').find((x) => x.fixtureKey === 'packet-01')!;
    expect(row().identityConflict).toContain('1958-06-21');
    expect(row().blockers.at(-1)!.code).toBe('PA_PENDING');
    const conflicts = computeCurrent(db, r.id).identity.conflicts;
    resolveIdentity(db, r.id, { 'patient.dob': '1958-06-12' }, conflicts.flatMap((c) => c.values.flatMap((v) => v.factIds)), 'Verified (test)', INTAKE, rev(db, r.id));
    expect(row().identityConflict).toBeNull();
  });
});
