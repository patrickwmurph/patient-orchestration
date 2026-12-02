import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { processInboundSiu } from '@/server/epic/inbound';

/** IT only (checked in the service): submit raw simulated SIU text, e.g. a replay or an edited message. */
export async function POST(req: Request) {
  return handle(({ actor, body }) => processInboundSiu(getDb(), String(body.raw ?? ''), actor, (body.rationale as string) ?? null), req);
}
