/**
 * DESTRUCTIVE demo reset: deletes the local SQLite database file (evidence/audit tables are
 * append-only by trigger, so reset recreates the file) then re-initializes and re-stages.
 * Requires explicit confirmation: npm run db:reset -- --yes
 */
import fs from 'node:fs';
import { config } from '../src/server/config';
import { openDb, initSchema } from '../src/server/db';
import { scanFixtures, stageFixtures } from '../src/server/services/stage';

if (!process.argv.includes('--yes')) {
  console.error(`Refusing to reset without confirmation.\nThis permanently deletes ${config.dbPath} (all loaded referrals, corrections, decisions, audit and Epic logs).\nRun: npm run db:reset -- --yes`);
  process.exit(1);
}
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(config.dbPath + suffix, { force: true });
const db = openDb();
initSchema(db);
const r = stageFixtures(db, scanFixtures());
console.log(`Reset complete: new database at ${config.dbPath}; staged ${r.staged} packet(s).`);
if (r.errors.length) console.error('SETUP ERRORS:\n - ' + r.errors.join('\n - '));
db.close();
