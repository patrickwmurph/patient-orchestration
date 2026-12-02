'use client';
import { useState } from 'react';
import { ActionButton } from './ActionButton';
import { Badge } from './Badge';
import { SortHeader, sortRows, type Sort, type SortValue } from './SortHeader';

export interface PacketRow {
  id: string;
  fixtureKey: string;
  receivedAt: string | null;
  age: number | null;
  status: string;
  /** null unless the role may see technical ingestion details. */
  technical: { pdf: string; manifest: string; pdfHash: string; jsonHash: string; error: string | null } | null;
}

const VALUES: Record<string, (r: PacketRow) => SortValue> = {
  packet: (r) => r.fixtureKey, received: (r) => r.receivedAt, age: (r) => r.age, status: (r) => r.status,
};

export function IncomingTable({ rows }: { rows: PacketRow[] }) {
  const [sort, setSort] = useState<Sort | null>(null);
  const head = (id: string, label: string) => <SortHeader id={id} label={label} sort={sort} onSort={setSort} />;
  return (
    <table data-testid="incoming-table">
      <thead>
        <tr>{head('packet', 'Document / packet')}{head('received', 'Received')}{head('age', 'Age')}{head('status', 'Processing status')}<th>Processing action</th></tr>
      </thead>
      <tbody>
        {rows.length === 0 && <tr><td colSpan={5} className="small">No packets waiting.</td></tr>}
        {sortRows(rows, sort, sort ? VALUES[sort.key] : undefined).map((r) => (
          <tr key={r.id} data-fixture={r.fixtureKey}>
            <td>
              <strong>{r.fixtureKey}</strong> · <a href={`/api/packets/${r.id}/pdf`} target="_blank">View document</a>
              {r.technical && (
                <details className="small">
                  <summary>Technical details</summary>
                  <div>PDF: {r.technical.pdf}<br />Manifest: {r.technical.manifest}<br />PDF SHA-256: {r.technical.pdfHash}<br />Manifest SHA-256: {r.technical.jsonHash}</div>
                </details>
              )}
            </td>
            <td>{r.receivedAt ?? '—'}</td>
            <td>{r.age ?? '—'}</td>
            <td>
              <Badge v={r.status} tone={r.status === 'failed' ? 'bad' : 'warn'} />
              {r.status === 'failed' && <div className="err">{r.technical?.error ?? 'Processing failed. Ask IT to review.'}</div>}
            </td>
            <td><ActionButton url={`/api/packets/${r.id}/load`} label="Process" testId={`load-${r.fixtureKey}`} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
