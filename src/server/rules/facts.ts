import { createHash } from 'node:crypto';
import type { Json } from '../adapter';
import type { Fact } from './types';

export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Inclusive ISO-date window check. */
export const inWindow = (d: unknown, start: string, end: string): boolean => typeof d === 'string' && d >= start && d <= end;

export class Group {
  readonly kind: string;
  readonly fields = new Map<string, Fact>();
  constructor(readonly key: string) {
    this.kind = key.split(':')[0];
  }
  fact(field: string): Fact | undefined {
    return this.fields.get(field);
  }
  /** Value or null when absent/unknown. */
  v(field: string): Json {
    return this.fields.get(field)?.value ?? null;
  }
  str(field: string): string | null {
    const x = this.v(field);
    return typeof x === 'string' && x.trim() ? x : null;
  }
  bool(field: string): boolean | null {
    const x = this.v(field);
    return typeof x === 'boolean' ? x : null;
  }
  arr(field: string): Json[] {
    const x = this.v(field);
    return Array.isArray(x) ? x : [];
  }
  /** Fact ids for the given fields that exist (for evidence links). */
  ids(...fields: string[]): string[] {
    return fields.map((f) => this.fields.get(f)?.id).filter((x): x is string => !!x);
  }
  get page(): number | null {
    for (const f of this.fields.values()) if (f.page) return f.page;
    return null;
  }
  /** All cited pages: the record's own source_pages list when present, else its primary page. */
  get pages(): number[] {
    for (const [k, f] of this.fields) {
      if (k.endsWith('.source_pages') && Array.isArray(f.value) && f.value.length) return (f.value as number[]).slice();
    }
    return this.page ? [this.page] : [];
  }
  get isSupplement(): boolean {
    return [...this.fields.values()].some((f) => f.origin === 'mock_supplement');
  }
}

export class FactSet {
  readonly groups = new Map<string, Group>();
  constructor(readonly facts: Fact[]) {
    for (const f of facts) {
      let g = this.groups.get(f.groupKey);
      if (!g) this.groups.set(f.groupKey, (g = new Group(f.groupKey)));
      if (g.fields.has(f.fieldKey)) {
        throw new Error(`Engine input invalid: two effective facts for ${f.groupKey}/${f.fieldKey}`);
      }
      g.fields.set(f.fieldKey, f);
    }
  }
  kind(kind: string): Group[] {
    return [...this.groups.values()].filter((g) => g.kind === kind).sort((a, b) => a.key.localeCompare(b.key));
  }
}

export const norm = (s: string): string => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
export const normId = (s: string): string => s.normalize('NFKC').replace(/\s+/g, '').toUpperCase();

/** Deterministic hash of a JSON-able value (sorted keys). */
export function fingerprint(value: unknown): string {
  const canon = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(canon) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x as object).sort().map((k) => [k, canon((x as Record<string, unknown>)[k])])) : x;
  return createHash('sha256').update(JSON.stringify(canon(value))).digest('hex').slice(0, 32);
}

export function factsFingerprint(facts: Fact[]): string {
  const rows = facts.map((f) => ({ k: `${f.groupKey}\u0000${f.fieldKey}\u0000${f.id}`, v: f.value }));
  rows.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  return fingerprint(rows.map((r) => [r.k, r.v]));
}

/** Human-readable page reference list for explanations. */
export function pagesOf(groups: (Group | undefined)[]): string {
  const ps = [...new Set(groups.flatMap((g) => (g ? g.pages : [])))].sort((a, b) => a - b);
  const sup = groups.some((g) => g?.isSupplement);
  const parts = ps.length ? [`p.${ps.join(', ')}`] : [];
  if (sup) parts.push('mock supplement');
  return parts.length ? ` (${parts.join('; ')})` : '';
}
