import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { addSupplement, type SupplementKind } from '@/server/services/mutations';
import type { Json } from '@/server/adapter';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(({ actor, body }) => addSupplement(getDb(), id, body.kind as SupplementKind, body.fields as Record<string, Json>, String(body.reason ?? ''), actor, Number(body.revision), (body.receivedFrom as string) ?? null), req);
}
