import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { claimTask } from '@/server/services/mutations';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(({ actor }) => claimTask(getDb(), id, actor), req);
}
