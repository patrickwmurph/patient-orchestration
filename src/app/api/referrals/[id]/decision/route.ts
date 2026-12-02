import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { recordDecision } from '@/server/services/mutations';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(({ actor, body }) => recordDecision(getDb(), id, body.kind as 'payer' | 'clinical', String(body.decision), String(body.rationale ?? ''), (body.reference as string) ?? null, actor, Number(body.revision)), req);
}
