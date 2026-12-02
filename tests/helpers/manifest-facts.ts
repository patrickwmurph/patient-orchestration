import fs from 'node:fs';
import path from 'node:path';
import { sourcePacketSchema } from '../../src/server/source-schema';
import { adaptSourcePacket, type CanonicalManifest } from '../../src/server/adapter';
import type { EngineInput, Fact } from '../../src/server/rules/types';

export const ROOT = path.resolve(__dirname, '../..');
export function loadManifest(file: string): CanonicalManifest {
  return adaptSourcePacket(sourcePacketSchema.parse(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/json', file), 'utf8'))));
}
export const fixtureFiles = () => fs.readdirSync(path.join(ROOT, 'data/json')).filter((f) => f.endsWith('.json')).sort();
export function manifestFacts(m: CanonicalManifest): Fact[] {
  return m.observations.map((o) => ({ id: o.key, sourceKey: o.key, groupKey: o.group_key, fieldKey: o.field_key, value: o.value, page: o.page, origin: 'pdf', issuerScope: o.issuer_scope }));
}
export function engineInput(facts: Fact[], over: Partial<EngineInput> = {}): EngineInput {
  return { asOf: '2026-10-01', policyVersion: 'SC-CARD-1.1', facts, supersededIdentityFacts: [], identityResolution: null, clinicalDecision: null, payerDecision: null, earlyEhrPolicy: { enabled: true, reference: 'TEST-POLICY' }, ...over };
}
