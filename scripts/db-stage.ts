/** Stage the separately supplied PDF/JSON pairs (metadata + hashes only; does not load). */
import { config } from '../src/server/config';
import { openDb, isInitialized } from '../src/server/db';
import { scanFixtures, stageFixtures } from '../src/server/services/stage';

const db = openDb();
if (!isInitialized(db)) {
  console.error('Database not initialized. Run "npm run db:init" first.');
  process.exit(1);
}
const inv = scanFixtures();
const r = stageFixtures(db, inv);
console.log(`Fixture folders: ${config.fixtureJsonDir} | ${config.fixturePdfDir}`);
console.log(`Staged ${r.staged}, unchanged ${r.unchanged}, pairs found ${inv.pairs.length}/${config.expectedFixtureCount}.`);
if (r.errors.length) {
  console.error('SETUP ERRORS:\n - ' + r.errors.join('\n - '));
  process.exit(2);
}
console.log('Packets are staged only. Load them from Incoming Documents in the UI (or "npm run db:load-all").');
db.close();
