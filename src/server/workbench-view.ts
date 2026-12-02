/**
 * Builds the referral workbench view for one role. Technical rule results, integration
 * messages and raw audit data are omitted here, so they never reach a non-technical browser.
 */
import { config } from './config';
import { ForbiddenError, type DB } from './db';
import { FIELD_TYPES } from './adapter';
import { ehrStatus, referralDetail } from './queries';
import { computeCurrent } from './services/evaluate';
import { windowsFor, IDENTITY_TYPE_LABEL } from './rules/rules';
import { buildIssues } from './issues';
import { referralAppointments } from './appointments-view';
import { simNow } from './services/sim-clock';
import { handlingForReferral } from './services/handling';
import { buildTimeline, type AuditRow } from './timeline';
import { taskTitle, plainText } from '../lib/labels';
import { can, type Role } from '../lib/permissions';
import type { Value } from '../lib/fields';
import type { GroupView, WorkbenchProps } from '../lib/view-types';

export function workbenchView(db: DB, id: string, role: Role, initialTask: string | null = null): WorkbenchProps | null {
  if (!can(role, 'view.operations')) throw new ForbiddenError('The referral workspace is not available to this role');
  const d = referralDetail(db, id);
  if (!d) return null;
  const live = computeCurrent(db, id); // identity conflict fact ids (same as committed evaluation)
  const technical = can(role, 'view.technical');

  const obsById = new Map(d.observations.map((o) => [o.id, o]));
  const superseded = new Set(d.observations.map((o) => o.supersedes_id).filter(Boolean));
  const parse = (v: string | null): Value => (v === null ? null : (JSON.parse(v) as Value));
  const chainOf = (headId: string) => {
    const out = [];
    for (let cur = obsById.get(headId); cur; cur = cur.supersedes_id ? obsById.get(cur.supersedes_id) : undefined) {
      out.unshift({ id: cur.id, value: parse(cur.normalized_value), origin: cur.origin, page: cur.page, actor: cur.actor, reason: cur.reason, createdAt: cur.created_at });
    }
    return out;
  };
  const groups = new Map<string, GroupView>();
  for (const h of d.observations.filter((o) => !superseded.has(o.id))) {
    const g = groups.get(h.group_key) ?? { groupKey: h.group_key, kind: h.group_key.split(':')[0], pages: [] as number[], isSupplement: false, fields: [] };
    const chain = chainOf(h.id);
    g.fields.push({ fieldKey: h.field_key, type: FIELD_TYPES[h.field_key] ?? 'string', chain, issuerScope: h.issuer_scope });
    if (chain[0].page && !g.pages.includes(chain[0].page)) g.pages.push(chain[0].page);
    if (h.origin === 'mock_supplement') g.isSupplement = true;
    if (h.field_key.endsWith('.source_pages') && Array.isArray(parse(h.normalized_value))) g.pages = parse(h.normalized_value) as number[];
    groups.set(h.group_key, g);
  }
  const groupList = [...groups.values()];

  const evidenceFor = (resultId: string) =>
    d.evidence.filter((e) => e.result_id === resultId).map((e) => ({ obsId: e.id, role: e.evidence_role, group: e.group_key, page: e.page ?? obsById.get(e.id)?.page ?? null, origin: e.origin }));
  const results = d.results.filter((r) => r.rule_code !== 'SNAPSHOT');
  const byRule = Object.fromEntries(
    results.map((r) => [r.rule_code, { explanation: r.explanation, details: JSON.parse(r.details_json ?? '{}') as Record<string, Value>, pages: [...new Set(evidenceFor(r.id).map((e) => e.page).filter((p): p is number => p !== null))].sort((a, b) => a - b) }]),
  );
  const snapshot = JSON.parse(d.results.find((r) => r.rule_code === 'SNAPSHOT')!.details_json);
  const w = windowsFor(config.asOfDate);
  const activeTasks = d.tasks.filter((t) => t.status !== 'closed');
  const openHolds = d.holds.filter((h) => !h.closed_at);
  const sectionOf = (factId: string) => {
    const g = obsById.get(factId)?.group_key;
    const s = d.observations.find((o) => o.group_key === g && o.field_key === 'identity.source_section');
    return s ? (parse(s.normalized_value) as string) : null;
  };
  const taskKeys = new Map(d.tasks.map((t) => [t.id, t.task_key]));
  const recorded = db.prepare('SELECT * FROM audit_events WHERE referral_id=? ORDER BY rowid').all(id) as AuditRow[];

  return {
    role,
    initialTask,
    referral: { id: d.ref.id, revision: d.ref.revision, fixtureKey: d.ref.fixture_key, packetId: d.ref.packet_id, pdfName: d.manifest.source_pdf.filename, pageCount: d.manifest.source_pdf.page_count },
    assessment: d.assessment,
    policy: { version: config.policyVersion, asOf: config.asOfDate },
    identity: { name: snapshot.identity.name, dob: snapshot.identity.dob, mrn: snapshot.identity.mrn, memberId: snapshot.identity.memberId },
    flags: { paPrepReady: snapshot.assessment.paPrepReady, clinicalClearanceRequired: snapshot.assessment.clinicalClearanceRequired, planRule: technical ? snapshot.assessment.planRule : null, staleDecisions: snapshot.assessment.staleDecisions },
    ehrStatus: ehrStatus(d.epicEvents as { status: string | null }[], !!d.assessment.scheduling_eligible),
    appointments: referralAppointments(db, id, !!d.assessment.scheduling_eligible),
    simulationDate: simNow(db),
    handling: { idleThresholdMs: config.handling.idleThresholdMs, heartbeatMs: config.handling.heartbeatMs, totals: handlingForReferral(db, id) },
    issues: buildIssues({
      role,
      asOf: { asOf: w.asOf, coverageFrom: w.covStart, restingFrom: w.restEcgStart, exerciseFrom: w.exerciseStart },
      tasks: activeTasks,
      results: byRule,
      groups: groupList,
      assessment: d.assessment,
      holds: openHolds,
    }),
    resolvedTasks: d.tasks.filter((t) => t.status === 'closed').map((t) => ({ id: t.id, title: taskTitle(t.task_key), closedAt: String((t as unknown as { closed_at: string }).closed_at) })),
    holds: openHolds.map((h) => ({ id: h.id, code: h.code, reason: plainText(h.reason), ownerRole: h.owner_role, blocks: [h.blocks_pa && 'PA', h.blocks_ehr && 'EHR', h.blocks_scheduling && 'scheduling'].filter(Boolean) as string[] })),
    groups: groupList,
    conflicts: live.identity.conflicts.map((c) => ({
      type: c.type,
      label: IDENTITY_TYPE_LABEL[c.type.split('|')[0]] ?? c.type,
      values: c.values.map((v) => ({ value: v.value, facts: v.factIds.map((fid) => ({ id: fid, page: obsById.get(fid)?.page ?? null, section: sectionOf(fid) })) })),
    })),
    decisions: d.decisions.map((x) => ({ kind: x.kind, decision: x.decision, actor: x.actor, at: x.created_at, rationale: x.rationale, reference: x.reference })),
    notes: d.notes,
    timeline: buildTimeline(recorded, taskKeys, technical),
    pagesText: d.manifest.source_pages,
    technical: technical
      ? {
          results: results.map((r) => ({ code: r.rule_code, outcome: r.outcome, explanation: r.explanation, evidence: evidenceFor(r.id) })),
          gatesChecked: snapshot.epic.gatesChecked,
          initialAllowed: snapshot.epic.initialAllowed,
          evaluation: { at: String(d.evaluation.evaluated_at), trigger: String(d.evaluation.trigger_type), count: d.evalCount, fingerprint: String(d.evaluation.fingerprint) },
          epicEvents: d.epicEvents,
          attempts: d.attempts,
          receipts: d.receipts,
          inbound: db.prepare('SELECT id, message_control_id, message_type, event_type, external_appointment_id, status, error, ack_code, raw_message, ack_message, actor, source_event_at, received_at FROM inbound_messages WHERE referral_id=? ORDER BY rowid').all(id) as Record<string, string | number | null>[],
          inventory: d.manifest.source_inventory,
        }
      : null,
  };
}
