/**
 * Active handling-time instrumentation (D20-F).
 *
 * Automatic ("measured application handling time"): the referral workspace sends heartbeats with
 * the active milliseconds it observed (tab visible and focused, user input within the idle
 * threshold). The server never trusts the claim blindly: each credit is capped by the heartbeat
 * maximum, by the real time elapsed since the session's previous credit, and by the end of the
 * same user's previous credit in any session. Credited intervals for one user are therefore
 * sequential and never overlap, whatever tabs are open. Only real elapsed time is used;
 * advancing the operational clock cannot add time. Server-side processing (rules, imports,
 * outbox) is never counted because only browser-observed human activity is credited.
 *
 * Manual: external administrative work (payer portal, phone, fax) recorded with a duration and an
 * end time. Rejected if it overlaps any recorded interval of the same user (no double counting).
 *
 * A session that opens the workspace records a zero-duration segment, so "measured, 0 minutes" is
 * distinguishable from "never measured" (no segment).
 */
import { z } from 'zod';
import { config } from '../config';
import { type DB, nowIso, uuid, ValidationError } from '../db';
import { audit, type Actor, requireCapability } from './audit';
import { simNow } from './sim-clock';
import { MANUAL_ACTIVITIES, WORK_CLASSES, allowedWorkClasses, type HandlingTotals, type WorkClass } from '../../lib/handling';

const heartbeatSchema = z.object({
  sessionId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/, 'Invalid session id'),
  workClass: z.enum(WORK_CLASSES),
  activeMs: z.number().int().min(0).max(24 * 3_600_000),
});
export type HeartbeatInput = z.input<typeof heartbeatSchema>;

interface SegRow { id: string; session_id: string | null; work_class: WorkClass; source: 'auto' | 'manual'; started_at: string; ended_at: string; active_ms: number }

const requireReferral = (db: DB, referralId: string) => {
  if (!db.prepare('SELECT 1 FROM referrals WHERE id=?').get(referralId)) throw new ValidationError('Referral not found');
};
const iso = (ms: number) => new Date(ms).toISOString();

export interface HeartbeatResult { creditedMs: number; trimmedMs: number; segmentId: string | null; sessionTotalMs: number }

/** Record browser-observed active time for one workspace session. `nowMs` is injectable for tests. */
export function recordHeartbeat(db: DB, referralId: string, input: HeartbeatInput, actor: Actor, nowMs: number = Date.now()): HeartbeatResult {
  requireCapability(actor, 'referral.write', 'Recording handling time');
  const r = heartbeatSchema.safeParse(input);
  if (!r.success) throw new ValidationError(r.error.issues.map((i) => i.message).join('; '));
  const v = r.data;
  if (!allowedWorkClasses(actor.role).includes(v.workClass)) throw new ValidationError(`Work type "${v.workClass}" is not available to role ${actor.role}`);
  return db.transaction((): HeartbeatResult => {
    requireReferral(db, referralId);
    const sessionRows = db.prepare("SELECT * FROM handling_segments WHERE session_id=? AND source='auto' ORDER BY rowid").all(v.sessionId) as (SegRow & { referral_id: string; actor: string })[];
    if (sessionRows.some((s) => s.referral_id !== referralId || s.actor !== actor.name)) throw new ValidationError('Session belongs to a different referral or user');
    const lastSession = sessionRows[sessionRows.length - 1];
    const userLast = db.prepare('SELECT MAX(ended_at) e FROM handling_segments WHERE actor=? AND active_ms>0').get(actor.name) as { e: string | null };
    const userLatestId = (db.prepare('SELECT id FROM handling_segments WHERE actor=? ORDER BY ended_at DESC, rowid DESC LIMIT 1').get(actor.name) as { id: string } | undefined)?.id;
    const h = config.handling;
    let cap = Math.min(v.activeMs, h.maxCreditPerHeartbeatMs);
    if (lastSession) cap = Math.min(cap, nowMs - Date.parse(lastSession.ended_at));
    if (userLast.e) cap = Math.min(cap, nowMs - Date.parse(userLast.e));
    const credited = Math.max(0, cap);
    const trimmedMs = v.activeMs - credited;
    const startMs = nowMs - credited;
    const now = nowIso();
    let segmentId: string | null = null;
    const sameClass = lastSession && lastSession.work_class === v.workClass ? lastSession : null;
    // Extend only the user's most recent segment, so segment ranges for one user never overlap.
    if (credited > 0 && sameClass && sameClass.id === userLatestId && startMs - Date.parse(sameClass.ended_at) <= h.segmentGapMs) {
      db.prepare('UPDATE handling_segments SET ended_at=?, active_ms=active_ms+?, updated_at=? WHERE id=?').run(iso(nowMs), credited, now, sameClass.id);
      segmentId = sameClass.id;
    } else if (credited > 0 || !sessionRows.some((s) => s.work_class === v.workClass)) {
      // New contiguous segment, or the zero-duration "workspace opened" marker for this work type.
      segmentId = uuid();
      const at = simNow(db);
      db.prepare(
        `INSERT INTO handling_segments(id, referral_id, session_id, actor, actor_role, work_class, source, activity, started_at, ended_at, active_ms, sim_date, sim_at, note, created_at, updated_at)
         VALUES (?,?,?,?,?,?,'auto','workspace',?,?,?,?,?,NULL,?,?)`,
      ).run(segmentId, referralId, v.sessionId, actor.name, actor.role, v.workClass, iso(startMs), iso(nowMs), credited, at.slice(0, 10), at, now, now);
    }
    const total = (db.prepare("SELECT COALESCE(SUM(active_ms),0) t FROM handling_segments WHERE session_id=? AND source='auto'").get(v.sessionId) as { t: number }).t;
    return { creditedMs: credited, trimmedMs, segmentId, sessionTotalMs: total };
  })();
}

const manualSchema = z.object({
  minutes: z.number().int().min(1, 'Duration must be at least 1 minute').max(config.handling.manualMaxMinutes, `Duration is limited to ${config.handling.manualMaxMinutes} minutes`),
  activity: z.enum(MANUAL_ACTIVITIES),
  note: z.string().trim().min(3, 'Describe the external work').max(500),
  /** When the external work ended (ISO instant). Default: now. */
  endedAt: z.string().nullish(),
});
export type ManualInput = z.input<typeof manualSchema>;

/** Record external administrative work done outside the application (for example a payer phone call). */
export function recordManualHandling(db: DB, referralId: string, input: ManualInput, actor: Actor, nowMs: number = Date.now()): { id: string } {
  requireCapability(actor, 'referral.write', 'Recording external work');
  const r = manualSchema.safeParse(input);
  if (!r.success) throw new ValidationError(r.error.issues.map((i) => i.message).join('; '));
  const v = r.data;
  const endMs = v.endedAt ? Date.parse(v.endedAt) : nowMs;
  if (Number.isNaN(endMs)) throw new ValidationError('End time is not a valid date-time');
  if (endMs > nowMs + 60_000) throw new ValidationError('External work cannot end in the future');
  const startMs = endMs - v.minutes * 60_000;
  return db.transaction(() => {
    requireReferral(db, referralId);
    const overlap = db
      .prepare('SELECT source, started_at, ended_at, referral_id FROM handling_segments WHERE actor=? AND (active_ms>0) AND started_at<? AND ended_at>? ORDER BY started_at LIMIT 1')
      .get(actor.name, iso(endMs), iso(startMs)) as { source: string; started_at: string; ended_at: string } | undefined;
    if (overlap)
      throw new ValidationError(
        `This period overlaps time already recorded for ${actor.name} (${overlap.source === 'auto' ? 'measured in the application' : 'manual entry'} ${overlap.started_at}–${overlap.ended_at}). Adjust the end time or duration so time is not counted twice.`,
      );
    const id = uuid();
    const now = nowIso();
    const at = simNow(db);
    db.prepare(
      `INSERT INTO handling_segments(id, referral_id, session_id, actor, actor_role, work_class, source, activity, started_at, ended_at, active_ms, sim_date, sim_at, note, created_at, updated_at)
       VALUES (?,?,NULL,?,?,'administrative','manual',?,?,?,?,?,?,?,?,?)`,
    ).run(id, referralId, actor.name, actor.role, v.activity, iso(startMs), iso(endMs), v.minutes * 60_000, at.slice(0, 10), at, v.note, now, now);
    audit(db, {
      referralId, actor: actor.name, entityType: 'handling', entityId: id, action: 'handling.manual_recorded',
      after: { activity: v.activity, minutes: v.minutes, started_at: iso(startMs), ended_at: iso(endMs), role: actor.role, provenance: 'manually recorded external work', sim_at: at },
      reason: v.note,
    });
    return { id };
  })();
}

export interface HandlingSegment extends SegRow { referral_id: string; actor: string; actor_role: string; activity: string; sim_date: string; sim_at: string; note: string | null }

export function handlingSegments(db: DB, referralId?: string): HandlingSegment[] {
  return (referralId
    ? db.prepare('SELECT * FROM handling_segments WHERE referral_id=? ORDER BY rowid').all(referralId)
    : db.prepare('SELECT * FROM handling_segments ORDER BY rowid').all()) as HandlingSegment[];
}

/** Totals for a list of segments (one referral). `untilSimDate` limits to segments recorded by that operational date. */
export function totalsOf(segments: HandlingSegment[], untilSimDate?: string): HandlingTotals {
  const segs = untilSimDate ? segments.filter((s) => s.sim_date <= untilSimDate) : segments;
  const sum = (f: (s: HandlingSegment) => boolean) => segs.filter(f).reduce((n, s) => n + s.active_ms, 0);
  const contrib = new Map<string, HandlingTotals['contributors'][number]>();
  for (const s of segs) {
    const k = `${s.actor}|${s.work_class}|${s.source}`;
    const c = contrib.get(k) ?? { actor: s.actor, role: s.actor_role, workClass: s.work_class, source: s.source, ms: 0 };
    c.ms += s.active_ms;
    contrib.set(k, c);
  }
  return {
    administrativeAutoMs: sum((s) => s.work_class === 'administrative' && s.source === 'auto'),
    administrativeManualMs: sum((s) => s.work_class === 'administrative' && s.source === 'manual'),
    clinicalMs: sum((s) => s.work_class === 'clinical'),
    itMs: sum((s) => s.work_class === 'it'),
    administrativeMeasured: segs.some((s) => s.work_class === 'administrative'),
    administrativeAutoMeasured: segs.some((s) => s.work_class === 'administrative' && s.source === 'auto'),
    contributors: [...contrib.values()],
    manualEntries: segs.filter((s) => s.source === 'manual').map((s) => ({ activity: s.activity, minutes: s.active_ms / 60_000, actor: s.actor, note: s.note, startedAt: s.started_at, endedAt: s.ended_at, simAt: s.sim_at })),
  };
}

export const handlingForReferral = (db: DB, referralId: string): HandlingTotals => totalsOf(handlingSegments(db, referralId));
