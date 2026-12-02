import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { correctObservation } from '@/server/services/mutations';
import type { Json } from '@/server/adapter';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(({ actor, body }) => correctObservation(getDb(), id, String(body.observationId), body.value as Json, String(body.reason ?? ''), actor, Number(body.revision)), req);
}
