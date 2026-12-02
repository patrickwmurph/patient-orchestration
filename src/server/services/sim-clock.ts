/**
 * Operational simulation clock (D20). One persisted value, Northpoint local wall-clock
 * `YYYY-MM-DDTHH:MM`, advanced forward-only by IT. Three time concepts stay separate:
 *   1. Fixed policy evaluation date (config.asOfDate, 2026-10-01): rules and payer windows only.
 *   2. Operational simulation time (this clock): readiness events, appointment proximity and
 *      event timing, aging and reporting periods.
 *   3. Real execution timestamps (nowIso): technical audit, ordering, active handling time.
 * Advancing the clock never re-runs rules and never changes measured handling time.
 * Backward moves are refused (service check and DB trigger); a full reset recreates the database.
 */
import { z } from 'zod';
import { config } from '../config';
import { type DB, nowIso, uuid, SetupError, ValidationError } from '../db';
import { addBusinessDays, addLocalMinutes, isLocalMinute, localMs } from '../../lib/calendar';
import { audit, requireCapability, type Actor } from './audit';

/** Current operational time, `YYYY-MM-DDTHH:MM` (Northpoint local). */
export function simNow(db: DB): string {
  const r = db.prepare('SELECT current_at FROM sim_clock WHERE id=1').get() as { current_at: string } | undefined;
  if (!r) throw new SetupError('Operational simulation clock missing. Reset the demo database: npm run db:reset -- --yes');
  return r.current_at;
}
/** Current operational date, `YYYY-MM-DD`. */
export const simToday = (db: DB): string => simNow(db).slice(0, 10);

const advanceSchema = z
  .object({
    to: z.string().nullish(),
    minutes: z.number().int().positive().max(60 * 24 * 60).nullish(),
    businessDays: z.number().int().positive().max(60).nullish(),
    reason: z.string().trim().min(3, 'A reason is required').max(500),
  })
  .refine((v) => [v.to, v.minutes, v.businessDays].filter((x) => x !== null && x !== undefined).length === 1, 'Give exactly one of: target time, minutes, business days');
export type AdvanceInput = z.input<typeof advanceSchema>;

/** IT only: move the operational clock forward. Returns the previous and new times. */
export function advanceClock(db: DB, input: AdvanceInput, actor: Actor): { from: string; to: string } {
  requireCapability(actor, 'clock.operate', 'Advancing the operational simulation clock');
  const r = advanceSchema.safeParse(input);
  if (!r.success) throw new ValidationError(r.error.issues.map((i) => i.message).join('; '));
  const v = r.data;
  return db.transaction(() => {
    const from = simNow(db);
    let to: string;
    if (v.to) {
      if (!isLocalMinute(v.to)) throw new ValidationError('Target time must be YYYY-MM-DDTHH:MM (Northpoint local)');
      to = v.to;
    } else if (v.minutes) to = addLocalMinutes(from, v.minutes);
    else to = `${addBusinessDays(from.slice(0, 10), v.businessDays!, config.calendar)}${from.slice(10)}`;
    if (localMs(to) <= localMs(from)) throw new ValidationError(`The operational clock only moves forward (current ${from}, requested ${to}). Reset the demo database to start over.`);
    const now = nowIso();
    db.prepare('UPDATE sim_clock SET current_at=?, updated_at=?, updated_by=? WHERE id=1').run(to, now, actor.name);
    db.prepare('INSERT INTO sim_clock_changes(id, from_at, to_at, actor, actor_role, reason, real_at) VALUES (?,?,?,?,?,?,?)').run(uuid(), from, to, actor.name, actor.role, v.reason, now);
    audit(db, { referralId: null, actor: actor.name, entityType: 'sim_clock', entityId: '1', action: 'sim_clock.advanced', before: { at: from }, after: { at: to, role: actor.role, simulated: true }, reason: v.reason });
    return { from, to };
  })();
}

export function clockHistory(db: DB) {
  return db.prepare('SELECT from_at, to_at, actor, actor_role, reason, real_at FROM sim_clock_changes ORDER BY rowid').all() as {
    from_at: string | null; to_at: string; actor: string; actor_role: string; reason: string; real_at: string;
  }[];
}
