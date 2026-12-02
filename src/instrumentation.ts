/** Start the single in-process Epic outbox worker loop (auto-sends eligible events). */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.EPIC_WORKER !== 'off') {
    const { startWorkerLoop } = await import('./server/epic/worker');
    const { getDb } = await import('./server/db');
    startWorkerLoop(() => getDb());
  }
}
