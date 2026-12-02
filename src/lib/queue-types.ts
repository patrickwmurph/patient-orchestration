/** Row and preview data for referral workqueues. Contains no technical or integration data. */
import type { AppointmentView } from './appointments';
export type QueueKind = 'referrals' | 'intake' | 'clinical' | 'authorization';

export interface TaskView {
  id: string;
  key: string;
  title: string;
  /** Supplied rule ID(s) behind the task. */
  rule: string | null;
  queue: string;
  ownerRole: string;
  assignedTo: string | null;
  status: string;
  explanation: string;
  nextAction: string;
}

export interface BlockerView { code: string; short: string; label: string; ownerRole: string; blocks: string[] }

export interface ReferralRowView {
  id: string;
  fixtureKey: string;
  packetId: string;
  patient: string;
  identityConflict: string | null;
  priority: string;
  priorityRank: number;
  procedure: string;
  plan: string;
  age: number | null;
  workflowStatus: string;
  blockers: BlockerView[];
  /** Every open task, including blocked ones. */
  tasks: TaskView[];
  nextAction: string;
  owner: string;
  authorization: { label: string; detail: string | null; tone: 'good' | 'warn' | 'bad' | 'muted'; rank: number };
  clearance: string;
  clinicalReason: string | null;
  ready: boolean;
  ehrStatus: string;
  /** Dashboard drilldown tags (D21): see lib/focus.ts. Derived for filtering only. */
  focus: string[];
  /** Current simulated Epic appointment (D19); null = not yet scheduled. No raw message data. */
  appointment: AppointmentView | null;
}
