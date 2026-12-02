/** Shapes passed from the server to the referral workbench. */
import type { Value } from './fields';
import type { Role } from './permissions';
import type { TemplateId } from './supplements';
import type { AppointmentView } from './appointments';
import type { HandlingTotals } from './handling';

export interface ChainItem { id: string; value: Value; origin: string; page: number | null; actor: string | null; reason: string | null; createdAt: string }
export interface FieldView { fieldKey: string; type: string; chain: ChainItem[]; issuerScope: string | null }
export interface GroupView { groupKey: string; kind: string; pages: number[]; isSupplement: boolean; fields: FieldView[] }

export type IssueAction =
  | { type: 'identity' }
  | { type: 'supplement'; template: TemplateId }
  | { type: 'correct'; kinds: string[]; fields: string[] }
  | { type: 'decision'; kind: 'clinical' | 'payer'; disabledReason: string | null };

export interface IssueFact { label: string; value: string; page: number | null; origin: string }

export interface IssueView {
  taskId: string;
  taskKey: string;
  title: string;
  queue: string;
  ownerRole: string;
  assignedTo: string | null;
  status: string;
  priority: string;
  what: string;
  why: string;
  documented: IssueFact[];
  needed: string[];
  pages: number[];
  actions: IssueAction[];
  /** Things this role cannot do here, and who can. */
  notes: string[];
}

export interface TimelineEntry {
  id: string;
  at: string;
  actor: string;
  headline: string;
  details: string[];
  reason: string | null;
  /** Raw structured audit rows; only populated for technical viewers. */
  raw: { action: string; entity: string; before: string | null; after: string | null; reason: string | null }[] | null;
}

export interface TechnicalView {
  results: { code: string; outcome: string; explanation: string; evidence: { obsId: string; role: string; group: string; page: number | null; origin: string }[] }[];
  gatesChecked: { gate: string; pass: boolean; detail: string }[];
  initialAllowed: boolean;
  evaluation: { at: string; trigger: string; count: number; fingerprint: string };
  epicEvents: Record<string, string | null>[];
  attempts: Record<string, string | number | null>[];
  receipts: Record<string, string>[];
  inbound: Record<string, string | number | null>[];
  inventory: Record<string, boolean>;
}

export interface WorkbenchProps {
  role: Role;
  initialTask: string | null;
  referral: { id: string; revision: number; fixtureKey: string; packetId: string; pdfName: string; pageCount: number };
  assessment: Record<string, string | number | null>;
  policy: { version: string; asOf: string };
  identity: { name: string | null; dob: string | null; mrn: string | null; memberId: string | null };
  flags: { paPrepReady: boolean; clinicalClearanceRequired: boolean; planRule: string | null; staleDecisions: string[] };
  ehrStatus: string;
  /** Simulated Epic appointments for this referral, oldest first (D19). No raw message data. */
  appointments: AppointmentView[];
  /** Operational simulation time (Northpoint local `YYYY-MM-DDTHH:MM`, D20). */
  simulationDate: string;
  /** Active handling-time tracking settings and this order's recorded totals (D20-F). */
  handling: { idleThresholdMs: number; heartbeatMs: number; totals: HandlingTotals };
  issues: IssueView[];
  resolvedTasks: { id: string; title: string; closedAt: string }[];
  holds: { id: string; code: string; reason: string; ownerRole: string; blocks: string[] }[];
  groups: GroupView[];
  conflicts: { type: string; label: string; values: { value: string; facts: { id: string; page: number | null; section: string | null }[] }[] }[];
  decisions: { kind: string; decision: string; actor: string; at: string; rationale: string; reference: string | null }[];
  notes: { actor: string; body: string; created_at: string }[];
  timeline: TimelineEntry[];
  pagesText: { page_number: number; document_type: string; raw_text: string }[];
  /** null unless the role may see technical rule results and integration messages. */
  technical: TechnicalView | null;
}
