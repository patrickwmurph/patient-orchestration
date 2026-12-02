'use client';
import { useState } from 'react';
import { SortHeader, sortRows, type Sort, type SortValue } from '../SortHeader';
import { formatStart } from '@/lib/appointments';
import type { PerformanceModel } from '@/server/performance';

type Row = PerformanceModel['risk']['appointments'][number];
const SORTABLE: Record<string, (r: Row) => SortValue> = { start: (r) => r.start, days: (r) => r.businessDays };

/** Read-only: no links into operational screens and no actions. */
export function AppointmentTable({ rows }: { rows: Row[] }) {
  const [sort, setSort] = useState<Sort | null>(null);
  const [onlyRisk, setOnlyRisk] = useState(false);
  const shown = sortRows(onlyRisk ? rows.filter((r) => r.atRisk) : rows, sort, sort ? SORTABLE[sort.key] : undefined);
  return (
    <>
      <label className="small"><input type="checkbox" checked={onlyRisk} onChange={(e) => setOnlyRisk(e.target.checked)} data-testid="only-risk" /> Show only appointments at risk</label>
      <div className="tablewrap">
        <table data-testid="appointment-drilldown">
          <thead>
            <tr>
              <th>Referral</th><th>Procedure</th>
              <SortHeader id="start" label="Appointment" sort={sort} onSort={setSort} />
              <SortHeader id="days" label="Days until" sort={sort} onSort={setSort} />
              <th>PA / documentation blockers</th><th title="Not part of the late-disruption definition">Other scheduling blockers</th>
              <th>Responsible role</th><th>Administratively ready</th><th>Scheduling-ready</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={9} className="small">No upcoming appointments{onlyRisk ? ' at risk' : ''}.</td></tr>}
            {shown.map((r) => (
              <tr key={r.key} data-fixture={r.ref}>
                <td>{r.ref}<div className="small">{r.packetId}</div>{r.atRisk && <span className="badge bad">! At risk</span>}</td>
                <td className="small">{r.procedure}</td>
                <td>{formatStart(r.start)}</td>
                <td className="small">{r.calendarDays === 0 ? 'today' : `${r.calendarDays} calendar`} ({r.businessDays} business)</td>
                <td className="small">{r.riskBlockers.join(' · ') || '—'}</td>
                <td className="small">{r.otherBlockers.join(' · ') || '—'}</td>
                <td className="small">{r.owner}</td>
                <td>{r.adminReady ? 'Yes' : 'No'}</td>
                <td>{r.schedulingReady ? 'Yes' : 'No'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
