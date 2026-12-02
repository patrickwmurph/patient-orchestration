import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { config } from '../config';
import { type DB, nowIso, uuid } from '../db';
import { audit } from './audit';

export const sha256File = (p: string) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

export interface FixtureInventory {
  jsonDir: string;
  pdfDir: string;
  pairs: { fixtureKey: string; jsonPath: string; pdfPath: string; receivedAt: string | null }[];
  errors: string[];
}

/** Scan fixture folders. Missing or unpaired fixtures are reported, never invented. */
export function scanFixtures(jsonDir: string = config.fixtureJsonDir, pdfDir: string = config.fixturePdfDir): FixtureInventory {
  const errors: string[] = [];
  const pairs: FixtureInventory['pairs'] = [];
  if (!fs.existsSync(jsonDir)) errors.push(`Fixture JSON folder not found: ${jsonDir}`);
  if (!fs.existsSync(pdfDir)) errors.push(`Fixture PDF folder not found: ${pdfDir}`);
  if (errors.length) return { jsonDir, pdfDir, pairs, errors };
  const jsons = fs.readdirSync(jsonDir).filter((f) => f.toLowerCase().endsWith('.json')).sort();
  const pdfs = new Set(fs.readdirSync(pdfDir).filter((f) => f.toLowerCase().endsWith('.pdf')));
  const usedPdfs = new Set<string>();
  for (const j of jsons) {
    const jp = path.join(jsonDir, j);
    let key: string | undefined;
    let pdfName: string | undefined;
    let received: string | null = null;
    try {
      const m = JSON.parse(fs.readFileSync(jp, 'utf8'));
      key = m?.dataset_record_key;
      pdfName = m?.source_pdf?.filename;
      received = m?.referral?.received_date ?? null;
    } catch (e) {
      errors.push(`${j}: not valid JSON (${(e as Error).message})`);
      continue;
    }
    if (typeof key !== 'string' || typeof pdfName !== 'string') {
      errors.push(`${j}: missing dataset_record_key or source_pdf.filename`);
      continue;
    }
    if (!pdfs.has(pdfName)) {
      errors.push(`${j}: paired PDF "${pdfName}" not found in ${pdfDir}`);
      continue;
    }
    usedPdfs.add(pdfName);
    pairs.push({ fixtureKey: key, jsonPath: jp, pdfPath: path.join(pdfDir, pdfName), receivedAt: received });
  }
  for (const p of pdfs) if (!usedPdfs.has(p)) errors.push(`PDF "${p}" has no paired JSON manifest`);
  const dupKeys = pairs.map((p) => p.fixtureKey).filter((k, i, a) => a.indexOf(k) !== i);
  for (const k of new Set(dupKeys)) errors.push(`Duplicate fixture key ${k}`);
  if (pairs.length !== config.expectedFixtureCount) errors.push(`Expected ${config.expectedFixtureCount} PDF/JSON pairs, found ${pairs.length}. Missing fixtures are a setup error; no data is invented.`);
  return { jsonDir, pdfDir, pairs, errors };
}

/**
 * Stage manifest metadata only (paths + hashes). Does not load or evaluate: Load is a
 * separate explicit user action (CLAUDE.md: do not load automatically).
 */
export function stageFixtures(db: DB, inv: FixtureInventory = scanFixtures()): { staged: number; unchanged: number; errors: string[] } {
  let staged = 0;
  let unchanged = 0;
  const errors = [...inv.errors];
  const tx = db.transaction(() => {
    for (const p of inv.pairs) {
      const jh = sha256File(p.jsonPath);
      const ph = sha256File(p.pdfPath);
      const rel = (x: string) => path.relative(config.root, x);
      const existing = db.prepare('SELECT * FROM incoming_packets WHERE fixture_key=?').get(p.fixtureKey) as { id: string; status: string; json_hash: string; pdf_hash: string } | undefined;
      if (existing) {
        if (existing.json_hash === jh && existing.pdf_hash === ph) {
          unchanged++;
          continue;
        }
        if (existing.status === 'loaded') {
          errors.push(`${p.fixtureKey}: fixture files changed after load; loaded evidence is immutable. Reset the demo to re-stage.`);
          continue;
        }
        db.prepare('UPDATE incoming_packets SET pdf_path=?, json_path=?, pdf_hash=?, json_hash=?, status=?, last_error=NULL, received_at=? WHERE id=?').run(rel(p.pdfPath), rel(p.jsonPath), ph, jh, 'staged', p.receivedAt, existing.id);
        staged++;
        continue;
      }
      const id = uuid();
      db.prepare('INSERT INTO incoming_packets(id, fixture_key, pdf_path, json_path, pdf_hash, json_hash, status, received_at) VALUES (?,?,?,?,?,?,?,?)').run(id, p.fixtureKey, rel(p.pdfPath), rel(p.jsonPath), ph, jh, 'staged', p.receivedAt);
      audit(db, { referralId: null, actor: 'system', entityType: 'incoming_packet', entityId: id, action: 'packet.staged', after: { fixture_key: p.fixtureKey, pdf: rel(p.pdfPath), json: rel(p.jsonPath), pdf_sha256: ph, json_sha256: jh } });
      staged++;
    }
  });
  tx();
  return { staged, unchanged, errors };
}

