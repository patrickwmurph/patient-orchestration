import { type DB, nowIso, uuid, StaleRevisionError, ForbiddenError } from '../db';
import { ROLES, ROLE_LABEL, rolesFor, type Role, type Capability } from '../../lib/permissions';

export type { Role };
export { ROLES, ROLE_LABEL };
export interface Actor { name: string; role: Role }
export const SYSTEM: Actor = { name: 'system', role: 'it' };

export function audit(db: DB, a: { referralId: string | null; actor: string; entityType: string; entityId: string; action: string; before?: unknown; after?: unknown; reason?: string | null }): void {
  db.prepare(
    `INSERT INTO audit_events(id, referral_id, actor, entity_type, entity_id, action, before_json, after_json, reason, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    uuid(),
    a.referralId,
    a.actor,
    a.entityType,
    a.entityId,
    a.action,
    a.before === undefined ? null : JSON.stringify(a.before),
    a.after === undefined ? null : JSON.stringify(a.after),
    a.reason ?? null,
    nowIso(),
  );
}

export function requireRole(actor: Actor, allowed: Role[], what: string): void {
  if (!allowed.includes(actor.role)) throw new ForbiddenError(`${what} requires role ${allowed.join(' or ')}; current role is ${actor.role}.`);
}

export function requireCapability(actor: Actor, capability: Capability, what: string): void {
  requireRole(actor, rolesFor(capability), what);
}

/** Optimistic concurrency: reject stale edits, then bump the revision. Call inside a transaction. */
export function bumpRevision(db: DB, referralId: string, expected: number): number {
  const row = db.prepare('SELECT revision FROM referrals WHERE id=?').get(referralId) as { revision: number } | undefined;
  if (!row) throw new Error(`Referral ${referralId} not found`);
  if (row.revision !== expected) throw new StaleRevisionError(expected, row.revision);
  const next = row.revision + 1;
  db.prepare('UPDATE referrals SET revision=?, updated_at=? WHERE id=?').run(next, nowIso(), referralId);
  return next;
}
