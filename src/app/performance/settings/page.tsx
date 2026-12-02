import Link from 'next/link';
import { requirePage } from '@/server/session';
import { dbStatus } from '@/server/queries';
import { benchmarkHistory, currentBenchmarks } from '@/server/services/benchmarks';
import { simToday } from '@/server/services/sim-clock';
import { SetupError } from '@/components/SetupError';
import { BenchmarkForm, PopulateProfileButton } from '@/components/performance/BenchmarkForm';
import { formatValue, KPI_IDS, KPI_META, METHOD_LABEL, SCOPE_LABEL } from '@/lib/benchmarks';
import { ROLE_LABEL, type Role } from '@/lib/permissions';

/** KPI baseline and target settings (D23). Saving adds a version; nothing is overwritten. */
export default async function Settings() {
  await requirePage('configure.performance');
  const s = dbStatus();
  if (!s.ok) return <SetupError error={s.error} />;
  const today = simToday(s.db);
  const current = currentBenchmarks(s.db);
  const history = benchmarkHistory(s.db);
  return (
    <div data-testid="benchmark-settings">
      <p><Link href="/performance">← Back to the Operational Performance Dashboard</Link></p>
      <h1>Baselines and targets</h1>
      <p className="small">Settings only change how measured values are compared. They never change measurements. Each save adds an audited version; the version in use is the latest effective date on or before the operational date {today}.</p>
      <div className="card">
        <PopulateProfileButton configured={KPI_IDS.some((k) => current[k])} />
        <p className="small">Optional. Adds 5 → 3 business days, 18 → 12 minutes (complete-handling estimate) and 10% → 5%, labeled as interview assumptions, not measured results.</p>
      </div>
      {KPI_IDS.map((kpi) => {
        const versions = history.filter((h) => h.kpi === kpi);
        const used = current[kpi];
        return (
          <section className="card" key={kpi} data-settings={kpi}>
            <h2>{KPI_META[kpi].title}</h2>
            <p data-testid="in-use">
              In use: {used ? <>version {used.version} · baseline <strong>{formatValue(kpi, used.baselineValue)}</strong> · target <strong>{formatValue(kpi, used.targetValue)}</strong></> : 'not configured'}
            </p>
            {/* Remount only when illustrative values are loaded, so a save keeps its confirmation message. */}
            <BenchmarkForm key={versions.filter((v) => v.method === 'illustrative_profile').length} kpi={kpi} current={used} today={today} />
            <details>
              <summary>History ({versions.length} version{versions.length === 1 ? '' : 's'})</summary>
              <table data-testid="history">
                <thead><tr><th>Version</th><th>Effective</th><th>Baseline</th><th>Target</th><th>Method, scope and source</th><th>Period · sample</th><th>Saved by</th><th>Saved (operational time)</th><th>Notes</th></tr></thead>
                <tbody>
                  {versions.length === 0 && <tr><td colSpan={9} className="small">No versions.</td></tr>}
                  {versions.map((v) => (
                    <tr key={v.id}>
                      <td>{v.version}{v.id === used?.id && <> <span className="badge info">in use</span></>}</td>
                      <td>{v.effectiveDate}</td>
                      <td>{formatValue(kpi, v.baselineValue)}</td>
                      <td>{formatValue(kpi, v.targetValue)}</td>
                      <td className="small">{v.method ? METHOD_LABEL[v.method] : 'No baseline'}{v.scope && <div>{SCOPE_LABEL[v.scope]}</div>}{v.source && <div>{v.source}</div>}</td>
                      <td className="small">{v.periodStart ? `${v.periodStart} to ${v.periodEnd}` : '—'}{v.sampleSize ? ` · n=${v.sampleSize}` : ''}</td>
                      <td className="small">{v.actor} ({ROLE_LABEL[v.actorRole as Role]})<div>{v.createdAt.slice(0, 19).replace('T', ' ')} UTC</div></td>
                      <td className="small">{v.simAt.replace('T', ' ')}</td>
                      <td className="small">{v.notes ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </section>
        );
      })}
    </div>
  );
}
