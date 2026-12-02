import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { recordManualHandling, type ManualInput } from '@/server/services/handling';

/** Record manually reported external administrative work (payer portal, telephone, fax) — D20-F. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(({ actor, body }) => recordManualHandling(getDb(), id, body as unknown as ManualInput, actor), req);
}
