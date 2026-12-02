import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadPacket, loadAllRemaining } from '../../src/server/services/importer';
import { scanFixtures } from '../../src/server/services/stage';
import { ROOT } from '../helpers/manifest-facts';
import { freshDb, INTAKE, CLINICAL, tmpDir } from '../helpers/testdb';

const packetId = (db: ReturnType<typeof freshDb>, key: string) => (db.prepare('SELECT id FROM incoming_packets WHERE fixture_key=?').get(key) as { id: string }).id;

function fixtureCopy(mutate?: (file: string, json: Record<string, unknown>) => void, dropPdf?: string) {
  const dir = tmpDir('npw-fix-');
  const jd = path.join(dir, 'json');
  const pd = path.join(dir, 'pdfs');
  fs.mkdirSync(jd);
  fs.mkdirSync(pd);
  for (const f of fs.readdirSync(path.join(ROOT, 'data/json')).filter((x) => x.endsWith('.json'))) {
    const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/json', f), 'utf8'));
    mutate?.(f, j);
    fs.writeFileSync(path.join(jd, f), JSON.stringify(j));
  }
  for (const f of fs.readdirSync(path.join(ROOT, 'data/pdfs')).filter((x) => x.endsWith('.pdf'))) if (f !== dropPdf) fs.copyFileSync(path.join(ROOT, 'data/pdfs', f), path.join(pd, f));
  return { jsonDir: jd, pdfDir: pd };
}

describe('staging', () => {
  it('stages ten pairs without loading or evaluating anything', () => {
    const db = freshDb();
    expect((db.prepare("SELECT COUNT(*) c FROM incoming_packets WHERE status='staged'").get() as { c: number }).c).toBe(10);
    expect((db.prepare('SELECT COUNT(*) c FROM referrals').get() as { c: number }).c).toBe(0);
  });
  it('missing fixture is a visible setup error, not invented data', () => {
    const f = fixtureCopy(undefined, 'Patient_03_Beren_Solas.pdf');
    const inv = scanFixtures(f.jsonDir, f.pdfDir);
    expect(inv.pairs).toHaveLength(9);
    expect(inv.errors.join(' ')).toMatch(/Patient_03_Beren_Solas\.pdf" not found/);
    expect(inv.errors.join(' ')).toMatch(/Expected 10 PDF\/JSON pairs, found 9/);
  });
});

describe('importer', () => {
  it('loads individually, then remaining via the same importer; duplicate load creates no duplicate referral', () => {
    const db = freshDb();
    const first = loadPacket(db, packetId(db, 'packet-01'), INTAKE);
    expect(first.error).toBeNull();
    const again = loadPacket(db, packetId(db, 'packet-01'), INTAKE);
    expect(again.duplicate).toBe(true);
    expect(again.referralId).toBe(first.referralId);
    const rest = loadAllRemaining(db, INTAKE);
    expect(rest).toHaveLength(9);
    expect((db.prepare('SELECT COUNT(*) c FROM referrals').get() as { c: number }).c).toBe(10);
  });
  it('preserves the original JSON manifest verbatim and every source leaf as an observation with a page', () => {
    const db = freshDb();
    const r = loadPacket(db, packetId(db, 'packet-01'), INTAKE);
    const row = db.prepare('SELECT raw_manifest FROM referrals WHERE id=?').get(r.referralId) as { raw_manifest: string };
    expect(row.raw_manifest).toBe(fs.readFileSync(path.join(ROOT, 'data/json/Patient_01_Tessa_Lornwell.json'), 'utf8'));
    const bad = db.prepare("SELECT COUNT(*) c FROM observations WHERE referral_id=? AND origin='pdf' AND (page IS NULL OR document_id IS NULL)").get(r.referralId) as { c: number };
    expect(bad.c).toBe(0);
    // conflicting DOB observations are both stored independently
    const dobs = db.prepare("SELECT DISTINCT normalized_value v FROM observations WHERE referral_id=? AND field_key='patient.dob'").all(r.referralId) as { v: string }[];
    expect(dobs.map((d) => JSON.parse(d.v)).sort()).toEqual(['1958-06-12', '1958-06-21']);
  });
  it('original PDF evidence and audit are immutable (DB triggers)', () => {
    const db = freshDb();
    loadPacket(db, packetId(db, 'packet-02'), INTAKE);
    expect(() => db.prepare("UPDATE observations SET normalized_value='\"x\"'").run()).toThrow(/append observation instead/);
    expect(() => db.prepare('DELETE FROM observations').run()).toThrow(/source evidence immutable/);
    expect(() => db.prepare('DELETE FROM audit_events').run()).toThrow(/audit immutable/);
  });
  it('page reference outside PDF bounds fails visibly and rolls back completely', () => {
    const f = fixtureCopy((file, j) => {
      if (file.startsWith('Patient_04')) (j.diagnostic_tests as { source_pages: number[] }[])[0].source_pages = [99];
    });
    const db = freshDb(f);
    const r = loadPacket(db, packetId(db, 'packet-04'), INTAKE);
    expect(r.error).toMatch(/page 99 outside PDF bounds/);
    const p = db.prepare("SELECT status, last_error FROM incoming_packets WHERE fixture_key='packet-04'").get() as { status: string; last_error: string };
    expect(p.status).toBe('failed');
    expect((db.prepare('SELECT COUNT(*) c FROM referrals').get() as { c: number }).c).toBe(0);
    expect((db.prepare('SELECT COUNT(*) c FROM observations').get() as { c: number }).c).toBe(0);
  });
  it('unrecognized source field fails validation (never silently discarded)', () => {
    const f = fixtureCopy((file, j) => {
      if (file.startsWith('Patient_05')) (j.referral as Record<string, unknown>).surprise_field = 'x';
    });
    const db = freshDb(f);
    expect(loadPacket(db, packetId(db, 'packet-05'), INTAKE).error).toMatch(/Manifest validation failed/);
  });
  it('manifest/PDF hash mismatch is rejected', () => {
    const f = fixtureCopy((file, j) => {
      if (file.startsWith('Patient_06')) (j.source_pdf as { sha256: string }).sha256 = 'a'.repeat(64);
    });
    const db = freshDb(f);
    expect(loadPacket(db, packetId(db, 'packet-06'), INTAKE).error).toMatch(/SHA-256 does not match/);
  });
  it('every operational role may process incoming documents (D8)', () => {
    const db = freshDb();
    expect(loadPacket(db, packetId(db, 'packet-01'), CLINICAL).error).toBeNull();
  });
});
