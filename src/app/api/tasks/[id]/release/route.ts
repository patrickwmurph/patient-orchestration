import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { releaseTask } from '@/server/services/mutations';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(({ actor }) => releaseTask(getDb(), id, actor), req);
}
