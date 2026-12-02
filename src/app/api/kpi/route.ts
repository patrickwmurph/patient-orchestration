import { NextResponse } from 'next/server';
import { getDb, ForbiddenError, SetupError, ValidationError } from '@/server/db';
import { currentActor } from '@/server/session';
import { can } from '@/lib/permissions';
import { kpiReport } from '@/server/kpi';
import { analyticsProjection } from '@/server/kpi-projection';
import { customPeriod, monthPeriod } from '@/lib/calendar';

/**
 * Read-only KPI calculations for the Operational Performance Dashboard (D20, access narrowed by
 * D21): Operations Manager and IT only. Non-technical roles receive the analytics projection.
 * Query: period=YYYY-MM | start=YYYY-MM-DD&end=YYYY-MM-DD; asOf=YYYY-MM-DDTHH:MM;
 * backlogThreshold=<business days>; backlogBuckets=0,2,4,6,11.
 */
export async function GET(req: Request) {
  try {
    const actor = await currentActor();
    if (!can(actor.role, 'view.performanceDashboard')) throw new ForbiddenError('KPI data requires Operational Performance Dashboard access');
    const q = new URL(req.url).searchParams;
    const period = q.get('start') || q.get('end') ? customPeriod(q.get('start') ?? '', q.get('end') ?? '') : q.get('period') ? monthPeriod(q.get('period')!) : undefined;
    const num = (k: string) => {
      const v = q.get(k);
      if (v === null || v === '') return undefined;
      if (!/^\d+$/.test(v)) throw new ValidationError(`${k} must be a non-negative whole number`);
      return Number(v);
    };
    const buckets = q.get('backlogBuckets');
    if (buckets && !/^\d+(,\d+)*$/.test(buckets)) throw new ValidationError('backlogBuckets must be comma-separated whole numbers');
    const report = kpiReport(getDb(), { period, asOf: q.get('asOf'), backlogThresholdBusinessDays: num('backlogThreshold'), backlogBucketEdges: buckets ? buckets.split(',').map(Number) : undefined });
    return NextResponse.json({ ok: true, result: can(actor.role, 'view.technical') ? report : analyticsProjection(report) });
  } catch (e) {
    const err = e as Error;
    const status = e instanceof ValidationError || /must be|Reporting/.test(err.message) ? 400 : e instanceof ForbiddenError ? 403 : e instanceof SetupError ? 503 : 500;
    return NextResponse.json({ ok: false, error: err.message }, { status });
  }
}
