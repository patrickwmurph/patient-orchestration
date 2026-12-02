/**
 * Transactional importer: validate staged fixture -> adapter -> immutable evidence ->
 * evaluation -> assessment/holds/tasks/outbox, all in one transaction. On any error the
 * transaction rolls back and the packet is marked failed with a visible error.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { type DB, nowIso, uuid } from '../db';
import { sourcePacketSchema } from '../source-schema';
import { adaptSourcePacket, ADAPTER_VERSION } from '../adapter';
import { audit, type Actor, requireCapability } from './audit';
import { sha256File } from './stage';
import { evaluateAndPersist, type EvaluationDiff } from './evaluate';

export interface LoadResult { packetId: string; fixtureKey: string; referralId: string | null; duplicate: boolean; error: string | null; diff?: EvaluationDiff }

/** Count /Type /Page objects (excluding /Pages) as a structural page-count check. */
export function pdfPageCount(buf: Buffer): number {
  return (buf.toString('latin1').match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length;
}

export function loadPacket(db: DB, packetId: string, actor: Actor): LoadResult {
  requireCapability(actor, 'packet.load', 'Loading a packet');
  const p = db.prepare('SELECT * FROM incoming_packets WHERE id=?').get(packetId) as
    | { id: string; fixture_key: string; pdf_path: string; json_path: string; pdf_hash: string; json_hash: string; status: string }
    | undefined;
  if (!p) throw new Error('Packet not found');
  const existing = db.prepare('SELECT id FROM referrals WHERE packet_id=?').get(packetId) as { id: string } | undefined;
  if (existing) return { packetId, fixtureKey: p.fixture_key, referralId: existing.id, duplicate: true, error: null };

  try {
    const out = db.transaction(() => {
      const jsonPath = path.resolve(config.root, p.json_path);
      const pdfPath = path.resolve(config.root, p.pdf_path);
      if (!fs.existsSync(jsonPath)) throw new Error(`Manifest missing: ${p.json_path}`);
      if (!fs.existsSync(pdfPath)) throw new Error(`PDF missing: ${p.pdf_path}`);
      if (sha256File(jsonPath) !== p.json_hash) throw new Error('Manifest changed since staging (hash mismatch); re-stage required');
      const rawText = fs.readFileSync(jsonPath, 'utf8');
      const parsed = sourcePacketSchema.safeParse(JSON.parse(rawText));
      if (!parsed.success) throw new Error(`Manifest validation failed: ${parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
      const src = parsed.data;
      if (src.dataset_record_key !== p.fixture_key) throw new Error(`Fixture key mismatch (${src.dataset_record_key} vs staged ${p.fixture_key})`);
      const pdfBuf = fs.readFileSync(pdfPath);
      const pdfSha = sha256File(pdfPath);
      if (pdfSha !== src.source_pdf.sha256) throw new Error(`PDF SHA-256 does not match manifest (${pdfSha.slice(0, 12)}… vs ${src.source_pdf.sha256.slice(0, 12)}…)`);
      if (pdfSha !== p.pdf_hash) throw new Error('PDF changed since staging; re-stage required');
      const pages = pdfPageCount(pdfBuf);
      if (pages !== src.source_pdf.page_count) throw new Error(`PDF has ${pages} pages but manifest declares ${src.source_pdf.page_count}`);
      if (src.source_pdf.filename !== path.basename(pdfPath)) throw new Error('Manifest source_pdf.filename does not match staged PDF');
      const m = adaptSourcePacket(src); // throws on page bounds / unmapped fields / duplicate keys

      const now = nowIso();
      const referralId = uuid();
      db.prepare('INSERT INTO referrals(id, packet_id, received_at, revision, created_at, updated_at, raw_manifest) VALUES (?,?,?,?,?,?,?)').run(referralId, packetId, m.received_at, 1, now, now, rawText);
      const docIds = new Map<string, string>();
      const insDoc = db.prepare('INSERT INTO documents(id, referral_id, source_key, kind, page_start, page_end) VALUES (?,?,?,?,?,?)');
      for (const d of m.documents) {
        const id = uuid();
        docIds.set(d.key, id);
        insDoc.run(id, referralId, d.key, d.kind, d.page_start, d.page_end);
      }
      const insObs = db.prepare(
        "INSERT INTO observations(id, referral_id, document_id, source_key, group_key, field_key, raw_value, normalized_value, page, issuer_scope, origin, supersedes_id, actor, reason, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,'pdf',NULL,NULL,NULL,?)",
      );
      for (const o of m.observations) {
        const docId = docIds.get(o.document_key);
        if (!docId) throw new Error(`Observation ${o.key} references unknown document ${o.document_key}`);
        insObs.run(uuid(), referralId, docId, o.key, o.group_key, o.field_key, o.raw, JSON.stringify(o.value), o.page, o.issuer_scope, now);
      }
      db.prepare("UPDATE incoming_packets SET status='loaded', loaded_at=?, last_error=NULL WHERE id=?").run(now, packetId);
      audit(db, {
        referralId, actor: actor.name, entityType: 'referral', entityId: referralId, action: 'referral.imported',
        after: {
          fixture_key: m.fixture_key, adapter: ADAPTER_VERSION, pdf: m.pdf_file, pdf_sha256: m.pdf_sha256, page_count: m.page_count,
          documents: m.documents.length, observations: m.observations.length, non_observation_fields: m.non_observation_fields,
          extraction_corrections: m.extraction_corrections.length,
        },
        reason: 'Loaded from staged fixture via shared importer',
      });
      const ev = evaluateAndPersist(db, referralId, 'import', actor.name);
      return { referralId, diff: ev.diff };
    })();
    return { packetId, fixtureKey: p.fixture_key, referralId: out.referralId, duplicate: false, error: null, diff: out.diff };
  } catch (e) {
    const msg = (e as Error).message;
    db.prepare("UPDATE incoming_packets SET status='failed', last_error=? WHERE id=?").run(msg, packetId);
    audit(db, { referralId: null, actor: actor.name, entityType: 'incoming_packet', entityId: packetId, action: 'packet.load_failed', reason: msg });
    return { packetId, fixtureKey: p.fixture_key, referralId: null, duplicate: false, error: msg };
  }
}

/** Load all remaining staged packets through the same importer. */
export function loadAllRemaining(db: DB, actor: Actor): LoadResult[] {
  requireCapability(actor, 'packet.load', 'Loading packets'); // also when nothing is left to load
  const ids = db.prepare("SELECT id FROM incoming_packets WHERE status IN ('staged','failed') ORDER BY fixture_key").all() as { id: string }[];
  return ids.map((r) => loadPacket(db, r.id, actor));
}
