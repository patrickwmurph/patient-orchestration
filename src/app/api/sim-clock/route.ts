import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { advanceClock, type AdvanceInput } from '@/server/services/sim-clock';

/** IT only (checked in the service): advance the operational simulation clock forward (D20). */
export async function POST(req: Request) {
  return handle(({ actor, body }) => advanceClock(getDb(), body as unknown as AdvanceInput, actor), req);
}
