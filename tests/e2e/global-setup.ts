import fs from 'node:fs';
import path from 'node:path';
import { openDb, initSchema } from '../../src/server/db';
import { scanFixtures, stageFixtures } from '../../src/server/services/stage';

/**
 * Resets the isolated e2e database. Runs from the webServer command BEFORE the Next server starts
 * (Playwright starts webServer before globalSetup, so resetting there would leave the server
 * holding a connection to the deleted file).
 */
export default function resetE2eDb() {
  const db = path.join(__dirname, '..', '..', 'var', 'e2e.db');
  for (const s of ['', '-wal', '-shm']) fs.rmSync(db + s, { force: true });
  const conn = openDb(db);
  initSchema(conn, path.join(__dirname, '..', '..', 'db', 'schema.sql'));
  stageFixtures(conn, scanFixtures(path.join(__dirname, '../../data/json'), path.join(__dirname, '../../data/pdfs')));
  conn.close();
}

if (process.argv[1] && /global-setup\.ts$/.test(process.argv[1])) resetE2eDb();
