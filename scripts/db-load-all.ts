/** Load all remaining staged packets through the shared importer (same path as the UI button), then dispatch Epic outbox once. */
import { openDb } from '../src/server/db';
import { loadAllRemaining } from '../src/server/services/importer';
import { runWorker } from '../src/server/epic/worker';

const db = openDb();
const results = loadAllRemaining(db, { name: 'intake.cli', role: 'intake' });
for (const r of results) console.log(`${r.fixtureKey}: ${r.error ? `FAILED — ${r.error}` : r.duplicate ? 'already loaded' : 'loaded'}`);
const sent = runWorker(db);
for (const s of sent) console.log(`epic ${s.key}: ${s.outcome} ${s.detail}`);
db.close();
