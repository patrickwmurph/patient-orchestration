/**
 * Readiness services (D19, extended by D20).
 *
 * - Readiness history: append-only record of scheduling readiness, administrative readiness and
 *   outstanding blockers, written by the evaluation service only when one of them changes. Each
 *   row carries the operational time (sim clock) and the administrative subset of blockers.
 * - Administrative readiness and scheduling readiness are exposed as independent states. Neither
 *   decides a gate: the engine's assessment is authoritative; these services read it.
 *   Administrative readiness never establishes scheduling eligibility, never overrides clinical
 *   holds and never changes Epic transmission.
 * - Transitions (first achieved, lost, restored) are derived from the history rows; nothing is
 *   overwritten.
 */
import { type DB, nowIso, uuid } from '../db';
import { adminBlockersOf, isClinicalBlocker } from '../../lib/blockers';
import { simNow } from './sim-clock';

export interface ReadinessSnapshot {
  evaluationId: string;
  schedulingReady: boolean;
  adminReady: boolean;
  paRequirement: string;
  paState: string;
  clinicalClearance: string;
  /** Open hold codes that block scheduling, sorted. */
  blockers: string[];
  /** Administrative subset of `blockers` (clinical clearance holds excluded), sorted. */
  adminBlockers: string[];
}

/** Current committed readiness, from the latest assessment and open holds. */
export function readinessSnapshot(db: DB, referralId: string): ReadinessSnapshot | null {
  const a = db.prepare('SELECT evaluation_id, scheduling_eligible, admin_ready, pa_requirement, pa_state, clinical_clearance FROM assessment WHERE referral_id=?').get(referralId) as
    | { evaluation_id: string; scheduling_eligible: number; admin_ready: number; pa_requirement: string; pa_state: string; clinical_clearance: string }
    | undefined;
  if (!a) return null;
  const blockers = (db.prepare('SELECT code FROM holds WHERE referral_id=? AND closed_at IS NULL AND blocks_scheduling=1 ORDER BY code').all(referralId) as { code: string }[]).map((h) => h.code);
  return {
    evaluationId: a.evaluation_id, schedulingReady: !!a.scheduling_eligible, adminReady: !!a.admin_ready, paRequirement: a.pa_requirement, paState: a.pa_state,
    clinicalClearance: a.clinical_clearance, blockers, adminBlockers: adminBlockersOf(blockers),
  };
}

interface HistoryRow { scheduling_ready: number; admin_ready: number; pa_requirement: string; pa_state: string; clinical_clearance: string; open_blockers_json: string }

/** Append a readiness_history row if readiness or blockers changed. Runs inside the evaluation transaction. */
export function recordReadinessChange(db: DB, referralId: string, trigger: string): string | null {
  if (!db.inTransaction) throw new Error('recordReadinessChange must run inside a transaction');
  const s = readinessSnapshot(db, referralId);
  if (!s) return null;
  const prev = db.prepare('SELECT scheduling_ready, admin_ready, pa_requirement, pa_state, clinical_clearance, open_blockers_json FROM readiness_history WHERE referral_id=? ORDER BY rowid DESC LIMIT 1').get(referralId) as HistoryRow | undefined;
  const blockersJson = JSON.stringify(s.blockers);
  let change: 'initial' | 'became_ready' | 'became_blocked' | 'state_changed';
  if (!prev) change = 'initial';
  else if (!prev.scheduling_ready && s.schedulingReady) change = 'became_ready';
  else if (prev.scheduling_ready && !s.schedulingReady) change = 'became_blocked';
  else if (
    !!prev.admin_ready !== s.adminReady || prev.pa_requirement !== s.paRequirement || prev.pa_state !== s.paState || prev.clinical_clearance !== s.clinicalClearance || prev.open_blockers_json !== blockersJson
  )
    change = 'state_changed';
  else return null;
  const at = simNow(db);
  db.prepare(
    'INSERT INTO readiness_history(id, referral_id, evaluation_id, change, scheduling_ready, admin_ready, pa_requirement, pa_state, clinical_clearance, open_blockers_json, admin_blockers_json, trigger_type, sim_date, sim_at, recorded_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(uuid(), referralId, s.evaluationId, change, s.schedulingReady ? 1 : 0, s.adminReady ? 1 : 0, s.paRequirement, s.paState, s.clinicalClearance, blockersJson, JSON.stringify(s.adminBlockers), trigger, at.slice(0, 10), at, nowIso());
  return change;
}

// ---- Derived transitions -----------------------------------------------------------------------

export interface ReadinessHistoryRow {
  id: string; referral_id: string; evaluation_id: string; change: string; scheduling_ready: number; admin_ready: number; pa_requirement: string; pa_state: string;
  clinical_clearance: string; open_blockers_json: string; admin_blockers_json: string; trigger_type: string; sim_date: string; sim_at: string; recorded_at: string;
}

export type TransitionKind = 'achieved' | 'lost' | 'restored';
export interface ReadinessTransition {
  readiness: 'administrative' | 'scheduling';
  transition: TransitionKind;
  /** Operational time of the evaluation that caused the transition. */
  simAt: string;
  recordedAt: string;
  evaluationId: string;
  trigger: string;
  /** For lost: the blockers that caused the loss. For achieved/restored: the blockers just resolved. */
  blockers: string[];
}

export function historyRows(db: DB, referralId?: string): ReadinessHistoryRow[] {
  return (referralId
    ? db.prepare('SELECT * FROM readiness_history WHERE referral_id=? ORDER BY rowid').all(referralId)
    : db.prepare('SELECT * FROM readiness_history ORDER BY rowid').all()) as ReadinessHistoryRow[];
}

/** Administrative and scheduling transitions for one referral's history rows (oldest first). */
export function deriveTransitions(rows: ReadinessHistoryRow[]): ReadinessTransition[] {
  const out: ReadinessTransition[] = [];
  const track = (readiness: 'administrative' | 'scheduling', flag: (r: ReadinessHistoryRow) => boolean, blockers: (r: ReadinessHistoryRow) => string[]) => {
    let prev: ReadinessHistoryRow | null = null;
    let everReady = false;
    for (const r of rows) {
      const was = prev ? flag(prev) : false;
      const is = flag(r);
      if (!was && is) {
        out.push({ readiness, transition: everReady ? 'restored' : 'achieved', simAt: r.sim_at, recordedAt: r.recorded_at, evaluationId: r.evaluation_id, trigger: r.trigger_type, blockers: prev ? blockers(prev) : [] });
        everReady = true;
      } else if (was && !is) {
        out.push({ readiness, transition: 'lost', simAt: r.sim_at, recordedAt: r.recorded_at, evaluationId: r.evaluation_id, trigger: r.trigger_type, blockers: blockers(r) });
      }
      prev = r;
    }
  };
  track('administrative', (r) => !!r.admin_ready, (r) => JSON.parse(r.admin_blockers_json) as string[]);
  track('scheduling', (r) => !!r.scheduling_ready, (r) => JSON.parse(r.open_blockers_json) as string[]);
  return out.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || (a.readiness === 'administrative' ? -1 : 1));
}

export interface AdministrativeReadiness {
  ready: boolean;
  /** Open administrative blockers (identity, coverage, plan, evidence, PA). Clinical holds excluded. */
  blockers: string[];
  /** Operational time administrative readiness was first achieved, or null. */
  firstAchievedAt: string | null;
  /** Operational time the current ready period began, or null when not ready. */
  readySince: string | null;
  lostCount: number;
  transitions: ReadinessTransition[];
}

export interface SchedulingReadiness {
  /** Ready to Schedule: every gate including clinical clearance and PA. */
  ready: boolean;
  /** All open scheduling blockers (administrative and clinical). */
  blockers: string[];
  clinicalBlockers: string[];
  administrativeBlockers: string[];
  firstAchievedAt: string | null;
  readySince: string | null;
  transitions: ReadinessTransition[];
}

export function administrativeReadiness(db: DB, referralId: string): AdministrativeReadiness | null {
  const s = readinessSnapshot(db, referralId);
  if (!s) return null;
  const t = deriveTransitions(historyRows(db, referralId)).filter((x) => x.readiness === 'administrative');
  const last = t[t.length - 1];
  return {
    ready: s.adminReady,
    blockers: s.adminBlockers,
    firstAchievedAt: t.find((x) => x.transition === 'achieved')?.simAt ?? null,
    readySince: s.adminReady && last && last.transition !== 'lost' ? last.simAt : null,
    lostCount: t.filter((x) => x.transition === 'lost').length,
    transitions: t,
  };
}

export function schedulingReadiness(db: DB, referralId: string): SchedulingReadiness | null {
  const s = readinessSnapshot(db, referralId);
  if (!s) return null;
  const t = deriveTransitions(historyRows(db, referralId)).filter((x) => x.readiness === 'scheduling');
  const last = t[t.length - 1];
  return {
    ready: s.schedulingReady,
    blockers: s.blockers,
    clinicalBlockers: s.blockers.filter(isClinicalBlocker),
    administrativeBlockers: s.adminBlockers,
    firstAchievedAt: t.find((x) => x.transition === 'achieved')?.simAt ?? null,
    readySince: s.schedulingReady && last && last.transition !== 'lost' ? last.simAt : null,
    transitions: t,
  };
}
