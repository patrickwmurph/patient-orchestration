import type { Json } from '../adapter';

export type Origin = 'pdf' | 'correction' | 'mock_supplement';

/** One effective (non-superseded) observation presented to the engine. */
export interface Fact {
  id: string;
  sourceKey: string;
  groupKey: string;
  fieldKey: string;
  value: Json;
  page: number | null;
  origin: Origin;
  issuerScope: string | null;
}

export interface IdentityResolutionInput {
  id: string;
  decision: 'verified' | 'pending' | 'reopened';
  fingerprint: string;
  accepted: Record<string, string>; // identity type key -> accepted value
  acknowledgedFactIds: string[];
  actor: string;
  createdAt: string;
}

export interface DecisionInput {
  id: string;
  kind: 'payer' | 'clinical';
  decision: string; // payer: approved|denied ; clinical: cleared|held
  fingerprint: string;
  actor: string;
  actorRole: string;
  createdAt: string;
  reference: string | null;
}

export interface EngineInput {
  asOf: string;
  policyVersion: string;
  facts: Fact[];
  /** Original PDF identity facts that have been superseded by corrections (for ID-1). */
  supersededIdentityFacts: Fact[];
  identityResolution: IdentityResolutionInput | null;
  clinicalDecision: DecisionInput | null;
  payerDecision: DecisionInput | null;
  earlyEhrPolicy: { enabled: boolean; reference: string };
}

export const RULE_CODES = [
  'PRI-1', 'PRI-2', 'PRI-3', 'PRI-4',
  'ID-1', 'COV-1', 'DOC-1', 'QUAL-1', 'QUAL-2', 'REPEAT-1',
  'PLAN-SCMA', 'PLAN-HSPPO', 'PLAN-HSHMO', 'PLAN-LCH', 'HMO-1',
] as const;
export type RuleCode = (typeof RULE_CODES)[number];

export type CriterionOutcome = 'supported' | 'not_met' | 'insufficient_conflicting' | 'not_applicable';
export type IdentityState = 'verified' | 'pending' | 'conflicting';
export type CoverageState = 'verified' | 'pending' | 'conflicting' | 'inactive';
export type Priority = 'urgent' | 'expedited' | 'routine' | 'unable_to_determine';
export type PaRequirement = 'required' | 'not_required' | 'unknown';
export type EvidenceState = 'supported' | 'not_met' | 'insufficient_conflicting';
export type PaState = 'unknown' | 'not_required' | 'pending' | 'approved' | 'denied';
export type ClinicalClearance = 'pending' | 'cleared' | 'held' | 'not_required';

export type EvidenceRole = 'supporting' | 'contradicting' | 'considered';
export interface EvidenceLink { factId: string; role: EvidenceRole }

export interface RuleResult {
  code: RuleCode;
  outcome: string;
  explanation: string;
  evidence: EvidenceLink[];
  details: Record<string, Json>;
}

export interface HoldSpec {
  code: string;
  rule: RuleCode | null;
  reason: string;
  ownerRole: 'intake' | 'clinical' | 'auth' | 'it';
  blocksPa: boolean;
  blocksEhr: boolean;
  blocksScheduling: boolean;
}

export interface TaskSpec {
  key: string;
  rule: RuleCode | null;
  queue: 'intake' | 'clinical' | 'authorization';
  ownerRole: 'intake' | 'clinical' | 'auth';
  action: string;
  priority: Priority;
  status: 'open' | 'blocked';
}

export interface AssessmentOut {
  identityState: IdentityState;
  coverageState: CoverageState;
  priority: Priority;
  exactPlan: string | null;
  planRule: RuleCode | null;
  procedure: string | null;
  paRequirement: PaRequirement;
  evidenceState: EvidenceState;
  paState: PaState;
  clinicalClearanceRequired: boolean;
  clinicalClearance: ClinicalClearance;
  paPrepReady: boolean;
  adminReady: boolean;
  nonPaGatesPass: boolean;
  schedulingEligible: boolean;
  staleDecisions: string[];
}

export interface EpicIntent {
  /** True when an initial EHR work item may be (or remain) transmitted. */
  initialAllowed: boolean;
  /** PA state to carry in the payload. */
  paState: PaState;
  schedulingEligible: boolean;
  earlyEhrPolicyReference: string | null;
  /** True when an authorization-approved update is warranted (if initial lacked approval). */
  approvalUpdateAllowed: boolean;
  gatesChecked: { gate: string; pass: boolean; detail: string }[];
}

export interface VerifiedIdentity {
  name: string | null;
  dob: string | null;
  mrn: string | null;
  memberId: string | null;
}

export interface EngineOutput {
  policyVersion: string;
  asOf: string;
  results: RuleResult[];
  assessment: AssessmentOut;
  holds: HoldSpec[];
  tasks: TaskSpec[];
  epic: EpicIntent;
  identity: VerifiedIdentity & { conflicts: { type: string; values: { value: string; factIds: string[] }[] }[] };
  fingerprints: { evaluation: string; identity: string; clinical: string; payer: string };
}
