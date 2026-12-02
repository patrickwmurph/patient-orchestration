/**
 * Patient-level validation: loads all ten packets into a fresh temporary DB through the shared
 * importer + engine, then compares each against the independent fixture
 * tests/expected/expected-outcomes.json. Discrepancies are printed, never auto-corrected.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, initSchema } from '../src/server/db';
import { scanFixtures, stageFixtures } from '../src/server/services/stage';
import { loadAllRemaining } from '../src/server/services/importer';
import { runWorker } from '../src/server/epic/worker';

const root = process.cwd();
const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'npw-validate-')), 'v.db'));
initSchema(db);
stageFixtures(db, scanFixtures());
const loads = loadAllRemaining(db, { name: 'validator', role: 'intake' });
runWorker(db);
const expected = JSON.parse(fs.readFileSync(path.join(root, 'tests/expected/expected-outcomes.json'), 'utf8')).cases;
const AB: Record<string, string> = { supported: 'S', not_met: 'N', insufficient_conflicting: 'I', not_applicable: 'NA' };
let mismatches = 0;
console.log('fixture    patient            priority      identity     coverage  PA req/state           evidence                 clearance     criteria(DOC/Q1/Q2/REP/HMO)  queues                         epic@load  result');
for (const l of loads) {
  if (l.error) { console.log(`${l.fixtureKey} LOAD FAILED: ${l.error}`); mismatches++; continue; }
  const id = l.referralId!;
  const a = db.prepare('SELECT * FROM assessment WHERE referral_id=?').get(id) as Record<string, string | number>;
  const res = Object.fromEntries((db.prepare('SELECT rule_code, outcome, details_json FROM rule_results WHERE evaluation_id=?').all(a.evaluation_id) as { rule_code: string; outcome: string; details_json: string }[]).map((r) => [r.rule_code, r]));
  const tasks = Object.fromEntries((db.prepare("SELECT task_key, status FROM tasks WHERE referral_id=? AND status<>'closed'").all(id) as { task_key: string; status: string }[]).map((t) => [t.task_key, t.status]));
  const holds = (db.prepare('SELECT code FROM holds WHERE referral_id=? AND closed_at IS NULL ORDER BY code').all(id) as { code: string }[]).map((h) => h.code);
  const epicInit = !!db.prepare("SELECT 1 FROM epic_events WHERE referral_id=? AND event_type='initial'").get(id);
  const snap = JSON.parse(res.SNAPSHOT.details_json);
  const q2 = JSON.parse(res['QUAL-2'].details_json);
  const crit = Object.fromEntries(['DOC-1', 'QUAL-1', 'QUAL-2', 'REPEAT-1', 'HMO-1'].map((c) => [c, AB[res[c].outcome]]));
  const e = expected[l.fixtureKey];
  const got: Record<string, unknown> = {
    priority: a.priority, identity: a.identity_state, coverage: a.coverage_state, exact_plan: a.exact_plan, pa_requirement: a.pa_requirement, criteria: crit,
    qual2_branches: { a: q2.branch_a, b: q2.branch_b }, evidence_state: a.evidence_state, clinical_clearance: a.clinical_clearance, pa_state: a.pa_state,
    pa_prep_ready: snap.assessment.paPrepReady, non_pa_gates_pass: !!a.non_pa_gates_pass, scheduling_eligible: !!a.scheduling_eligible, holds,
    tasks: Object.fromEntries(Object.entries(tasks).sort()), epic_initial_at_load: epicInit,
  };
  const diffs = Object.keys(got).filter((k) => JSON.stringify(got[k]) !== JSON.stringify(k === 'tasks' ? Object.fromEntries(Object.entries(e[k]).sort()) : e[k]));
  mismatches += diffs.length;
  const queues = [...new Set(Object.entries(tasks).filter(([, status]) => status !== 'blocked').map(([k]) => k.split(':')[0]))].join(',');
  console.log(
    `${l.fixtureKey.padEnd(10)} ${String(e.patient).padEnd(18)} ${String(a.priority).padEnd(13)} ${String(a.identity_state).padEnd(12)} ${String(a.coverage_state).padEnd(9)} ${`${a.pa_requirement}/${a.pa_state}`.padEnd(22)} ${String(a.evidence_state).padEnd(24)} ${String(a.clinical_clearance).padEnd(13)} ${Object.values(crit).join('/').padEnd(28)} ${queues.padEnd(30)} ${String(epicInit).padEnd(10)} ${diffs.length ? 'MISMATCH ' + diffs.map((k) => `${k}: got ${JSON.stringify(got[k])} expected ${JSON.stringify(e[k])}`).join(' | ') : 'MATCH'}`,
  );
}
console.log(`\n${loads.length} packets loaded; ${mismatches} field mismatches against independent expected results.`);
process.exit(mismatches ? 1 : 0);
