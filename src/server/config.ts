import path from 'node:path';

/**
 * Runtime configuration. All paths resolve relative to the project root and are
 * kept outside any public web root. Fixture directories hold the separately
 * supplied PDF/JSON pairs; they are read, never written.
 */
const root = process.env.NORTHPOINT_ROOT ?? process.cwd();

/** Initial operational clock value: SIMULATION_DATE=YYYY-MM-DD (08:00) or YYYY-MM-DDTHH:MM; default 2026-10-01T08:00. */
function simulationStart(v: string | undefined): string {
  if (!v) return '2026-10-01T08:00';
  const full = /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T08:00` : v;
  if (!/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(full) || Number.isNaN(Date.parse(`${full}:00Z`))) throw new Error(`SIMULATION_DATE must be YYYY-MM-DD or YYYY-MM-DDTHH:MM (got "${v}")`);
  return full;
}

const intEnv = (name: string, def: number, min: number, max: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer ${min}..${max} (got "${raw}")`);
  return n;
};

export const config = {
  root,
  dbPath: process.env.NORTHPOINT_DB ?? path.join(root, 'var', 'northpoint.db'),
  schemaPath: path.join(root, 'db', 'schema.sql'),
  fixtureJsonDir: process.env.FIXTURE_JSON_DIR ?? path.join(root, 'data', 'json'),
  fixturePdfDir: process.env.FIXTURE_PDF_DIR ?? path.join(root, 'data', 'pdfs'),
  /** Number of packets the exercise supplies. Fewer staged = visible setup error. */
  expectedFixtureCount: 10,
  /** Fixed source-policy evaluation date and version (sources/04). */
  asOfDate: '2026-10-01',
  policyVersion: 'SC-CARD-1.1',
  /**
   * Operational simulation clock (D19c, superseded by D20). The live value is persisted in the
   * `sim_clock` table and advanced forward-only by IT (services/sim-clock.ts). This is only the
   * value written when a database is created. It is distinct from the fixed policy evaluation
   * date above (rules never use it) and from real execution timestamps (audit/ordering only).
   * Northpoint local wall-clock (America/Detroit). Override: SIMULATION_DATE.
   */
  simulationStart: simulationStart(process.env.SIMULATION_DATE),
  /** Business-day calendar (D20-B): Monday–Friday; holidays none by default (comma-separated ISO dates in BUSINESS_HOLIDAYS). */
  calendar: { holidays: (process.env.BUSINESS_HOLIDAYS ?? '').split(',').map((x) => x.trim()).filter(Boolean) },
  /** Active handling-time tracking (D20-F). Real elapsed time only; never the simulation clock. */
  handling: {
    /** No input for longer than this (ms) = idle; idle time is not counted. HANDLING_IDLE_SECONDS. */
    idleThresholdMs: intEnv('HANDLING_IDLE_SECONDS', 60, 10, 900) * 1000,
    /** Browser flush interval (ms). */
    heartbeatMs: 15_000,
    /** A heartbeat may never credit more than this (ms), whatever the client claims. */
    maxCreditPerHeartbeatMs: 30_000,
    /** Gap (ms) after which a new segment row starts instead of extending the last one. */
    segmentGapMs: 45_000,
    /** Manual external work entry bounds, minutes. */
    manualMaxMinutes: 480,
  },
  /**
   * KPI calculation defaults (D20-G). These are request defaults, not targets or SLAs: every
   * service takes the values as parameters so the future Dashboard can configure them.
   */
  kpi: {
    backlogComparisonThresholdBusinessDays: intEnv('KPI_BACKLOG_THRESHOLD_DAYS', 5, 0, 365),
    /** Backlog aging bucket lower bounds (business days): 0–1, 2–3, 4–5, 6–10, 11+. */
    backlogBucketEdges: [0, 2, 4, 6, 11] as readonly number[],
    /** Late disruption / upcoming-risk window (business days before the scheduled date). Source profile: two. */
    disruptionWindowBusinessDays: 2,
  },
  /**
   * Demo-only early EHR receipt policy (docs/07, docs/08). When enabled, a PA-required
   * referral whose non-PA gates pass may be transmitted to the mock Epic receiver while
   * PA is pending, with schedulingEligible=false. This is NOT scheduling permission.
   */
  earlyEhrPolicy: {
    enabled: (process.env.EARLY_EHR_POLICY ?? 'on') !== 'off',
    reference: 'DEMO-EARLY-EHR-POLICY-001 (demo only; validate with Northpoint)',
  },
  epic: {
    maxAutoAttempts: 3,
    retryBackoffMs: 3000,
    workerIntervalMs: 2000,
  },
} as const;
