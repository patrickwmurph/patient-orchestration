/** Claim and release: permissions, audit, no effect on rules or readiness, Dashboard counts. */
import { describe, expect, it } from 'vitest';
import { claimTask, correctObservation, releaseTask } from '../../src/server/services/mutations';
import { workflowDashboard } from '../../src/server/workflow-dashboard';
import { workbenchView } from '../../src/server/workbench-view';
import { queueRows } from '../../src/server/queue-view';
import { canClaim, canRelease } from '../../src/lib/permissions';
import { ForbiddenError, ValidationError, type DB } from '../../src/server/db';
import type { Actor } from '../../src/server/services/audit';
import { AUTH, CLINICAL, INTAKE, IT, loadedDb, obsId, referralFor, rev } from '../helpers/testdb';

const SPECIALIST: Actor = { name: 'auth.demo', role: 'auth' };
const OTHER: Actor = { name: 'auth.other', role: 'auth' };
const OPS: Actor = { name: 'ops.demo', role: 'ops' };

const taskOf = (db: DB, referralId: string, key = 'auth:pa-request') =>
  db.prepare("SELECT id, status, assigned_to FROM tasks WHERE referral_id=? AND task_key=? AND status<>'closed'").get(referralId, key) as { id: string; status: string; assigned_to: string | null };
const outcomes = (db: DB) => ['assessment', 'holds', 'evaluations', 'decision_events', 'epic_events', 'readiness_history'].map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all());
const authFigures = (db: DB) => {
  const d = workflowDashboard(db);
  return [d.authorization.find((a) => a.key === 'actionable')!.unclaimed, d.queues.find((q) => q.key === 'authorization')!.unassigned, d.summary.authorizationActionable];
};
const ada = () => {
  const db = loadedDb();
  const id = referralFor(db, 'packet-02').id;
  return { db, id, task: taskOf(db, id).id };
};

describe('claim and release', () => {
  it('updates assignment and Dashboard counts, writes audit history and changes no outcome', () => {
    const { db, id, task } = ada();
    const before = outcomes(db);
    expect(authFigures(db)).toEqual([2, 2, 2]);
    claimTask(db, task, SPECIALIST);
    expect(taskOf(db, id)).toMatchObject({ status: 'in_progress', assigned_to: 'auth.demo' });
    expect(authFigures(db)).toEqual([1, 1, 2]);
    expect(queueRows(db, 'authorization').filter((r) => r.id === id)).toHaveLength(1);
    releaseTask(db, task, SPECIALIST);
    expect(taskOf(db, id)).toMatchObject({ status: 'open', assigned_to: null });
    expect(authFigures(db)).toEqual([2, 2, 2]);
    expect(outcomes(db)).toEqual(before);
    const log = db.prepare("SELECT action, actor, before_json FROM audit_events WHERE entity_id=? AND action IN ('task.claimed','task.released') ORDER BY rowid").all(task) as { action: string; actor: string; before_json: string }[];
    expect(log.map((a) => [a.action, a.actor])).toEqual([['task.claimed', 'auth.demo'], ['task.released', 'auth.demo']]);
    expect(JSON.parse(log[1].before_json)).toEqual({ assigned_to: 'auth.demo' });
    expect(workbenchView(db, id, 'auth')!.timeline[0].headline).toMatch(/^Task released: Prior authorization request/);
  });

  it('refuses unauthorized users and other people\'s claims; IT may release', () => {
    const { db, id, task } = ada();
    for (const actor of [CLINICAL, OPS]) expect(() => claimTask(db, task, actor)).toThrow(ForbiddenError);
    expect(() => releaseTask(db, task, SPECIALIST)).toThrow(ValidationError);
    claimTask(db, task, SPECIALIST);
    expect(() => claimTask(db, task, OTHER)).toThrow(ValidationError);
    for (const actor of [OTHER, INTAKE, CLINICAL, OPS]) expect(() => releaseTask(db, task, actor)).toThrow(ForbiddenError);
    expect(taskOf(db, id).assigned_to).toBe('auth.demo');
    releaseTask(db, task, IT);
    expect(taskOf(db, id).assigned_to).toBeNull();
    expect([canClaim('clinical', 'authorization'), canRelease('auth', 'authorization', 'auth.demo'), canRelease('auth', 'authorization', 'it.demo'), canRelease('it', 'authorization', 'auth.demo')]).toEqual([false, true, false, true]);
    expect(AUTH.role).toBe('auth');
  });

  it('keeps one consistent assignment when a claimed task is blocked and later unblocked', () => {
    const { db, id, task } = ada();
    const setCoverage = (status: string) => correctObservation(db, id, obsId(db, id, 'benefits:0', 'benefits.status'), status, `TEST FIXTURE ${status}`, INTAKE, rev(db, id));
    claimTask(db, task, SPECIALIST);
    setCoverage('inactive');
    expect(taskOf(db, id)).toMatchObject({ status: 'blocked', assigned_to: 'auth.demo' });
    setCoverage('active');
    expect(taskOf(db, id)).toMatchObject({ status: 'in_progress', assigned_to: 'auth.demo' });
    setCoverage('inactive');
    releaseTask(db, task, SPECIALIST);
    expect(taskOf(db, id)).toMatchObject({ status: 'blocked', assigned_to: null });
    setCoverage('active');
    expect(taskOf(db, id)).toMatchObject({ status: 'open', assigned_to: null });
  });

  it('works the same way in the intake and clinical queues', () => {
    const db = loadedDb();
    const farah = referralFor(db, 'packet-07').id;
    const elias = referralFor(db, 'packet-06').id;
    for (const [id, key, actor] of [[farah, 'clinical:clinical-review', CLINICAL], [elias, 'intake:evidence-request:HMO-1', INTAKE]] as const) {
      const t = taskOf(db, id, key);
      claimTask(db, t.id, actor);
      releaseTask(db, t.id, actor);
      expect(taskOf(db, id, key)).toMatchObject({ status: 'open', assigned_to: null });
    }
  });
});
