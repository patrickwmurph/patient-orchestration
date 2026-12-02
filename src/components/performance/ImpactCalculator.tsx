'use client';
import { useState } from 'react';
import { IMPACT_FIELDS, parseImpact, projectImpact, type ImpactField, type ImpactInputs } from '@/lib/impact';
import { PROFILE_ASSUMPTIONS } from '@/lib/benchmarks';

const fmt = (n: number) => Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const P = PROFILE_ASSUMPTIONS;
const ILLUSTRATIVE: ImpactInputs = {
  monthlyOrders: String(P.monthlyOrders), monthlyBookings: String(P.monthlyBookings),
  baselineMinutes: String(P.kpis.handling_time.baseline), projectedMinutes: String(P.kpis.handling_time.target),
  baselineRatePct: String(P.kpis.disruption_rate.baseline * 100), projectedRatePct: String(P.kpis.disruption_rate.target * 100),
};

/** Scenario values live only in this component: nothing is saved and no KPI setting changes. */
export function ImpactCalculator({ defaults, defaultsNote }: { defaults: ImpactInputs; defaultsNote: string }) {
  const [inputs, setInputs] = useState(defaults);
  const [profile, setProfile] = useState(false);
  const { values, errors } = parseImpact(inputs);
  const out = projectImpact(values);

  const result = (id: string, monthly: number | null, annual: number | null, up: string, down: string, unit: string) => (
    <div className="card" data-testid={id}>
      <div className="label">{monthly !== null && monthly < 0 ? down : up}</div>
      {monthly === null ? (
        <><div className="stat">—</div><div className="small">Enter the volume, baseline and projected values.</div></>
      ) : (
        <>
          <div className="stat" data-testid={`${id}-monthly`}>{fmt(monthly)} <span className="small">{unit} per month</span></div>
          <div className="small" data-testid={`${id}-annual`}>{fmt(annual!)} {unit} per year (monthly × 12, stable volume)</div>
          {monthly < 0 && <span className="badge bad">▲ Projected performance is worse than the baseline</span>}
        </>
      )}
    </div>
  );

  return (
    <div data-testid="impact-calculator">
      <div className="row">
        <button className="btn secondary" data-testid="impact-profile" onClick={() => { setInputs(ILLUSTRATIVE); setProfile(true); }}>Use Prospect Profile illustrative assumptions</button>
        <button className="btn secondary" data-testid="impact-reset" onClick={() => { setInputs(defaults); setProfile(false); }}>Reset to configured values</button>
        <span className="small">{profile ? 'Illustrative interview assumptions in use. Not measured by this application.' : defaultsNote} Changes here are not saved.</span>
      </div>
      <div className="formgrid">
        {(Object.keys(IMPACT_FIELDS) as ImpactField[]).map((k) => (
          <label key={k}>
            {IMPACT_FIELDS[k].label}
            <input type="number" min={0} max={IMPACT_FIELDS[k].max} step="any" value={inputs[k]} onChange={(e) => setInputs({ ...inputs, [k]: e.target.value })} data-testid={`impact-${k}`} aria-invalid={!!errors[k]} />
            {errors[k] && <span className="err" role="alert">{errors[k]}</span>}
          </label>
        ))}
      </div>
      <div className="cards headline">
        {result('impact-hours', out.monthlyHours, out.annualHours, 'Gross administrative time released', 'Additional administrative time required', 'hours')}
        {result('impact-avoided', out.monthlyAvoided, out.annualAvoided, 'Potential disrupted appointments avoided', 'Potential additional disrupted appointments', 'appointments')}
        <div className="card" data-testid="impact-capacity">
          <div className="label">Capacity illustration (theoretical)</div>
          <div className="stat">{out.capacityOrders === null ? '—' : out.capacityOrders.toLocaleString('en-US')} <span className="small">orders per month</span></div>
          <div className="small">Orders that would fit in the baseline gross time budget at the projected handling time. Not achievable staffing capacity: it ignores work mix, peaks, coverage and non-order work.</div>
        </div>
      </div>
      <details className="small">
        <summary>Method and limits</summary>
        <ul>
          <li>Time released = monthly orders × (baseline − projected minutes) ÷ 60.</li>
          <li>Disruptions avoided = monthly bookings × (baseline rate − projected rate).</li>
          <li>Orders and bookings are different monthly populations and are never converted into one another.</li>
          <li>Gross time is not a staffing reduction. Avoided disruptions are not recovered appointments or revenue. No ROI, reimbursement or labor cost is calculated.</li>
        </ul>
      </details>
    </div>
  );
}
