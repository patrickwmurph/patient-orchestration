import { handle } from '@/server/api';
import { getDb } from '@/server/db';
import { simulateInboundAppointment, type SimulateInput } from '@/server/epic/inbound';

/** IT only (checked in the service): generate a simulated Epic SIU message and process it through the inbound service. */
export async function POST(req: Request) {
  return handle(({ actor, body }) => simulateInboundAppointment(getDb(), body as unknown as SimulateInput, actor), req);
}
