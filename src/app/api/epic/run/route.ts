import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { runWorker } from '@/server/epic/worker';
import { requireCapability } from '@/server/services/audit';

export async function POST(req: Request) {
  return handle(({ actor }) => {
    requireCapability(actor, 'epic.operate', 'Running the outbox worker');
    return runWorker(getDb());
  }, req);
}
