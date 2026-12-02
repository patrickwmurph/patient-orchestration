/**
 * All ten supplied packets, loaded from an empty DB through the shared importer and engine,
 * compared against the independent hand-derived fixture tests/expected/expected-outcomes.json.
 * Runtime code never reads that file.
 */
import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { DB } from '../../src/server/db';
import { runWorker } from '../../src/server/epic/worker';
import { ROOT } from '../helpers/manifest-facts';
import { assessmentOf, loadedDb, latestResults, openHolds, openTasks, referralFor, events } from '../helpers/testdb';

const expected = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/expected/expected-outcomes.json'), 'utf8')).cases as Record<string, Record<string, unknown>>;
const AB: Record<string, string> = { supported: 'S', not_met: 'N', insufficient_conflicting: 'I', not_applicable: 'NA' };

let db: DB;
beforeAll(() => {
  db = loadedDb();
  runWorker(db);
});

describe('ten supplied packets vs independent expected results', () => {
  it('exactly ten referrals loaded, one per packet', () => {
    expect((db.prepare('SELECT COUNT(*) c FROM referrals').get() as { c: number }).c).toBe(10);
    expect(Object.keys(expected)).toHaveLength(10);
  });

  for (const key of Object.keys(expected).sort()) {
    it(`${key} ${expected[key].patient}`, () => {
      const e = expected[key];
      const r = referralFor(db, key);
      const a = assessmentOf(db, r.id);
      const res = latestResults(db, r.id);
      const got = {
        priority: a.priority,
        identity: a.identity_state,
        coverage: a.coverage_state,
        exact_plan: a.exact_plan,
        pa_requirement: a.pa_requirement,
        criteria: Object.fromEntries(['DOC-1', 'QUAL-1', 'QUAL-2', 'REPEAT-1', 'HMO-1'].map((c) => [c, AB[res[c].outcome]])),
        qual2_branches: { a: res['QUAL-2'].details.branch_a, b: res['QUAL-2'].details.branch_b },
        evidence_state: a.evidence_state,
        clinical_clearance: a.clinical_clearance,
        pa_state: a.pa_state,
        pa_prep_ready: res.SNAPSHOT.details.assessment.paPrepReady,
        non_pa_gates_pass: !!a.non_pa_gates_pass,
        scheduling_eligible: !!a.scheduling_eligible,
        holds: openHolds(db, r.id),
        tasks: openTasks(db, r.id),
        epic_initial_at_load: events(db, r.id).some((x) => x.event_type === 'initial'),
      };
      const want = Object.fromEntries(Object.keys(got).map((k) => [k, k === 'tasks' ? Object.fromEntries(Object.entries(e[k] as object).sort()) : e[k]]));
      expect(got).toEqual(want);
      // All 15 rule IDs persisted with explanations
      expect(Object.keys(res).filter((k) => k !== 'SNAPSHOT').sort()).toHaveLength(15);
      if (e.epic_initial_payload) {
        const init = events(db, r.id).find((x) => x.event_type === 'initial')!;
        const p = JSON.parse(init.payload_json);
        expect({ pa_state: p.pa.state, scheduling_eligible: p.scheduling_eligible }).toEqual(e.epic_initial_payload);
        expect(init.status).toBe('acknowledged');
      }
    });
  }

  it('PRI-1 cases recorded an immediate urgent notification regardless of admin state', () => {
    const n = db.prepare("SELECT p.fixture_key FROM audit_events a JOIN referrals r ON r.id=a.referral_id JOIN incoming_packets p ON p.id=r.packet_id WHERE a.action='clinical.urgent_notification' ORDER BY 1").all() as { fixture_key: string }[];
    expect(n.map((x) => x.fixture_key)).toEqual(['packet-07', 'packet-08']);
  });

  it('every material rule result links source evidence with a PDF page', () => {
    const rows = db
      .prepare("SELECT rr.rule_code, COUNT(o.id) n, SUM(CASE WHEN o.page IS NULL THEN 1 ELSE 0 END) nopage FROM rule_results rr JOIN assessment a ON a.evaluation_id=rr.evaluation_id JOIN rule_evidence re ON re.result_id=rr.id JOIN observations o ON o.id=re.observation_id GROUP BY rr.id")
      .all() as { rule_code: string; n: number; nopage: number }[];
    expect(rows.length).toBeGreaterThan(80);
    expect(rows.every((r) => r.nopage === 0)).toBe(true);
  });

  it('no fixture decision leakage: source-assigned team text and empty event arrays never create queue membership or approvals', () => {
    expect((db.prepare("SELECT COUNT(*) c FROM decision_events").get() as { c: number }).c).toBe(0);
    expect((db.prepare("SELECT COUNT(*) c FROM assessment WHERE pa_state='approved' OR clinical_clearance='cleared'").get() as { c: number }).c).toBe(0);
  });
});
