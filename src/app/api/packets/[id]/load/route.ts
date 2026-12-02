import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { loadPacket } from '@/server/services/importer';

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(({ actor }) => {
    const r = loadPacket(getDb(), id, actor);
    if (r.error) throw new Error(`Load failed for ${r.fixtureKey}: ${r.error}`);
    return r;
  }, req);
}
