'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Badge } from './Badge';
import { ClickRow } from './ClickRow';
import { SortHeader, sortRows, type Sort, type SortValue } from './SortHeader';
import { PRIORITY_LABEL } from '@/lib/labels';
import { formatStart } from '@/lib/appointments';
import type { OutstandingRow } from '@/server/workflow-dashboard';

const COLUMNS: { id: string; label: string; value: (r: OutstandingRow) => SortValue }[] = [
  { id: 'patient', label: 'Patient', value: (r) => r.patient },
  { id: 'procedure', label: 'Procedure', value: (r) => r.procedure },
  { id: 'priority', label: 'Priority', value: (r) => r.priorityRank },
  { id: 'age', label: 'Age', value: (r) => r.age },
  { id: 'holds', label: 'Open holds', value: (r) => r.holds },
  { id: 'next', label: 'Primary blocker · next action', value: (r) => r.primaryBlocker },
  { id: 'owner', label: 'Owner', value: (r) => r.owner },
  { id: 'assignment', label: 'Assignment', value: (r) => r.assignment },
  { id: 'appointment', label: 'Appointment', value: (r) => r.appointmentStart },
];

/** Default: unresolved referrals only, in the approved order (priority, then oldest). */
export function OutstandingTable({ rows }: { rows: OutstandingRow[] }) {
  const [sort, setSort] = useState<Sort | null>(null);
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.filter((r) => !r.resolved);
  const visible = sortRows(shown, sort, COLUMNS.find((c) => c.id === sort?.key)?.value);
  return (
    <>
      <label className="small">
        <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} data-testid="include-resolved" /> Include referrals with nothing outstanding ({rows.filter((r) => r.resolved).length})
      </label>
      <div className="tablewrap">
        <table data-testid="outstanding-table">
          <thead><tr>{COLUMNS.map((c) => <SortHeader key={c.id} id={c.id} label={c.label} sort={sort} onSort={setSort} />)}</tr></thead>
          <tbody>
            {visible.length === 0 && <tr><td colSpan={COLUMNS.length} className="small">Nothing outstanding.</td></tr>}
            {visible.map((r) => (
              <ClickRow key={r.id} href={`/referrals/${r.id}?from=dashboard`} data-fixture={r.fixtureKey}>
                <td><Link href={`/referrals/${r.id}?from=dashboard`}>{r.patient}</Link> <span className="small">{r.fixtureKey}</span></td>
                <td className="small">{r.procedure}</td>
                <td><Badge v={r.priority} label={PRIORITY_LABEL[r.priority]} /></td>
                <td data-col="age">{r.age ?? '—'}</td>
                <td>{r.holds}</td>
                <td className="small">{r.primaryBlocker && <div className="strong">{r.primaryBlocker}</div>}<div className="clamp two" title={r.nextAction}>{r.nextAction}</div></td>
                <td className="small">{r.owner}</td>
                <td className="small">{r.assignment}</td>
                <td className="small">{r.appointmentStart ? formatStart(r.appointmentStart) : '—'}</td>
              </ClickRow>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
