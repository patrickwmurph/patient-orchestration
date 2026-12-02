import { changeText, formatValue, KPI_META, METHOD_LABEL, SCOPE_LABEL, SMALL_SAMPLE } from '@/lib/benchmarks';
import type { PrimaryKpi } from '@/server/performance';

const DIRECTION = { improved: ['good', '▼ Improved (lower)'], deteriorated: ['bad', '▲ Deteriorated (higher)'], unchanged: ['muted', '= No change'] } as const;
/** Small samples are described, not judged: neutral wording and color. */
const SAMPLE_DIRECTION = { improved: '▼ Lower than baseline', deteriorated: '▲ Higher than baseline', unchanged: '= Equal to baseline' } as const;

/** One primary KPI. Every state is words plus a symbol, never color alone. */
export function KpiCard({ kpi, measure, definition, provisional = false, children }: { kpi: PrimaryKpi; measure: string; definition: string; provisional?: boolean; children: React.ReactNode }) {
  const { id, comparison: c, benchmark: b } = kpi;
  const change = changeText(id, c);
  const noData = kpi.value === null;
  // A provisional cohort gets no verdict at all: its outcomes are not final.
  const verdict = !noData && !provisional;
  return (
    <section className="card kpi" data-kpi={id}>
      <h3>{KPI_META[id].title}</h3>
      <div className="label">{measure}</div>
      <div className="stat hero" data-testid="kpi-value">{formatValue(id, kpi.value)}</div>
      {noData && <div className="small" data-testid="kpi-unavailable">Unavailable: {kpi.unavailableReason}</div>}
      <div className="row badges">
        {noData && <span className="badge muted">∅ Insufficient measurement data</span>}
        {verdict && c.direction && (
          <span className={`badge ${kpi.smallSample ? 'muted' : DIRECTION[c.direction][0]}`} data-testid="kpi-direction">{kpi.smallSample ? SAMPLE_DIRECTION[c.direction] : DIRECTION[c.direction][1]}</span>
        )}
        {verdict && c.target === 'achieved' && <span className={`badge ${kpi.smallSample ? 'muted' : 'good'}`} data-testid="kpi-target-state">✓ {kpi.smallSample ? 'At or below target' : 'Target achieved'}</span>}
        {verdict && c.target === 'not_achieved' && <span className={`badge ${kpi.smallSample ? 'muted' : 'warn'}`} data-testid="kpi-target-state">✗ {kpi.smallSample ? 'Above target' : 'Target not achieved'}</span>}
        {!noData && provisional && <span className="badge muted" data-testid="kpi-provisional">Provisional cohort: no verdict yet</span>}
        {kpi.smallSample && <span className="badge muted" title={`Fewer than ${SMALL_SAMPLE} records. Not evidence of sustained change.`}>Small sample (n={kpi.sample})</span>}
      </div>
      {children}
      <dl className="facts bench">
        <dt>Baseline</dt>
        <dd data-testid="kpi-baseline">{b?.baselineValue === null || b?.baselineValue === undefined ? 'Not configured' : formatValue(id, b.baselineValue)}</dd>
        <dt>Target</dt>
        <dd data-testid="kpi-target">{b?.targetValue === null || b?.targetValue === undefined ? 'Not configured' : formatValue(id, b.targetValue)}</dd>
        <dt>Change</dt>
        <dd data-testid="kpi-change">{change ?? c.baselineNote}</dd>
        <dt>Target progress</dt>
        <dd data-testid="kpi-progress">
          {provisional ? 'Not assessed while provisional' : c.progress === null ? c.progressNote ?? c.targetNote ?? (b?.baselineValue == null ? 'Needs a baseline' : '—') : (
            <>
              {c.progress < 0 ? 'Moved away from target' : c.progress >= 1 ? 'At or past the target' : `${Math.round(c.progress * 100)}% of the baseline-to-target distance`}
              <span className="meter" aria-hidden><span style={{ width: `${Math.max(0, Math.min(1, c.progress)) * 100}%` }} /></span>
            </>
          )}
        </dd>
      </dl>
      {b && (b.baselineValue !== null || b.targetValue !== null) && (
        <p className="small" data-testid="kpi-config">
          {b.method === 'illustrative_profile' && <span className="badge warn">Illustrative assumption</span>} Benchmark version {b.version}, effective {b.effectiveDate}
          {b.method ? ` · ${METHOD_LABEL[b.method]}` : ' · target only'}
          {b.periodStart ? ` · ${b.periodStart} to ${b.periodEnd}` : ''}
          {b.sampleSize ? ` · n=${b.sampleSize}` : ''}
          {b.scope ? ` · ${SCOPE_LABEL[b.scope]}` : ''}
        </p>
      )}
      <details className="small"><summary>Definition</summary><p>{definition}</p>{b?.source && <p>Baseline source: {b.source}</p>}</details>
    </section>
  );
}
