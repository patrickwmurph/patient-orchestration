import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config';

export type DB = Database.Database;

const g = globalThis as unknown as { __northpointDb?: Map<string, DB> };

/** Apply mandatory per-connection pragmas (README: foreign keys ON, WAL, busy timeout). */
export function configure(db: DB): DB {
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  return db;
}

export function openDb(dbPath: string = config.dbPath): DB {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  return configure(new Database(dbPath));
}

/** Shared connection per DB path for the server process. */
export function getDb(dbPath: string = config.dbPath): DB {
  g.__northpointDb ??= new Map();
  let db = g.__northpointDb.get(dbPath);
  if (!db || !db.open) {
    if (!fs.existsSync(dbPath)) {
      throw new SetupError(`Database not found at ${dbPath}. Run "npm run db:init" then "npm run db:stage".`);
    }
    db = openDb(dbPath);
    g.__northpointDb.set(dbPath, db);
  }
  return db;
}

export function closeAll(): void {
  for (const db of g.__northpointDb?.values() ?? []) if (db.open) db.close();
  g.__northpointDb?.clear();
}

/** Create a database from db/schema.sql (the approved executable schema). */
export function initSchema(db: DB, schemaPath: string = config.schemaPath): void {
  const sql = fs.readFileSync(schemaPath, 'utf8');
  db.exec(sql);
  configure(db);
  // D20: seed the operational simulation clock (forward-only afterwards; see services/sim-clock.ts).
  const now = nowIso();
  const seeded = db.prepare("INSERT OR IGNORE INTO sim_clock(id, current_at, updated_at, updated_by) VALUES (1, ?, ?, 'system')").run(config.simulationStart, now);
  if (seeded.changes) {
    db.prepare("INSERT INTO sim_clock_changes(id, from_at, to_at, actor, actor_role, reason, real_at) VALUES (?, NULL, ?, 'system', 'system', ?, ?)").run(
      randomUUID(), config.simulationStart, 'Initial operational clock (exercise snapshot default)', now,
    );
  }
}

export function isInitialized(db: DB): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='referrals'").get();
}

export const uuid = (): string => randomUUID();
export const nowIso = (): string => new Date().toISOString();

export class SetupError extends Error {}
/** Raised when an optimistic-concurrency revision check fails. */
export class StaleRevisionError extends Error {
  constructor(public expected: number, public actual: number) {
    super(`Stale edit rejected: referral is at revision ${actual}, edit was based on revision ${expected}. Reload and retry.`);
  }
}
export class ValidationError extends Error {}
export class ForbiddenError extends Error {}
