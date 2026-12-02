import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { manualRetry } from '@/server/epic/worker';
import { requireCapability } from '@/server/services/audit';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(({ actor }) => {
    requireCapability(actor, 'epic.operate', 'Manual Epic retry');
    return manualRetry(getDb(), id, actor.name);
  }, req);
}
