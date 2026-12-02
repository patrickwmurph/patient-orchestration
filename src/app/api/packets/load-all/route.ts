import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { loadAllRemaining } from '@/server/services/importer';

export async function POST(req: Request) {
  return handle(({ actor }) => loadAllRemaining(getDb(), actor), req);
}
