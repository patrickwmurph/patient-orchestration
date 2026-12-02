/** Create the SQLite database from db/schema.sql (refuses to overwrite an existing DB). */
import fs from 'node:fs';
import { config } from '../src/server/config';
import { openDb, initSchema, isInitialized } from '../src/server/db';

if (fs.existsSync(config.dbPath)) {
  const db = openDb();
  if (isInitialized(db)) {
    console.log(`Database already initialized at ${config.dbPath}. Use "npm run db:reset -- --yes" to recreate.`);
    process.exit(0);
  }
  initSchema(db);
  db.close();
} else {
  const db = openDb();
  initSchema(db);
  db.close();
}
console.log(`Initialized SQLite schema at ${config.dbPath} (foreign_keys=ON, WAL).`);
