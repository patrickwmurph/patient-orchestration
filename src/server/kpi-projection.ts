/**
 * Analytics-only view of the KPI report for non-technical roles (D21). Calculations are
 * untouched; internal evaluation identifiers, trigger codes and per-user handling
 * attribution are left out.
 */
import type { kpiReport } from './kpi';

export function analyticsProjection(report: ReturnType<typeof kpiReport>) {
  const readiness = report.administrativeReadinessTime;
  return {
    ...report,
    administrativeReadinessTime: {
      ...readiness,
      regressions: { ...readiness.regressions, detail: readiness.regressions.detail.map(({ evaluationId: _e, trigger: _t, ...rest }) => rest) },
    },
    handlingTime: { ...report.handlingTime, orders: report.handlingTime.orders.map(({ contributors: _c, ...rest }) => rest) },
  };
}
