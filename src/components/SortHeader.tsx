'use client';
/** Clickable column header: first click sorts ascending, the next reverses. */
export interface Sort { key: string; dir: 1 | -1 }
export const nextSort = (current: Sort | null, key: string): Sort => ({ key, dir: current?.key === key && current.dir === 1 ? -1 : 1 });

export type SortValue = string | number | null;

/** Stable sort over the default order; missing values stay last in both directions. */
export function sortRows<T>(rows: T[], sort: Sort | null, value: ((row: T) => SortValue) | undefined): T[] {
  if (!sort || !value) return rows;
  return rows
    .map((row, i) => ({ row, i, v: value(row) }))
    .sort((a, b) => {
      if (a.v === null || b.v === null) return a.v === b.v ? a.i - b.i : a.v === null ? 1 : -1;
      const c = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : String(a.v).localeCompare(String(b.v), 'en', { numeric: true });
      return c * sort.dir || a.i - b.i;
    })
    .map((x) => x.row);
}

export function SortHeader({ id, label, sort, onSort, title }: { id: string; label: string; sort: Sort | null; onSort: (s: Sort) => void; title?: string }) {
  const active = sort?.key === id;
  return (
    <th aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'} title={title}>
      <button className="sortbtn" onClick={() => onSort(nextSort(sort, id))} data-sort={id}>
        {label}
        <span aria-hidden>{active ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}</span>
      </button>
    </th>
  );
}
