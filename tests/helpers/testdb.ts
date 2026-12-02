import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, initSchema, type DB } from '../../src/server/db';
import { scanFixtures, stageFixtures } from '../../src/server/services/stage';
import { loadAllRemaining } from '../../src/server/services/importer';
import type { Actor } from '../../src/server/services/audit';
import { ROOT } from './manifest-facts';

export const INTAKE: Actor = { name: 'intake.test', role: 'intake' };
export const CLINICAL: Actor = { name: 'rn.test', role: 'clinical' };
export const AUTH: Actor = { name: 'auth.test', role: 'auth' };
export const IT: Actor = { name: 'it.test', role: 'it' };

export function tmpDir(prefix = 'npw-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function freshDb(opts: { jsonDir?: string; pdfDir?: string } = {}): DB {
  const db = openDb(path.join(tmpDir(), 'test.db'));
  initSchema(db, path.join(ROOT, 'db/schema.sql'));
  stageFixtures(db, scanFixtures(opts.jsonDir ?? path.join(ROOT, 'data/json'), opts.pdfDir ?? path.join(ROOT, 'data/pdfs')));
  return db;
}

export function loadedDb(): DB {
  const db = freshDb();
  const r = loadAllRemaining(db, INTAKE);
  const failed = r.filter((x) => x.error);
  if (failed.length) throw new Error(`load failed: ${failed.map((f) => `${f.fixtureKey}: ${f.error}`).join('; ')}`);
  return db;
}

export const referralFor = (db: DB, fixtureKey: string) =>
  db.prepare('SELECT r.id, r.revision FROM referrals r JOIN incoming_packets p ON p.id=r.packet_id WHERE p.fixture_key=?').get(fixtureKey) as { id: string; revision: number };

export const assessmentOf = (db: DB, referralId: string) => db.prepare('SELECT * FROM assessment WHERE referral_id=?').get(referralId) as Record<string, string | number | null>;
export const openTasks = (db: DB, referralId: string) =>
  Object.fromEntries((db.prepare("SELECT task_key, status FROM tasks WHERE referral_id=? AND status<>'closed' ORDER BY task_key").all(referralId) as { task_key: string; status: string }[]).map((t) => [t.task_key, t.status]));
export const openHolds = (db: DB, referralId: string) => (db.prepare('SELECT code FROM holds WHERE referral_id=? AND closed_at IS NULL ORDER BY code').all(referralId) as { code: string }[]).map((h) => h.code);
export const latestResults = (db: DB, referralId: string) =>
  Object.fromEntries(
    (db.prepare('SELECT rr.rule_code, rr.outcome, rr.details_json FROM rule_results rr JOIN assessment a ON a.evaluation_id=rr.evaluation_id WHERE a.referral_id=?').all(referralId) as { rule_code: string; outcome: string; details_json: string }[]).map((r) => [r.rule_code, { outcome: r.outcome, details: JSON.parse(r.details_json ?? '{}') }]),
  );
export const obsId = (db: DB, referralId: string, groupKey: string, fieldKey: string) =>
  (db.prepare('SELECT id FROM observations o WHERE referral_id=? AND group_key=? AND field_key=? AND NOT EXISTS (SELECT 1 FROM observations x WHERE x.supersedes_id=o.id)').get(referralId, groupKey, fieldKey) as { id: string }).id;
export const rev = (db: DB, referralId: string) => (db.prepare('SELECT revision FROM referrals WHERE id=?').get(referralId) as { revision: number }).revision;
export const events = (db: DB, referralId: string) =>
  db.prepare('SELECT event_type, idempotency_key, status, external_id, payload_json, first_dispatched_at FROM epic_events WHERE referral_id=? ORDER BY created_at, rowid').all(referralId) as {
    event_type: string; idempotency_key: string; status: string; external_id: string | null; payload_json: string; first_dispatched_at: string | null;
  }[];
