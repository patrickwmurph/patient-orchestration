import type { Json } from '../../src/server/adapter';
import type { Fact } from '../../src/server/rules/types';
import { fixtureFiles, loadManifest, manifestFacts } from './manifest-facts';

export function patientFacts(n: number): Fact[] {
  const f = fixtureFiles().find((x) => x.startsWith(`Patient_${String(n).padStart(2, '0')}`))!;
  return manifestFacts(loadManifest(f));
}

/** Immutable fact-list editing helpers for boundary tests. */
export class F {
  constructor(public facts: Fact[]) {}
  static of(n: number) {
    return new F(patientFacts(n));
  }
  private clone(facts: Fact[]) {
    return new F(facts);
  }
  set(groupKey: string, fieldKey: string, value: Json): F {
    let hit = false;
    const facts = this.facts.map((f) => {
      if (f.groupKey === groupKey && f.fieldKey === fieldKey) {
        hit = true;
        return { ...f, value, id: `${f.id}#edit` };
      }
      return f;
    });
    if (!hit) facts.push({ id: `${groupKey}/${fieldKey}#add`, sourceKey: `${groupKey}/${fieldKey}`, groupKey, fieldKey, value, page: 1, origin: 'pdf', issuerScope: null });
    return this.clone(facts);
  }
  /** Set a field on every group of a kind. */
  setAll(kind: string, fieldKey: string, value: Json): F {
    let out: F = this;
    for (const g of new Set(this.facts.filter((f) => f.groupKey.split(':')[0] === kind).map((f) => f.groupKey))) out = out.set(g, fieldKey, value);
    return out;
  }
  dropGroup(pred: (groupKey: string) => boolean): F {
    return this.clone(this.facts.filter((f) => !pred(f.groupKey)));
  }
  dropKind(kind: string): F {
    return this.dropGroup((g) => g.split(':')[0] === kind);
  }
  addGroup(groupKey: string, fields: Record<string, Json>, opts: { page?: number | null; origin?: Fact['origin']; issuer?: string | null } = {}): F {
    const add = Object.entries(fields).map(([fieldKey, value]) => ({
      id: `${groupKey}/${fieldKey}`,
      sourceKey: `${groupKey}/${fieldKey}`,
      groupKey,
      fieldKey,
      value,
      page: opts.page === undefined ? 1 : opts.page,
      origin: opts.origin ?? 'pdf',
      issuerScope: fieldKey.includes('member') ? (opts.issuer ?? null) : null,
    }));
    return this.clone([...this.facts, ...add]);
  }
  groupsOf(kind: string): string[] {
    return [...new Set(this.facts.filter((f) => f.groupKey.split(':')[0] === kind).map((f) => f.groupKey))].sort();
  }
  /** Group key of the test with given type. */
  testGroup(type: string): string {
    return this.groupsOf('test').find((g) => this.facts.some((f) => f.groupKey === g && f.fieldKey === 'test.type' && f.value === type))!;
  }
}

export const restingEcg = (date: string, interp: string, terms: string[], abnormal: boolean | null = null): Record<string, Json> => ({
  'test.type': 'resting_ecg',
  'test.date': date,
  'test.report_availability': 'attached',
  'test.report_present': true,
  'test.final': true,
  'test.interpretation_present': true,
  'test.interpretation': interp,
  'test.measurements_present': true,
  'test.finding_terms': terms,
  'test.abnormal_or_nondiagnostic': abnormal,
});
export const exerciseEcg = (date: string, terms: string[], complete = true): Record<string, Json> => ({
  'test.type': 'exercise_ecg',
  'test.date': date,
  'test.report_availability': 'attached',
  'test.report_present': true,
  'test.final': true,
  'test.interpretation_present': true,
  'test.interpretation': terms.join(', '),
  'test.measurements_present': complete,
  'test.finding_terms': terms,
});
