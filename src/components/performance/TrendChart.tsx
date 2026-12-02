import { formatValue, KPI_META, SMALL_SAMPLE, type Benchmark, type KpiId } from '@/lib/benchmarks';
import type { TrendPoint } from '@/server/performance';

const W = 380, H = 170, L = 44, R = 12, T = 12, B = 24;

/** Round an axis maximum up to 1, 2, 4, 5 or 10 × a power of ten. */
const niceMax = (v: number) => {
  const step = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 5, 10].map((m) => m * step).find((m) => m >= v)!;
};

/**
 * Single-series trend with benchmark reference lines. Buckets without a measurement stay empty:
 * no zero, and no line across the gap. Hollow points are incomplete periods or provisional cohorts.
 */
export function TrendChart({ kpi, points, benchmark, notComparable }: { kpi: KpiId; points: TrendPoint[]; benchmark: Benchmark | null; notComparable: boolean }) {
  const measured = points.filter((p) => p.value !== null);
  const refs = notComparable ? [] : [
    benchmark?.baselineValue != null ? { label: 'Baseline', v: benchmark.baselineValue, dash: '6 3' } : null,
    benchmark?.targetValue != null ? { label: 'Target', v: benchmark.targetValue, dash: '2 3' } : null,
  ].filter((x): x is { label: string; v: number; dash: string } => !!x);
  const max = niceMax(Math.max(...measured.map((p) => p.value!), ...refs.map((r) => r.v), 0) * 1.1 || 1);
  const x = (i: number) => L + ((i + 0.5) / points.length) * (W - L - R);
  const y = (v: number) => T + (1 - v / max) * (H - T - B);
  const every = Math.ceil(points.length / 6);
  return (
    <figure className="card trend" data-trend={kpi}>
      <figcaption>
        <strong>{KPI_META[kpi].title}</strong>
        {refs.length > 0 && <span className="small"> · dashed lines: {refs.map((r) => `${r.label.toLowerCase()} ${formatValue(kpi, r.v)}`).join(', ')}</span>}
      </figcaption>
      {measured.length === 0 ? (
        <div className="nodata" data-testid="trend-empty">No measured observations up to the operational date.</div>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${KPI_META[kpi].title}: ${measured.length} of ${points.length} intervals measured. Values are in the table below.`}>
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line x1={L} x2={W - R} y1={y(max * f)} y2={y(max * f)} className="grid" />
              <text x={L - 5} y={y(max * f) + 3} textAnchor="end">{kpi === 'disruption_rate' ? `${Math.round(max * f * 1000) / 10}%` : Math.round(max * f * 100) / 100}</text>
            </g>
          ))}
          {refs.map((r) => (
            <g key={r.label}>
              <line x1={L} x2={W - R} y1={y(r.v)} y2={y(r.v)} className="ref" strokeDasharray={r.dash} />
              <text x={W - R} y={y(r.v) - 3} textAnchor="end">{r.label}</text>
            </g>
          ))}
          {points.map((p, i) => {
            const next = points[i + 1];
            return (
              <g key={p.start}>
                {p.value !== null && next && next.value !== null && <line x1={x(i)} y1={y(p.value)} x2={x(i + 1)} y2={y(next.value)} className="series" />}
                {i % every === 0 && <text x={x(i)} y={H - 8} textAnchor="middle">{p.label.length > 7 ? p.label.slice(5) : p.label}</text>}
              </g>
            );
          })}
          {points.map((p, i) => p.value !== null && (
            <g key={p.start}>
              <circle cx={x(i)} cy={y(p.value)} r={4.5} className={p.incomplete ? 'point open' : 'point'} />
              <circle cx={x(i)} cy={y(p.value)} r={12} fill="transparent">
                <title>{`${p.start} to ${p.end}: ${formatValue(kpi, p.value)} · ${p.note}${p.incomplete ? ' · incomplete' : ''}`}</title>
              </circle>
            </g>
          ))}
        </svg>
      )}
      {measured.length > 0 && (
        <p className="small">
          {measured.length} of {points.length} interval(s) measured.
          {measured.some((p) => p.sample < SMALL_SAMPLE) && ` Small samples (fewer than ${SMALL_SAMPLE}).`}
          {measured.some((p) => p.incomplete) && ' Hollow point = incomplete or provisional.'}
        </p>
      )}
      <details className="small">
        <summary>Values by interval</summary>
        <table>
          <thead><tr><th>Interval</th><th>Value</th><th>Sample</th></tr></thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.start}><td>{p.start === p.end ? p.start : `${p.start} to ${p.end}`}{p.incomplete ? ' (incomplete)' : ''}</td><td>{formatValue(kpi, p.value)}</td><td>{p.note}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
