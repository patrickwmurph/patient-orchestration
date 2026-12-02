import fs from 'node:fs';
import path from 'node:path';
import { config } from '@/server/config';
import { getDb } from '@/server/db';
import { currentActor } from '@/server/session';
import { can } from '@/lib/permissions';

/** Serve the original PDF by validated packet ID only (files stay outside the public web root). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!can((await currentActor()).role, 'view.operations')) return new Response('Source documents are not available to this role', { status: 403 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return new Response('Invalid id', { status: 400 });
  const row = getDb().prepare('SELECT pdf_path, pdf_hash FROM incoming_packets WHERE id=?').get(id) as { pdf_path: string; pdf_hash: string } | undefined;
  if (!row) return new Response('Not found', { status: 404 });
  const abs = path.resolve(config.root, row.pdf_path);
  if (!abs.startsWith(path.resolve(config.fixturePdfDir))) return new Response('Forbidden', { status: 403 });
  const buf = fs.readFileSync(abs);
  return new Response(new Uint8Array(buf), { headers: { 'content-type': 'application/pdf', 'content-disposition': 'inline', 'cache-control': 'no-store' } });
}
