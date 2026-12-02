import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { resolveIdentity } from '@/server/services/mutations';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(({ actor, body }) => resolveIdentity(getDb(), id, body.accepted as Record<string, string>, body.acknowledged as string[], String(body.reason ?? ''), actor, Number(body.revision)), req);
}
