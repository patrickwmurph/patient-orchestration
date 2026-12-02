import { NextResponse } from 'next/server';
import { ForbiddenError, StaleRevisionError, ValidationError, SetupError } from './db';
import { getDb } from './db';
import { currentActor } from './session';
import type { Actor } from './services/audit';
import { kick } from './services/mutations';
import { can } from '../lib/permissions';

/** Strip Epic outbox notes from mutation diffs (single result or load-all list). */
function withoutIntegrationNotes(result: unknown): unknown {
  if (Array.isArray(result)) return result.map(withoutIntegrationNotes);
  const diff = (result as { diff?: { epic?: string[] } } | null | undefined)?.diff;
  return diff ? { ...(result as object), diff: { ...diff, epic: [] } } : result;
}

/** Wrap a mutation: map domain errors to HTTP codes; failures leave committed state intact. */
export async function handle(fn: (ctx: { actor: Actor; body: Record<string, unknown> }) => unknown, req?: Request): Promise<NextResponse> {
  try {
    const actor = await currentActor();
    const body = req && req.headers.get('content-type')?.includes('json') ? ((await req.json()) as Record<string, unknown>) : {};
    const result = await fn({ actor, body });
    try { kick(getDb()); } catch { /* ignore */ }
    return NextResponse.json({ ok: true, result: can(actor.role, 'view.technical') ? result : withoutIntegrationNotes(result) });
  } catch (e) {
    const err = e as Error;
    const status = e instanceof ValidationError ? 400 : e instanceof ForbiddenError ? 403 : e instanceof StaleRevisionError ? 409 : e instanceof SetupError ? 503 : 500;
    return NextResponse.json({ ok: false, error: err.message }, { status });
  }
}
