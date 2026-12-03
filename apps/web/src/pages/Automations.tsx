import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRight, Pencil, Plus, Trash2, Workflow, X, Zap } from 'lucide-react';
import { del, patch, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { UpgradeNote } from '../components/Plan';
import { useAutomations, useCustomFields, useStages, useTemplates, useUsers } from '../lib/hooks';
import { ago } from '../lib/format';
import { Empty, Field, Modal, PageHeader, PageLoader, Toggle } from '../components/ui';
import type { Action, Automation, Condition } from '../lib/types';

const TRIGGERS: Record<string, string> = { LEAD_CREATED: 'When a lead is created', STAGE_CHANGED: 'When a lead changes stage', LEAD_UPDATED: 'When a lead is updated' };
const FIELDS: Record<string, string> = { source: 'Source', stageId: 'Stage', city: 'City', country: 'Country', company: 'Company', jobTitle: 'Job title', campaign: 'Campaign', value: 'Deal value', score: 'Score', tags: 'Tags', email: 'Email', phone: 'Phone', ownerId: 'Owner' };
const OPS: Record<string, string> = { equals: 'is', not_equals: 'is not', contains: 'contains', not_contains: 'does not contain', gte: '≥', lte: '≤', is_empty: 'is empty', not_empty: 'is not empty' };
const ACTIONS: Record<string, string> = { ASSIGN_ROUND_ROBIN: 'Assign round-robin', ASSIGN_USER: 'Assign to user', ADD_TAG: 'Add tag', REMOVE_TAG: 'Remove tag', CHANGE_STAGE: 'Move to stage', CREATE_TASK: 'Create task for owner', SEND_EMAIL: 'Send email template', SEND_WHATSAPP: 'Send WhatsApp', WEBHOOK: 'Call webhook (Zapier/Make/n8n)' };

function useLabels() {
  const { data: stages } = useStages(); const { data: users } = useUsers(); const { data: templates } = useTemplates();
  const valueLabel = (field: string, v: string) => field === 'stageId' ? stages?.find((s) => s.id === v)?.name ?? v : field === 'ownerId' ? users?.find((u) => u.id === v)?.name ?? v : v;
  const actionLabel = (a: Action) => {
    const p = a.params;
    switch (a.type) {
      case 'ASSIGN_USER': return `Assign to ${users?.find((u) => u.id === p.userId)?.name ?? '?'}`;
      case 'ADD_TAG': return `Add tag “${p.tag}”`;
      case 'REMOVE_TAG': return `Remove tag “${p.tag}”`;
      case 'CHANGE_STAGE': return `Move to ${stages?.find((s) => s.id === p.stageId)?.name ?? '?'}`;
      case 'CREATE_TASK': return `Task: ${p.title || 'Follow up'} (in ${p.dueInHours || 24}h)`;
      case 'SEND_EMAIL': return `Email: ${templates?.find((t) => t.id === p.templateId)?.name ?? '?'}`;
      case 'SEND_WHATSAPP': return p.templateName ? `WhatsApp template: ${p.templateName}` : `WhatsApp: “${String(p.text ?? '').slice(0, 30)}”`;
      case 'WEBHOOK': return `POST ${String(p.url ?? '').replace(/^https?:\/\//, '').slice(0, 32)}`;
      default: return ACTIONS[a.type] ?? a.type;
    }
  };
  return { stages, users, templates, valueLabel, actionLabel };
}

function ValueInput({ field, value, onChange }: { field: string; value: string; onChange: (v: string) => void }) {
  const { stages, users } = useLabels();
  if (field === 'stageId') return <select className="input" value={value} onChange={(e) => onChange(e.target.value)}><option value="">Select…</option>{stages?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>;
  if (field === 'ownerId') return <select className="input" value={value} onChange={(e) => onChange(e.target.value)}><option value="">Select…</option>{users?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>;
  return <input className="input" value={value} onChange={(e) => onChange(e.target.value)} placeholder="Value" />;
}

function ActionParams({ action, onChange }: { action: Action; onChange: (p: Record<string, any>) => void }) {
  const { stages, users, templates } = useLabels();
  const p = action.params; const set = (k: string, v: any) => onChange({ ...p, [k]: v });
  switch (action.type) {
    case 'ASSIGN_USER': return <select className="input" value={p.userId ?? ''} onChange={(e) => set('userId', e.target.value)}><option value="">Select user…</option>{users?.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>;
    case 'ADD_TAG': case 'REMOVE_TAG': return <input className="input" placeholder="Tag" value={p.tag ?? ''} onChange={(e) => set('tag', e.target.value)} />;
    case 'CHANGE_STAGE': return <select className="input" value={p.stageId ?? ''} onChange={(e) => set('stageId', e.target.value)}><option value="">Select stage…</option>{stages?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>;
    case 'SEND_EMAIL': return <select className="input" value={p.templateId ?? ''} onChange={(e) => set('templateId', e.target.value)}><option value="">Select template…</option>{templates?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>;
    case 'SEND_WHATSAPP': return (
      <div className="space-y-2">
        <div className="grid grid-cols-3 gap-2"><input className="input col-span-2" placeholder="Approved template name" value={p.templateName ?? ''} onChange={(e) => set('templateName', e.target.value)} /><input className="input" placeholder="Lang" value={p.language ?? 'en'} onChange={(e) => set('language', e.target.value)} /></div>
        {p.templateName ? <input className="input" placeholder="Variables: {{firstName}} | value2" value={p.params ?? ''} onChange={(e) => set('params', e.target.value)} />
          : <input className="input" placeholder="…or free text (only within 24h of their last message)" value={p.text ?? ''} onChange={(e) => set('text', e.target.value)} />}
      </div>
    );
    case 'WEBHOOK': return <div className="space-y-2"><input className="input" placeholder="https://hooks.zapier.com/…" value={p.url ?? ''} onChange={(e) => set('url', e.target.value)} /><input className="input" placeholder="Signing secret (optional)" value={p.secret ?? ''} onChange={(e) => set('secret', e.target.value)} /></div>;
    case 'CREATE_TASK': return (
      <div className="grid grid-cols-2 gap-2">
        <input className="input col-span-2" placeholder="Task title" value={p.title ?? ''} onChange={(e) => set('title', e.target.value)} />
        <select className="input" value={p.taskType ?? 'FOLLOW_UP'} onChange={(e) => set('taskType', e.target.value)}>{['CALL', 'EMAIL', 'MEETING', 'FOLLOW_UP'].map((t) => <option key={t}>{t}</option>)}</select>
        <div className="relative"><input className="input pr-14" type="number" min={0} value={p.dueInHours ?? 24} onChange={(e) => set('dueInHours', Number(e.target.value))} /><span className="absolute right-3 top-2 text-xs text-slate-400">hours</span></div>
      </div>
    );
    default: return <p className="py-2 text-xs text-slate-500">Rotates evenly through users enabled for round-robin.</p>;
  }
}

function Editor({ open, onClose, automation }: { open: boolean; onClose: () => void; automation?: Automation }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState('LEAD_CREATED');
  const [conditions, setConditions] = useState<Condition[]>([]);
  const { data: customFields } = useCustomFields();
  const [actions, setActions] = useState<Action[]>([]);
  useEffect(() => {
    if (!open) return;
    setName(automation?.name ?? ''); setTrigger(automation?.trigger ?? 'LEAD_CREATED');
    setConditions(automation?.conditions ?? []); setActions(automation?.actions ?? [{ type: 'CREATE_TASK', params: { title: 'Follow up', dueInHours: 24, taskType: 'CALL' } }]);
  }, [open, automation]);
  const save = useMutation({
    mutationFn: () => { const body = { name, trigger, conditions, actions }; return automation ? patch(`/automations/${automation.id}`, body) : post('/automations', body); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['automations'] }); toast.success('Automation saved'); onClose(); },
  });
  return (
    <Modal open={open} onClose={onClose} size="lg" title={automation ? 'Edit automation' : 'New automation'}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!name || !actions.length || save.isPending} onClick={() => save.mutate()}>Save automation</button></>}>
      <div className="space-y-5">
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Route Google Ads leads to Priya" autoFocus /></Field>
        <section>
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><span className="flex h-5 w-5 items-center justify-center rounded-full bg-brand-600 text-[11px] text-white">1</span>Trigger</p>
          <select className="input" value={trigger} onChange={(e) => setTrigger(e.target.value)}>{Object.entries(TRIGGERS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </section>
        <section>
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><span className="flex h-5 w-5 items-center justify-center rounded-full bg-brand-600 text-[11px] text-white">2</span>Only if <span className="font-normal text-slate-400">(all must match — optional)</span></p>
          <div className="space-y-2">
            {conditions.map((c, i) => (
              <div key={i} className="grid grid-cols-[1fr_1fr_1.3fr_auto] gap-2">
                <select className="input" value={c.field} onChange={(e) => setConditions(conditions.map((x, j) => (j === i ? { ...x, field: e.target.value, value: '' } : x)))}>{Object.entries(FIELDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}{customFields?.map((cf) => <option key={cf.id} value={`custom.${cf.key}`}>{cf.label}</option>)}</select>
                <select className="input" value={c.op} onChange={(e) => setConditions(conditions.map((x, j) => (j === i ? { ...x, op: e.target.value } : x)))}>{Object.entries(OPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                {['is_empty', 'not_empty'].includes(c.op) ? <div /> : <ValueInput field={c.field} value={c.value} onChange={(v) => setConditions(conditions.map((x, j) => (j === i ? { ...x, value: v } : x)))} />}
                <button className="btn-ghost p-2" onClick={() => setConditions(conditions.filter((_, j) => j !== i))}><X size={16} /></button>
              </div>
            ))}
            <button className="btn-ghost btn-sm" onClick={() => setConditions([...conditions, { field: 'source', op: 'equals', value: '' }])}><Plus size={14} /> Add condition</button>
          </div>
        </section>
        <section>
          <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><span className="flex h-5 w-5 items-center justify-center rounded-full bg-brand-600 text-[11px] text-white">3</span>Then do</p>
          <div className="space-y-2">
            {actions.map((a, i) => (
              <div key={i} className="flex items-start gap-2 rounded-lg bg-slate-50 p-2 ring-1 ring-slate-200">
                <select className="input w-52 shrink-0" value={a.type} onChange={(e) => setActions(actions.map((x, j) => (j === i ? { type: e.target.value, params: {} } : x)))}>{Object.entries(ACTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                <div className="flex-1"><ActionParams action={a} onChange={(params) => setActions(actions.map((x, j) => (j === i ? { ...x, params } : x)))} /></div>
                <button className="btn-ghost h-9 p-2" onClick={() => setActions(actions.filter((_, j) => j !== i))}><X size={16} /></button>
              </div>
            ))}
            <button className="btn-ghost btn-sm" onClick={() => setActions([...actions, { type: 'ADD_TAG', params: {} }])}><Plus size={14} /> Add action</button>
          </div>
        </section>
      </div>
    </Modal>
  );
}

export default function Automations() {
  const qc = useQueryClient();
  const { can, hasFeature } = useAuth();
  const { data, isLoading } = useAutomations();
  const { valueLabel, actionLabel } = useLabels();
  const [editor, setEditor] = useState<{ open: boolean; automation?: Automation }>({ open: false });
  const toggle = useMutation({ mutationFn: (a: Automation) => patch(`/automations/${a.id}`, { active: !a.active }), onSuccess: () => qc.invalidateQueries({ queryKey: ['automations'] }) });
  const remove = useMutation({ mutationFn: (id: string) => del(`/automations/${id}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ['automations'] }); toast.success('Automation deleted'); } });
  const admin = can('ADMIN', 'MANAGER');

  return (
    <>
      <PageHeader title="Automations" subtitle="Rules that route, nurture and follow up on leads automatically"
        actions={admin && <button className="btn-primary" onClick={() => setEditor({ open: true })}><Plus size={16} /> New automation</button>} />
      {!hasFeature('automations') && <div className="mb-4"><UpgradeNote feature="Automations" /></div>}
      {isLoading ? <PageLoader /> : !data?.length ? (
        <div className="card"><Empty icon={<Workflow />} title="No automations yet" hint="Automatically assign, tag, email or create follow-up tasks when leads arrive or move." action={admin && <button className="btn-primary" onClick={() => setEditor({ open: true })}><Plus size={16} /> Create automation</button>} /></div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {data.map((a) => (
            <div key={a.id} className="card p-4">
              <div className="flex items-start gap-3">
                <div className={a.active ? 'rounded-lg bg-brand-50 p-2 text-brand-600' : 'rounded-lg bg-slate-100 p-2 text-slate-400'}><Zap size={18} /></div>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{a.name}</p>
                  <p className="text-xs text-slate-500">Ran {a.runCount} time{a.runCount === 1 ? '' : 's'}{a.lastRunAt ? ` · last ${ago(a.lastRunAt)}` : ''}</p>
                </div>
                {admin && <><Toggle checked={a.active} onChange={() => toggle.mutate(a)} label="Active" />
                  <button className="btn-ghost p-1.5" onClick={() => setEditor({ open: true, automation: a })}><Pencil size={15} /></button>
                  <button className="btn-ghost p-1.5 hover:text-red-600" onClick={() => confirm('Delete this automation?') && remove.mutate(a.id)}><Trash2 size={15} /></button></>}
              </div>
              <div className="mt-3 space-y-1.5 text-sm">
                <p><span className="mr-2 rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-semibold uppercase text-indigo-700">When</span>{TRIGGERS[a.trigger]?.replace('When ', '')}</p>
                {a.conditions.length > 0 && <p><span className="mr-2 rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-semibold uppercase text-amber-700">If</span>{a.conditions.map((c) => `${FIELDS[c.field] ?? c.field.replace('custom.', '')} ${OPS[c.op] ?? c.op} ${['is_empty', 'not_empty'].includes(c.op) ? '' : `“${valueLabel(c.field, c.value)}”`}`).join(' and ')}</p>}
                <div className="flex flex-wrap items-center gap-1.5"><span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold uppercase text-emerald-700">Then</span>{a.actions.map((x, i) => <span key={i} className="flex items-center gap-1.5">{i > 0 && <ArrowRight size={12} className="text-slate-300" />}<span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs">{actionLabel(x)}</span></span>)}</div>
              </div>
            </div>
          ))}
        </div>
      )}
      <Editor open={editor.open} automation={editor.automation} onClose={() => setEditor({ open: false })} />
    </>
  );
}
