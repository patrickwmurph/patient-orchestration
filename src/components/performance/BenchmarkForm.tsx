'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { formatValue, KPI_META, SCOPE_LABEL, SCOPES, type Benchmark, type HandlingScope, type KpiId } from '@/lib/benchmarks';

async function post(body: Record<string, unknown>) {
  const res = await fetch('/api/performance/benchmarks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await res.json()) as { ok: boolean; error?: string; result?: unknown };
}

/** Rates are entered as percentages and stored as proportions. */
const toInput = (kpi: KpiId, v: number | null | undefined) => (v === null || v === undefined ? '' : String(kpi === 'disruption_rate' ? Math.round(v * 100_000) / 1000 : v));
const toStored = (kpi: KpiId, s: string) => (s.trim() === '' ? null : kpi === 'disruption_rate' ? Number(s) / 100 : Number(s));
const UNIT: Record<KpiId, string> = { readiness_time: 'median business days', handling_time: 'average minutes per order', disruption_rate: '%' };

type Method = 'none' | 'keep' | 'manual' | 'historical';

export function BenchmarkForm({ kpi, current, today }: { kpi: KpiId; current: Benchmark | null; today: string }) {
  const router = useRouter();
  const hasBaseline = current?.baselineValue != null;
  const [method, setMethod] = useState<Method>(hasBaseline ? 'keep' : 'none');
  const [value, setValue] = useState('');
  const [source, setSource] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [target, setTarget] = useState(toInput(kpi, current?.targetValue));
  const [scope, setScope] = useState<HandlingScope | ''>(current?.scope ?? '');
  const [effective, setEffective] = useState(today);
  const [notes, setNotes] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const handling = kpi === 'handling_time';
  const scopes = SCOPES.filter((s) => method !== 'historical' || s !== 'complete_handling');

  const calculate = async () => {
    setPreview(null);
    const r = await post({ action: 'preview', kpi, periodStart: start, periodEnd: end, scope: handling ? scope || null : null });
    if (!r.ok) return setMessage({ ok: false, text: r.error ?? 'error' });
    const m = r.result as { value: number; sampleSize: number };
    setMessage(null);
    setPreview(`${formatValue(kpi, m.value)} from n=${m.sampleSize} (${start} to ${end})`);
  };

  const save = async () => {
    if (method === 'manual' && value.trim() === '') return setMessage({ ok: false, text: 'Enter a baseline value, or choose "No baseline". A blank value is not zero.' });
    const baseline =
      method === 'none' ? null
      : method === 'keep' ? { method }
      : method === 'manual' ? { method, value: toStored(kpi, value), source, periodStart: start || null, periodEnd: end || null }
      : { method, periodStart: start, periodEnd: end };
    const r = await post({ action: 'save', kpi, baseline, target: toStored(kpi, target), scope: handling ? scope || null : null, effectiveDate: effective, notes });
    if (!r.ok) return setMessage({ ok: false, text: r.error ?? 'error' });
    const saved = r.result as Benchmark;
    setMessage({ ok: true, text: `Saved version ${saved.version}.${saved.effectiveDate > today ? ` It takes effect on ${saved.effectiveDate}.` : ''}` });
    router.refresh();
  };

  return (
    <div className="formgrid" data-testid={`benchmark-form-${kpi}`}>
      <label>
        Baseline method
        <select value={method} onChange={(e) => { setMethod(e.target.value as Method); setPreview(null); if (e.target.value === 'historical' && scope === 'complete_handling') setScope(''); }} data-testid="method">
          <option value="none">No baseline</option>
          {hasBaseline && <option value="keep">Keep current baseline ({formatValue(kpi, current!.baselineValue)})</option>}
          <option value="manual">Manual reference value</option>
          <option value="historical">Calculate from a historical period</option>
        </select>
      </label>
      {method === 'manual' && (
        <>
          <label>Baseline value ({UNIT[kpi]})<input type="number" min={0} step="any" value={value} onChange={(e) => setValue(e.target.value)} data-testid="baseline-value" /></label>
          <label>Baseline source (required)<input value={source} onChange={(e) => setSource(e.target.value)} placeholder="e.g. external time study" data-testid="baseline-source" /></label>
        </>
      )}
      {(method === 'manual' || method === 'historical') && (
        <>
          <label>Measurement period start{method === 'manual' && ' (optional)'}<input type="date" value={start} onChange={(e) => { setStart(e.target.value); setPreview(null); }} data-testid="period-start" /></label>
          <label>Measurement period end{method === 'manual' && ' (optional)'}<input type="date" value={end} onChange={(e) => { setEnd(e.target.value); setPreview(null); }} data-testid="period-end" /></label>
        </>
      )}
      {handling && (
        <label>
          Measurement scope (baseline and target)
          <select value={scope} onChange={(e) => { setScope(e.target.value as HandlingScope | ''); setPreview(null); }} disabled={method === 'keep'} data-testid="scope">
            <option value="">Choose…</option>
            {scopes.map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
          </select>
        </label>
      )}
      <label>Target ({UNIT[kpi]}; blank = none)<input type="number" min={0} step="any" value={target} onChange={(e) => setTarget(e.target.value)} data-testid="target-value" /></label>
      <label>Effective date<input type="date" value={effective} onChange={(e) => setEffective(e.target.value)} data-testid="effective-date" /></label>
      <label>Notes (optional)<input value={notes} onChange={(e) => setNotes(e.target.value)} data-testid="notes" /></label>
      <div className="row">
        {method === 'historical' && <button className="btn secondary" onClick={calculate} data-testid="preview">Calculate</button>}
        <button className="btn" onClick={save} data-testid="save">Save {KPI_META[kpi].title.toLowerCase()}</button>
        {preview && <span className="small" data-testid="preview-result">{preview}</span>}
        {message && <span className={message.ok ? 'small' : 'err'} role={message.ok ? 'status' : 'alert'} data-testid="message">{message.text}</span>}
      </div>
    </div>
  );
}

export function PopulateProfileButton({ configured }: { configured: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        className="btn secondary"
        data-testid="populate-profile"
        onClick={async () => {
          if (configured && !window.confirm('Add new versions for all three KPIs using the illustrative assumptions? Earlier versions stay in the history.')) return;
          const r = await post({ action: 'illustrative' });
          if (!r.ok) return setError(r.error ?? 'error');
          setError(null);
          router.refresh();
        }}
      >
        Populate illustrative Northpoint Prospect Profile assumptions
      </button>
      {error && <span className="err" role="alert">{error}</span>}
    </>
  );
}
