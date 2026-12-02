import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { addNote } from '@/server/services/mutations';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(({ actor, body }) => addNote(getDb(), id, String(body.body ?? ''), actor), req);
}
