'use client';
import { useState } from 'react';
import { FIELD_OPTIONS, KIND_LABEL, fieldLabel, formatValue, type Value } from '@/lib/fields';
import { TEMPLATES, missingRequired, toSupplementFields, type TemplateId } from '@/lib/supplements';
import { can, canCorrect, canSupplement, needsAttribution, type Role } from '@/lib/permissions';
import type { ChainItem, FieldView, GroupView, WorkbenchProps } from '@/lib/view-types';

export type SubmitFn = (url: string, body: Record<string, unknown>) => Promise<{ ok: boolean; error?: string }>;
export type PageFn = (x: { n: number | null }) => React.ReactNode;

const Err = ({ msg, testId }: { msg: string | null; testId?: string }) => (msg ? <span className="err" role="alert" data-testid={testId}>{msg}</span> : null);

// ------------------------------------------------------------ corrections

function parseInput(type: string, s: string): Value {
  if (s.trim() === '') return null;
  if (type === 'boolean') return s === 'true';
  if (type === 'integer') return Number(s);
  if (type === 'string[]') return s.split(',').map((x) => x.trim()).filter(Boolean);
  if (type === 'integer[]') return s.split(',').map((x) => Number(x.trim()));
  return s;
}

function CorrectionForm({ field, head, rid, submit, done }: { field: FieldView; head: ChainItem; rid: string; submit: SubmitFn; done: () => void }) {
  const [val, setVal] = useState(head.value === null ? '' : Array.isArray(head.value) ? head.value.join(', ') : String(head.value));
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const options = FIELD_OPTIONS[field.fieldKey];
  const set = (e: { target: { value: string } }) => setVal(e.target.value);
  return (
    <div className="row" style={{ marginTop: 4 }} data-testid={`correct-form-${field.fieldKey}`}>
      {field.type === 'boolean' ? (
        <select value={val} onChange={set} data-testid="correct-value"><option value="">Not documented</option><option value="true">Yes</option><option value="false">No</option></select>
      ) : options ? (
        <select value={val} onChange={set} data-testid="correct-value">
          <option value="">Not documented</option>
          {val && !options.some((o) => o.value === val) && <option value={val}>{val}</option>}
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ) : (
        <input type={field.type === 'date' ? 'date' : field.type === 'integer' ? 'number' : 'text'} value={val} onChange={set} data-testid="correct-value" />
      )}
      <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (required)" style={{ minWidth: 220 }} data-testid="correct-reason" />
      <button className="btn" data-testid="correct-save" onClick={async () => { const r = await submit(`/api/referrals/${rid}/correct`, { observationId: head.id, value: parseInput(field.type, val), reason }); if (r.ok) done(); else setErr(r.error ?? 'error'); }}>Save correction</button>
      <button className="pagelink" onClick={done}>cancel</button>
      <Err msg={err} />
    </div>
  );
}

/** One extracted value with its history and, if the role permits, a correction control. */
export function FieldRow({ g, f, role, rid, submit, Page }: { g: GroupView; f: FieldView; role: Role; rid: string; submit: SubmitFn; Page: PageFn }) {
  const [editing, setEditing] = useState(false);
  const head = f.chain[f.chain.length - 1];
  const orig = f.chain[0];
  return (
    <tr data-field={f.fieldKey} data-group={g.groupKey}>
      <td className="small">{fieldLabel(f.fieldKey)}{role === 'it' && <div>{f.fieldKey}{f.issuerScope && ` · ns: ${f.issuerScope}`}</div>}</td>
      <td>
        {f.chain.length > 1 && <div className="superseded small">{formatValue(orig.value, f.fieldKey)} <span>(original)</span></div>}
        <strong data-testid="effective-value">{formatValue(head.value, f.fieldKey)}</strong>
        {head.origin !== 'pdf' && <div className="mocktag">{head.origin === 'correction' ? `correction by ${head.actor}: ${head.reason}` : `supplemental mock evidence added by ${head.actor}`}</div>}
        {editing && <CorrectionForm field={f} head={head} rid={rid} submit={submit} done={() => setEditing(false)} />}
      </td>
      <td><Page n={orig.page} /></td>
      <td>{!editing && canCorrect(role, g.kind) && <button className="pagelink" onClick={() => setEditing(true)} data-testid={`edit-${f.fieldKey}`}>correct</button>}</td>
    </tr>
  );
}

/** Correct extracted values relevant to one issue (never the original PDF). */
export function CorrectionPicker({ p, kinds, fields, submit, Page }: { p: WorkbenchProps; kinds: string[]; fields: string[]; submit: SubmitFn; Page: PageFn }) {
  const groups = p.groups.filter((g) => kinds.includes(g.kind) && g.fields.some((f) => fields.includes(f.fieldKey)));
  return (
    <div className="card" data-testid="correction-picker">
      <strong>Correct an extracted value</strong>
      <div className="small">Use only when the extracted value is wrong. The original stays on record; a reason is required.</div>
      {groups.length === 0 && <div className="small">No extracted values to correct. Add newly received evidence instead.</div>}
      {groups.map((g) => (
        <div key={g.groupKey}>
          <h3>{KIND_LABEL[g.kind] ?? g.kind} {g.pages.map((n) => <Page key={n} n={n} />)}</h3>
          <table><tbody>{g.fields.filter((f) => fields.includes(f.fieldKey)).map((f) => <FieldRow key={f.fieldKey} g={g} f={f} role={p.role} rid={p.referral.id} submit={submit} Page={Page} />)}</tbody></table>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------ supplemental mock evidence

export function SupplementForm({ p, template, submit, done }: { p: WorkbenchProps; template: TemplateId; submit: SubmitFn; done?: () => void }) {
  const t = TEMPLATES[template];
  const [state, setState] = useState<Record<string, string | boolean>>({});
  const [from, setFrom] = useState('');
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const attribution = needsAttribution(p.role, t.kind);
  const set = (key: string, v: string | boolean) => setState((s) => ({ ...s, [key]: v }));
  const save = async () => {
    setSaved(false);
    const missing = missingRequired(t, state);
    if (missing.length) return setMsg(`Complete: ${missing.join(', ')}`);
    const r = await submit(`/api/referrals/${p.referral.id}/supplement`, { kind: t.kind, fields: toSupplementFields(t, state), reason, receivedFrom: from || null });
    if (!r.ok) return setMsg(r.error ?? 'error');
    setMsg(null);
    setState({});
    setReason('');
    setFrom('');
    setSaved(true);
    done?.();
  };
  return (
    <div className="card mock" data-testid="supplement-form" data-template={t.id}>
      <strong>{t.title}</strong> <span className="mocktag">newly received — supplemental mock evidence, not from the PDF</span>
      {t.warning && <div className="small"><strong>{t.warning}</strong></div>}
      <div className="formgrid">
        {t.fields.map((f) => {
          const id = `sup-${f.key}`;
          const value = String(state[f.key] ?? '');
          const label = <>{f.label}{f.required && ' *'}{f.hint && <span className="small"> — {f.hint}</span>}</>;
          if (f.input === 'checkbox') return <label key={f.key} className="check"><input type="checkbox" checked={state[f.key] === true} onChange={(e) => set(f.key, e.target.checked)} data-testid={id} /> {label}</label>;
          return (
            <label key={f.key}>
              <span>{label}</span>
              {f.input === 'select' || f.input === 'yesno' ? (
                <select value={value} onChange={(e) => set(f.key, e.target.value)} data-testid={id}>
                  <option value="">{f.input === 'yesno' ? 'Not documented' : f.required ? 'Select…' : 'Not stated'}</option>
                  {f.input === 'yesno' ? <><option value="true">Yes</option><option value="false">No</option></> : f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : f.input === 'textarea' ? (
                <textarea rows={2} value={value} onChange={(e) => set(f.key, e.target.value)} data-testid={id} />
              ) : (
                <input type={f.input === 'date' ? 'date' : 'text'} value={value} onChange={(e) => set(f.key, e.target.value)} data-testid={id} />
              )}
              {f.input === 'date' && value > p.policy.asOf && f.key.match(/response_date|test\.date|history\.date|assessment\.date/) && <span className="err">After the evaluation date {p.policy.asOf}; the rules will ignore it.</span>}
            </label>
          );
        })}
        {t.kind !== 'benefits' && (
          <label><span>Received from (clinician or office){attribution && ' *'}</span><input value={from} onChange={(e) => setFrom(e.target.value)} data-testid="sup-from" /></label>
        )}
        <label><span>How / why this was received *</span><input value={reason} onChange={(e) => setReason(e.target.value)} data-testid="sup-reason" /></label>
      </div>
      <div className="row">
        <button className="btn" onClick={save} data-testid="sup-save">Add evidence</button>
        {done && <button className="pagelink" onClick={done}>cancel</button>}
        <Err msg={msg} />
        {saved && <span className="small">Added and re-evaluated.</span>}
      </div>
    </div>
  );
}

export function AddEvidencePanel({ p, submit }: { p: WorkbenchProps; submit: SubmitFn }) {
  const available = (Object.keys(TEMPLATES) as TemplateId[]).filter((id) => canSupplement(p.role, TEMPLATES[id].kind));
  const [tpl, setTpl] = useState<TemplateId>(available[0]);
  return (
    <div className="card" data-testid="add-evidence">
      <h3>Add newly received evidence (mock)</h3>
      <p className="small">For documents received after the packet. To fix a wrongly extracted value use Evidence; decisions are recorded separately.</p>
      <label>Document type:{' '}
        <select value={tpl} onChange={(e) => setTpl(e.target.value as TemplateId)} data-testid="supplement-template">
          {available.map((id) => <option key={id} value={id}>{TEMPLATES[id].title}</option>)}
        </select>
      </label>
      <SupplementForm key={tpl} p={p} template={tpl} submit={submit} />
    </div>
  );
}

// ------------------------------------------------------------ identity

export function IdentityForm({ p, submit, Page }: { p: WorkbenchProps; submit: SubmitFn; Page: PageFn }) {
  const [accepted, setAccepted] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const sources = p.conflicts.flatMap((c) => c.values.flatMap((v) => v.facts.map((f) => f.id)));
  const unresolved = p.conflicts.filter((c) => !accepted[c.type]).map((c) => c.label);
  if (!can(p.role, 'identity.verify')) return null;
  return (
    <div className="card" data-testid="identity-panel">
      <strong>Identity verification</strong> <span className="small">No value is selected for you.</span>
      {p.conflicts.length === 0 && <div className="small">No conflicting identifiers; identity is pending because evidence is missing or was corrected. Review the sources, then confirm.</div>}
      {p.conflicts.map((c) => (
        <fieldset key={c.type} className="conflict">
          <legend>{c.label} — conflicting</legend>
          {c.values.map((v) => (
            <div key={v.value} style={{ marginBottom: 6 }}>
              <label><input type="radio" name={c.type} checked={accepted[c.type] === v.value} onChange={() => setAccepted({ ...accepted, [c.type]: v.value })} data-testid={`accept-${v.value}`} /> Accept <strong>{v.value}</strong></label>
              <div className="small">
                {v.facts.length} source{v.facts.length === 1 ? '' : 's'}:{' '}
                {v.facts.map((f) => <span key={f.id} style={{ marginRight: 8 }}>{f.section?.replace(/_/g, ' ')} <Page n={f.page} /></span>)}
              </div>
            </div>
          ))}
        </fieldset>
      ))}
      <div className="row">
        <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="How you verified (required)" style={{ minWidth: 300 }} data-testid="identity-reason" />
        <button
          className="btn"
          data-testid="identity-verify"
          disabled={unresolved.length > 0}
          onClick={async () => { const r = await submit(`/api/referrals/${p.referral.id}/identity`, { accepted, acknowledged: sources, reason }); setErr(r.ok ? null : r.error ?? 'error'); }}
        >
          Confirm All{sources.length ? ` (${sources.length} sources reviewed)` : ''} &amp; verify identity
        </button>
        <Err msg={err} />
      </div>
      {unresolved.length > 0 && <div className="small">Select the accepted value for: {unresolved.join(', ')}.</div>}
    </div>
  );
}

// ------------------------------------------------------------ simulated decisions

export function DecisionForm({ p, kind, disabledReason, submit }: { p: WorkbenchProps; kind: 'clinical' | 'payer'; disabledReason: string | null; submit: SubmitFn }) {
  const [rationale, setRationale] = useState('');
  const [reference, setReference] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const decide = async (decision: string) => {
    const r = await submit(`/api/referrals/${p.referral.id}/decision`, { kind, decision, rationale, reference: reference || null });
    setErr(r.ok ? null : r.error ?? 'error');
  };
  const disabled = disabledReason !== null;
  return (
    <div className="card mock" data-testid={`decision-${kind}`}>
      <strong>{kind === 'clinical' ? 'Clinical clearance' : 'Payer authorization'}</strong> <span className="mocktag">SIMULATED decision — not from the PDF; recorded with actor, time and rationale</span>
      {disabled && <div className="small" data-testid="decision-blocked">{disabledReason}</div>}
      <div className="row">
        <input value={rationale} disabled={disabled} onChange={(e) => setRationale(e.target.value)} placeholder="Rationale (required)" style={{ minWidth: 260 }} data-testid="decision-rationale" />
        {kind === 'payer' && <input value={reference} disabled={disabled} onChange={(e) => setReference(e.target.value)} placeholder="Payer reference (optional)" data-testid="decision-reference" />}
      </div>
      <div className="row">
        {kind === 'clinical' ? (
          <>
            <button className="btn" onClick={() => decide('cleared')} data-testid="clinical-clear">Simulate clinical clearance</button>
            <button className="btn danger" onClick={() => decide('held')} data-testid="clinical-hold">Simulate clinical hold</button>
          </>
        ) : (
          <>
            <button className="btn" disabled={disabled} onClick={() => decide('approved')} data-testid="payer-approve">Simulate payer approval</button>
            <button className="btn danger" disabled={disabled} onClick={() => decide('denied')} data-testid="payer-deny">Simulate payer denial</button>
          </>
        )}
        <Err msg={err} testId="decision-error" />
      </div>
    </div>
  );
}
