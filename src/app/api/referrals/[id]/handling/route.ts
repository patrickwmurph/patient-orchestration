import { NextResponse } from 'next/server';
import { ForbiddenError, getDb, ValidationError } from '@/server/db';
import { currentActor } from '@/server/session';
import { recordHeartbeat, type HeartbeatInput } from '@/server/services/handling';

/**
 * Handling-time heartbeat from the referral workspace (D20-F). Accepts JSON sent by fetch or by
 * navigator.sendBeacon (which may arrive as text/plain). Lightweight: no outbox kick, no audit row.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const actor = await currentActor();
    const body = JSON.parse((await req.text()) || '{}') as HeartbeatInput;
    return NextResponse.json({ ok: true, result: recordHeartbeat(getDb(), id, body, actor) });
  } catch (e) {
    const status = e instanceof ValidationError || e instanceof SyntaxError ? 400 : e instanceof ForbiddenError ? 403 : 500;
    return NextResponse.json({ ok: false, error: (e as Error).message }, { status });
  }
}
