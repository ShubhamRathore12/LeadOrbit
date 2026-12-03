import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, Lock, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { UpgradeNote } from '../components/Plan';
import EmailAccounts from '../components/EmailAccounts';
import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';
import { del, patch, post, put, tokenStore } from '../lib/api';
import { refreshMe, useAuth } from '../lib/auth';
import { useCustomFields, useScoringRules, useSettings, useStages, useTemplates, useUsers } from '../lib/hooks';
import { Avatar, Badge, Field, Modal, PageHeader, PageLoader, Tabs, Toggle } from '../components/ui';
import type { CustomField, ScoringRule, Stage, Template, User } from '../lib/types';

type Tab = 'general' | 'email' | 'team' | 'pipeline' | 'fields' | 'scoring' | 'templates' | 'sla';

function General() {
  const qc = useQueryClient();
  const { can } = useAuth();
  const { data: s } = useSettings();
  const [form, setForm] = useState({ companyName: '', currency: 'INR', autoAssign: 'true' });
  const [pw, setPw] = useState({ current: '', next: '' });
  useEffect(() => { if (s) setForm({ companyName: s.companyName, currency: s.currency, autoAssign: s.autoAssign }); }, [s]);
  const save = useMutation({ mutationFn: () => patch('/settings', form), onSuccess: () => { qc.invalidateQueries({ queryKey: ['settings'] }); refreshMe(); toast.success('Settings saved'); } });
  const { data: profile } = useQuery({ queryKey: ['profile'], queryFn: () => get<{ phone: string | null }>('/me/profile') });
  const [phone, setPhone] = useState('');
  useEffect(() => setPhone(profile?.phone ?? ''), [profile]);
  const savePhone = useMutation({ mutationFn: () => patch('/me/profile', { phone: phone || null }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['profile'] }); toast.success('Phone saved'); } });
  const changePw = useMutation({ mutationFn: () => post<{ token?: string }>('/auth/change-password', pw), onSuccess: (r) => { if (r.token) tokenStore.set(r.token); setPw({ current: '', next: '' }); toast.success('Password changed. Other devices have been signed out.'); } });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {can('ADMIN') && (
        <div className="card space-y-4 p-5">
          <h3 className="font-semibold">Workspace</h3>
          <Field label="Company name"><input className="input" value={form.companyName} onChange={(e) => setForm({ ...form, companyName: e.target.value })} /></Field>
          <Field label="Currency"><select className="input" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>{['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD'].map((c) => <option key={c}>{c}</option>)}</select></Field>
          <div className="flex items-center justify-between rounded-lg bg-slate-50 p-3">
            <div><p className="text-sm font-medium">Auto-assign new leads</p><p className="text-xs text-slate-500">Unowned leads are distributed round-robin across the team.</p></div>
            <Toggle checked={form.autoAssign === 'true'} onChange={(v) => setForm({ ...form, autoAssign: String(v) })} />
          </div>
          <button className="btn-primary" onClick={() => save.mutate()} disabled={save.isPending}>Save</button>
        </div>
      )}
      <form className="card space-y-4 p-5" onSubmit={(e) => { e.preventDefault(); savePhone.mutate(); }}>
        <h3 className="font-semibold">My phone (for click-to-call)</h3>
        <Field label="Your mobile number — LeadOrbit rings this first, then connects the lead"><input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98xxxxxxxx" /></Field>
        <button className="btn-secondary" disabled={savePhone.isPending}>Save phone</button>
      </form>
      <form className="card space-y-4 p-5" onSubmit={(e) => { e.preventDefault(); changePw.mutate(); }}>
        <h3 className="font-semibold">Change password</h3>
        <Field label="Current password"><input className="input" type="password" required value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
        <Field label="New password (min 8 chars)"><input className="input" type="password" minLength={8} required value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
        <button className="btn-secondary" disabled={changePw.isPending}>Update password</button>
      </form>
    </div>
  );
}

function Team() {
  const qc = useQueryClient();
  const { user: me, can } = useAuth();
  const { data: users, isLoading } = useUsers();
  const [modal, setModal] = useState<{ open: boolean; user?: User }>({ open: false });
  const [f, setF] = useState({ name: '', email: '', password: '', role: 'AGENT' });
  useEffect(() => { if (modal.open) setF({ name: modal.user?.name ?? '', email: modal.user?.email ?? '', password: '', role: modal.user?.role ?? 'AGENT' }); }, [modal]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['users'] });
  const save = useMutation({
    mutationFn: () => modal.user ? patch(`/users/${modal.user.id}`, { name: f.name, role: f.role, ...(f.password ? { password: f.password } : {}) }) : post('/users', f),
    onSuccess: () => { refresh(); toast.success('User saved'); setModal({ open: false }); },
  });
  const upd = useMutation({ mutationFn: ({ id, body }: { id: string; body: any }) => patch(`/users/${id}`, body), onSuccess: refresh });
  if (isLoading) return <PageLoader />;
  const admin = can('ADMIN');
  return (
    <div className="card overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3"><h3 className="font-semibold">Team members</h3>{admin && <button className="btn-primary btn-sm" onClick={() => setModal({ open: true })}><Plus size={14} /> Invite user</button>}</div>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="bg-slate-50"><tr><th className="th">User</th><th className="th">Role</th><th className="th">Leads</th><th className="th">Round-robin</th><th className="th">Active</th><th className="th" /></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {users?.map((u) => (
              <tr key={u.id} className={clsx(!u.active && 'opacity-50')}>
                <td className="td"><div className="flex items-center gap-2.5"><Avatar name={u.name} size={32} /><div><p className="font-medium">{u.name}{u.id === me!.id && <span className="ml-1 text-xs text-slate-400">(you)</span>}</p><p className="text-xs text-slate-500">{u.email}</p></div></div></td>
                <td className="td"><Badge className={u.role === 'ADMIN' ? '!bg-indigo-50 !text-indigo-700' : u.role === 'MANAGER' ? '!bg-sky-50 !text-sky-700' : ''}>{u.role.toLowerCase()}</Badge></td>
                <td className="td tabular-nums">{u._count?.leads ?? 0}</td>
                <td className="td">{admin ? <Toggle checked={!!u.inRoundRobin} onChange={(v) => upd.mutate({ id: u.id, body: { inRoundRobin: v } })} /> : u.inRoundRobin ? 'Yes' : 'No'}</td>
                <td className="td">{admin && u.id !== me!.id ? <Toggle checked={!!u.active} onChange={(v) => upd.mutate({ id: u.id, body: { active: v } })} /> : u.active ? 'Yes' : 'No'}</td>
                <td className="td text-right">{admin && <button className="btn-ghost p-1.5" onClick={() => setModal({ open: true, user: u })}><Pencil size={14} /></button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Modal open={modal.open} onClose={() => setModal({ open: false })} title={modal.user ? 'Edit user' : 'Invite user'}
        footer={<><button className="btn-secondary" onClick={() => setModal({ open: false })}>Cancel</button><button className="btn-primary" form="user-form" disabled={save.isPending}>Save</button></>}>
        <form id="user-form" className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <Field label="Full name"><input className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Email"><input className="input" type="email" required disabled={!!modal.user} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label={modal.user ? 'Reset password (leave blank to keep)' : 'Temporary password (min 8)'}><input className="input" type="text" minLength={8} required={!modal.user} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
          <Field label="Role"><select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="AGENT">Agent — sees own leads only</option><option value="MANAGER">Manager — sees all leads, manages config</option><option value="ADMIN">Admin — full access incl. users & API</option></select></Field>
        </form>
      </Modal>
    </div>
  );
}

function Pipeline() {
  const qc = useQueryClient();
  const { data: stages } = useStages();
  const [modal, setModal] = useState<{ open: boolean; stage?: Stage }>({ open: false });
  const [f, setF] = useState({ name: '', color: '#6366f1', type: 'OPEN' });
  useEffect(() => { if (modal.open) setF({ name: modal.stage?.name ?? '', color: modal.stage?.color ?? '#6366f1', type: modal.stage?.type ?? 'OPEN' }); }, [modal]);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['stages'] }); qc.invalidateQueries({ queryKey: ['leads'] }); };
  const save = useMutation({ mutationFn: () => modal.stage ? patch(`/stages/${modal.stage.id}`, f) : post('/stages', f), onSuccess: () => { refresh(); setModal({ open: false }); toast.success('Stage saved'); } });
  const remove = useMutation({ mutationFn: (id: string) => del(`/stages/${id}`), onSuccess: refresh });
  const reorder = useMutation({ mutationFn: (ids: string[]) => put('/stages/reorder', { ids }), onSuccess: refresh });
  const move = (i: number, d: number) => { const ids = stages!.map((s) => s.id); [ids[i], ids[i + d]] = [ids[i + d], ids[i]]; reorder.mutate(ids); };
  return (
    <div className="card max-w-2xl">
      <div className="flex items-center justify-between px-4 py-3"><div><h3 className="font-semibold">Pipeline stages</h3><p className="text-xs text-slate-500">Won/Lost stages count towards conversion metrics.</p></div><button className="btn-primary btn-sm" onClick={() => setModal({ open: true })}><Plus size={14} /> Add stage</button></div>
      <div className="divide-y divide-slate-100 border-t border-slate-100">
        {stages?.map((s, i) => (
          <div key={s.id} className="flex items-center gap-3 px-4 py-2.5">
            <div className="flex flex-col"><button disabled={i === 0} onClick={() => move(i, -1)} className="text-slate-400 disabled:opacity-30"><ArrowUp size={13} /></button><button disabled={i === stages.length - 1} onClick={() => move(i, 1)} className="text-slate-400 disabled:opacity-30"><ArrowDown size={13} /></button></div>
            <span className="h-3 w-3 rounded-full" style={{ background: s.color }} />
            <span className="flex-1 text-sm font-medium">{s.name}</span>
            {s.type !== 'OPEN' && <Badge className={s.type === 'WON' ? '!bg-emerald-50 !text-emerald-700' : '!bg-rose-50 !text-rose-700'}>{s.type.toLowerCase()}</Badge>}
            <span className="w-16 text-right text-xs text-slate-500">{s._count?.leads ?? 0} leads</span>
            <button className="btn-ghost p-1.5" onClick={() => setModal({ open: true, stage: s })}><Pencil size={14} /></button>
            <button className="btn-ghost p-1.5 hover:text-red-600" onClick={() => confirm(`Delete stage “${s.name}”?`) && remove.mutate(s.id)}><Trash2 size={14} /></button>
          </div>
        ))}
      </div>
      <Modal open={modal.open} onClose={() => setModal({ open: false })} size="sm" title={modal.stage ? 'Edit stage' : 'New stage'}
        footer={<><button className="btn-secondary" onClick={() => setModal({ open: false })}>Cancel</button><button className="btn-primary" disabled={!f.name} onClick={() => save.mutate()}>Save</button></>}>
        <div className="space-y-3">
          <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
          <Field label="Type"><select className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="OPEN">Open</option><option value="WON">Won (closed)</option><option value="LOST">Lost (closed)</option></select></Field>
          <Field label="Color"><input type="color" className="h-9 w-full cursor-pointer rounded-lg" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} /></Field>
        </div>
      </Modal>
    </div>
  );
}

const SCORE_FIELDS: Record<string, string> = { email: 'Email', phone: 'Phone', company: 'Company', jobTitle: 'Job title', source: 'Source', city: 'City', country: 'Country', value: 'Deal value', tags: 'Tags', 'activity:CALL': '# Calls', 'activity:EMAIL': '# Emails', 'activity:MEETING': '# Meetings', 'activity:FORM': '# Form submissions', 'activity:WHATSAPP': '# WhatsApp' };
const SCORE_OPS: Record<string, string> = { exists: 'is filled', equals: 'equals', contains: 'contains', gte: 'at least' };

function Scoring() {
  const qc = useQueryClient();
  const { data: rules } = useScoringRules();
  const [modal, setModal] = useState<{ open: boolean; rule?: ScoringRule }>({ open: false });
  const [f, setF] = useState({ name: '', field: 'email', op: 'exists', value: '', points: 10 });
  useEffect(() => { if (modal.open) setF(modal.rule ? { name: modal.rule.name, field: modal.rule.field, op: modal.rule.op, value: modal.rule.value, points: modal.rule.points } : { name: '', field: 'email', op: 'exists', value: '', points: 10 }); }, [modal]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['scoring-rules'] });
  const save = useMutation({ mutationFn: () => modal.rule ? patch(`/scoring-rules/${modal.rule.id}`, f) : post('/scoring-rules', f), onSuccess: () => { refresh(); setModal({ open: false }); } });
  const upd = useMutation({ mutationFn: ({ id, body }: { id: string; body: any }) => patch(`/scoring-rules/${id}`, body), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: string) => del(`/scoring-rules/${id}`), onSuccess: refresh });
  const recompute = useMutation({ mutationFn: () => post('/scoring-rules/recompute'), onSuccess: (r) => { toast.success(`Re-scored ${r.updated} leads`); qc.invalidateQueries({ queryKey: ['leads'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); } });
  const isActivity = f.field.startsWith('activity:');
  const max = rules?.filter((r) => r.active).reduce((a, r) => a + Math.max(0, r.points), 0) ?? 0;
  return (
    <div className="card max-w-3xl">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div><h3 className="font-semibold">Lead scoring rules</h3><p className="text-xs text-slate-500">Score = sum of matching rules, capped 0–100. Max possible now: {max}. Hot ≥ 60, Warm ≥ 30.</p></div>
        <div className="flex gap-2"><button className="btn-secondary btn-sm" onClick={() => recompute.mutate()} disabled={recompute.isPending}><RefreshCw size={14} className={recompute.isPending ? 'animate-spin' : ''} /> Re-score all</button><button className="btn-primary btn-sm" onClick={() => setModal({ open: true })}><Plus size={14} /> Add rule</button></div>
      </div>
      <div className="divide-y divide-slate-100 border-t border-slate-100">
        {rules?.map((r) => (
          <div key={r.id} className={clsx('flex items-center gap-3 px-4 py-2.5', !r.active && 'opacity-50')}>
            <span className={clsx('w-12 rounded-md py-0.5 text-center text-xs font-bold tabular-nums', r.points >= 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700')}>{r.points > 0 ? '+' : ''}{r.points}</span>
            <div className="flex-1"><p className="text-sm font-medium">{r.name}</p><p className="text-xs text-slate-500">{SCORE_FIELDS[r.field] ?? r.field} {r.field.startsWith('activity:') ? `≥ ${r.value || 1}` : `${SCORE_OPS[r.op]} ${r.op !== 'exists' ? `“${r.value}”` : ''}`}</p></div>
            <Toggle checked={r.active} onChange={(v) => upd.mutate({ id: r.id, body: { active: v } })} />
            <button className="btn-ghost p-1.5" onClick={() => setModal({ open: true, rule: r })}><Pencil size={14} /></button>
            <button className="btn-ghost p-1.5 hover:text-red-600" onClick={() => remove.mutate(r.id)}><Trash2 size={14} /></button>
          </div>
        ))}
      </div>
      <Modal open={modal.open} onClose={() => setModal({ open: false })} title={modal.rule ? 'Edit rule' : 'New scoring rule'}
        footer={<><button className="btn-secondary" onClick={() => setModal({ open: false })}>Cancel</button><button className="btn-primary" disabled={!f.name} onClick={() => save.mutate()}>Save</button></>}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Rule name" className="col-span-2"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Decision maker" autoFocus /></Field>
          <Field label="Field"><select className="input" value={f.field} onChange={(e) => setF({ ...f, field: e.target.value, op: e.target.value.startsWith('activity:') ? 'gte' : f.op })}>{Object.entries(SCORE_FIELDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Condition"><select className="input" disabled={isActivity} value={isActivity ? 'gte' : f.op} onChange={(e) => setF({ ...f, op: e.target.value })}>{Object.entries(SCORE_OPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          {f.op !== 'exists' && <Field label={isActivity ? 'Minimum count' : 'Value'}><input className="input" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} /></Field>}
          <Field label="Points (negative allowed)"><input className="input" type="number" value={f.points} onChange={(e) => setF({ ...f, points: Number(e.target.value) })} /></Field>
        </div>
      </Modal>
    </div>
  );
}

function Templates() {
  const qc = useQueryClient();
  const { data: templates } = useTemplates();
  const [modal, setModal] = useState<{ open: boolean; tpl?: Template }>({ open: false });
  const [f, setF] = useState({ name: '', subject: '', body: '' });
  useEffect(() => { if (modal.open) setF({ name: modal.tpl?.name ?? '', subject: modal.tpl?.subject ?? '', body: modal.tpl?.body ?? 'Hi {{firstName}},\n\n\n\nBest,\n{{ownerName}}' }); }, [modal]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['templates'] });
  const save = useMutation({ mutationFn: () => modal.tpl ? patch(`/templates/${modal.tpl.id}`, f) : post('/templates', f), onSuccess: () => { refresh(); setModal({ open: false }); toast.success('Template saved'); } });
  const remove = useMutation({ mutationFn: (id: string) => del(`/templates/${id}`), onSuccess: refresh });
  return (
    <div className="max-w-3xl space-y-3">
      <div className="flex justify-end"><button className="btn-primary btn-sm" onClick={() => setModal({ open: true })}><Plus size={14} /> New template</button></div>
      {templates?.map((t) => (
        <div key={t.id} className="card p-4">
          <div className="flex items-start gap-2"><div className="flex-1"><p className="font-semibold">{t.name}</p><p className="text-sm text-slate-600">{t.subject}</p></div>
            <button className="btn-ghost p-1.5" onClick={() => setModal({ open: true, tpl: t })}><Pencil size={14} /></button>
            <button className="btn-ghost p-1.5 hover:text-red-600" onClick={() => confirm('Delete template?') && remove.mutate(t.id)}><Trash2 size={14} /></button></div>
          <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-sm text-slate-500">{t.body}</p>
        </div>
      ))}
      <Modal open={modal.open} onClose={() => setModal({ open: false })} size="lg" title={modal.tpl ? 'Edit template' : 'New template'}
        footer={<><button className="btn-secondary" onClick={() => setModal({ open: false })}>Cancel</button><button className="btn-primary" disabled={!f.name || !f.subject || !f.body} onClick={() => save.mutate()}>Save</button></>}>
        <div className="space-y-3">
          <Field label="Template name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Subject"><input className="input" value={f.subject} onChange={(e) => setF({ ...f, subject: e.target.value })} /></Field>
          <Field label="Body"><textarea className="input font-mono text-[13px]" rows={10} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
          <p className="text-xs text-slate-500">Variables: {['firstName', 'lastName', 'company', 'jobTitle', 'city', 'email', 'phone', 'ownerName'].map((v) => <code key={v} className="mr-1 rounded bg-slate-100 px-1">{`{{${v}}}`}</code>)}</p>
        </div>
      </Modal>
    </div>
  );
}

function CustomFields() {
  const qc = useQueryClient();
  const { data: fields } = useCustomFields();
  const [modal, setModal] = useState<{ open: boolean; field?: CustomField }>({ open: false });
  const [f, setF] = useState({ label: '', type: 'text', options: '', required: false, showInList: false });
  useEffect(() => { if (modal.open) setF({ label: modal.field?.label ?? '', type: modal.field?.type ?? 'text', options: modal.field?.options.join(', ') ?? '', required: modal.field?.required ?? false, showInList: modal.field?.showInList ?? false }); }, [modal]);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['custom-fields'] }); qc.invalidateQueries({ queryKey: ['leads'] }); };
  const save = useMutation({
    mutationFn: () => { const body = { ...f, options: f.options.split(',').map((o) => o.trim()).filter(Boolean) }; return modal.field ? patch(`/custom-fields/${modal.field.id}`, body) : post('/custom-fields', body); },
    onSuccess: () => { refresh(); setModal({ open: false }); toast.success('Field saved'); },
  });
  const remove = useMutation({ mutationFn: (id: string) => del(`/custom-fields/${id}`), onSuccess: refresh });
  return (
    <div className="card max-w-3xl">
      <div className="flex items-center justify-between px-4 py-3"><div><h3 className="font-semibold">Custom lead fields</h3><p className="text-xs text-slate-500">Capture anything: course, budget, property type, visa status… Usable in forms, import, API, automations, scoring and templates (<code>{'{{custom.key}}'}</code>).</p></div><button className="btn-primary btn-sm" onClick={() => setModal({ open: true })}><Plus size={14} /> Add field</button></div>
      <div className="divide-y divide-slate-100 border-t border-slate-100">
        {!fields?.length && <p className="px-4 py-8 text-center text-sm text-slate-400">No custom fields yet</p>}
        {fields?.map((x) => (
          <div key={x.id} className="flex items-center gap-3 px-4 py-2.5">
            <div className="flex-1"><p className="text-sm font-medium">{x.label}{x.required && <span className="text-rose-500"> *</span>}</p><p className="text-xs text-slate-500"><code>custom.{x.key}</code> · {x.type}{x.options.length ? ` · ${x.options.join(', ')}` : ''}</p></div>
            {x.showInList && <Badge>in list</Badge>}
            <button className="btn-ghost p-1.5" onClick={() => setModal({ open: true, field: x })}><Pencil size={14} /></button>
            <button className="btn-ghost p-1.5 hover:text-red-600" onClick={() => confirm(`Delete “${x.label}”? Existing values stay hidden.`) && remove.mutate(x.id)}><Trash2 size={14} /></button>
          </div>
        ))}
      </div>
      <Modal open={modal.open} onClose={() => setModal({ open: false })} title={modal.field ? 'Edit field' : 'New custom field'}
        footer={<><button className="btn-secondary" onClick={() => setModal({ open: false })}>Cancel</button><button className="btn-primary" disabled={!f.label || save.isPending} onClick={() => save.mutate()}>Save</button></>}>
        <div className="space-y-3">
          <Field label="Label"><input className="input" value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} placeholder="Course interested" autoFocus /></Field>
          <Field label="Type"><select className="input" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>{['text', 'textarea', 'number', 'date', 'select', 'checkbox'].map((t) => <option key={t}>{t}</option>)}</select></Field>
          {f.type === 'select' && <Field label="Options (comma separated)"><input className="input" value={f.options} onChange={(e) => setF({ ...f, options: e.target.value })} placeholder="MBA, BBA, B.Tech" /></Field>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.required} onChange={(e) => setF({ ...f, required: e.target.checked })} /> Required in lead form</label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.showInList} onChange={(e) => setF({ ...f, showInList: e.target.checked })} /> Show as a column in the leads list</label>
        </div>
      </Modal>
    </div>
  );
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function SlaSettings() {
  const qc = useQueryClient();
  const { can, hasFeature } = useAuth();
  const { data: s } = useSettings();
  const [f, setF] = useState({ slaEnabled: 'true', slaFirstResponseMinutes: '30', slaEscalation: 'notify', slaBusinessHours: 'false', slaDayStart: '9', slaDayEnd: '19', slaWorkDays: '1,2,3,4,5,6' });
  useEffect(() => { if (s) setF((cur) => Object.fromEntries(Object.keys(cur).map((k) => [k, s[k] ?? (cur as any)[k]])) as typeof cur); }, [s]);
  const save = useMutation({ mutationFn: () => patch('/settings', f), onSuccess: () => { qc.invalidateQueries({ queryKey: ['settings'] }); toast.success('SLA settings saved'); } });
  const admin = can('ADMIN');
  const days = f.slaWorkDays.split(',').filter(Boolean).map(Number);
  const toggleDay = (d: number) => { const next = days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort(); if (next.length) setF({ ...f, slaWorkDays: next.join(',') }); };
  const hours = Array.from({ length: 24 }, (_, h) => h);
  const hourLabel = (h: number) => `${h % 12 || 12}:00 ${h < 12 ? 'AM' : 'PM'}`;
  return (
    <div className="max-w-2xl space-y-4">
      {!hasFeature('sla') && <UpgradeNote feature="SLA timers" />}
      <div className="card space-y-4 p-5">
        <div className="flex items-center justify-between">
          <div><h3 className="font-semibold">First-response SLA</h3><p className="text-sm text-slate-500">Every new lead gets a countdown. A call, email, meeting, WhatsApp or SMS from a rep stops the clock.</p></div>
          <Toggle checked={f.slaEnabled === 'true'} onChange={(v) => setF({ ...f, slaEnabled: String(v) })} />
        </div>
        <div className={clsx('space-y-4', f.slaEnabled !== 'true' && 'pointer-events-none opacity-50')}>
          <Field label="Respond to new leads within (minutes)">
            <div className="flex flex-wrap gap-2">
              {['5', '15', '30', '60', '240', '1440'].map((m) => <button key={m} type="button" onClick={() => setF({ ...f, slaFirstResponseMinutes: m })} className={clsx('btn-sm btn', f.slaFirstResponseMinutes === m ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200')}>{Number(m) >= 60 ? `${Number(m) / 60}h` : `${m}m`}</button>)}
              <input className="input w-24" type="number" min={1} value={f.slaFirstResponseMinutes} onChange={(e) => setF({ ...f, slaFirstResponseMinutes: String(Math.max(1, Number(e.target.value) || 1)) })} />
            </div>
          </Field>
          <Field label="When the SLA is breached">
            <div className="space-y-2">
              <label className="flex items-start gap-2 text-sm"><input type="radio" className="mt-1" checked={f.slaEscalation === 'notify'} onChange={() => setF({ ...f, slaEscalation: 'notify' })} /><span><b>Notify</b> the owner and all managers</span></label>
              <label className={clsx('flex items-start gap-2 text-sm', !hasFeature('slaEscalation') && 'opacity-60')}>
                <input type="radio" className="mt-1" disabled={!hasFeature('slaEscalation')} checked={f.slaEscalation === 'reassign'} onChange={() => setF({ ...f, slaEscalation: 'reassign' })} />
                <span><b>Notify and reassign</b> the lead to the next rep in the round-robin{!hasFeature('slaEscalation') && <span className="ml-1 inline-flex items-center gap-1 text-xs text-amber-700"><Lock size={11} /> Enterprise</span>}</span>
              </label>
            </div>
          </Field>
          <div className="rounded-lg bg-slate-50 p-3">
            <div className="flex items-center justify-between">
              <div><p className="text-sm font-medium">Count business hours only</p><p className="text-xs text-slate-500">A lead that arrives at 11 PM is due the next working morning.</p></div>
              <Toggle checked={f.slaBusinessHours === 'true'} onChange={(v) => setF({ ...f, slaBusinessHours: String(v) })} />
            </div>
            {f.slaBusinessHours === 'true' && (
              <div className="mt-3 space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Day starts"><select className="input" value={f.slaDayStart} onChange={(e) => setF({ ...f, slaDayStart: e.target.value })}>{hours.map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}</select></Field>
                  <Field label="Day ends"><select className="input" value={f.slaDayEnd} onChange={(e) => setF({ ...f, slaDayEnd: e.target.value })}>{hours.filter((h) => h > Number(f.slaDayStart)).map((h) => <option key={h} value={h}>{hourLabel(h)}</option>)}</select></Field>
                </div>
                <div className="flex flex-wrap gap-1.5">{DAYS.map((d, i) => <button key={d} type="button" onClick={() => toggleDay(i)} className={clsx('rounded-md px-2.5 py-1 text-xs font-medium', days.includes(i) ? 'bg-brand-600 text-white' : 'bg-white text-slate-500 ring-1 ring-slate-200')}>{d}</button>)}</div>
              </div>
            )}
          </div>
        </div>
        {admin ? <button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>Save</button> : <p className="text-xs text-slate-500">Only admins can change SLA settings.</p>}
        <p className="text-xs text-slate-500">Changes apply to leads created from now on. The owner gets a heads-up 5 minutes before the deadline (or with a quarter of the window left, if the window is under 20 minutes).</p>
      </div>
    </div>
  );
}

export default function SettingsPage() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'general';
  const tabs: { id: Tab; label: string }[] = [
    { id: 'general', label: 'General' },
    { id: 'email', label: 'Email accounts' },
    { id: 'team', label: 'Team' },
    ...(can('ADMIN', 'MANAGER') ? [{ id: 'pipeline' as Tab, label: 'Pipeline' }, { id: 'fields' as Tab, label: 'Custom fields' }, { id: 'scoring' as Tab, label: 'Lead scoring' }, { id: 'templates' as Tab, label: 'Email templates' }, { id: 'sla' as Tab, label: 'Response SLA' }] : []),

  ];
  return (
    <>
      <PageHeader title="Settings" />
      <Tabs value={tab} onChange={(t) => setParams({ tab: t })} tabs={tabs} />
      <div className="mt-5">
        {tab === 'general' && <General />}
        {tab === 'email' && <EmailAccounts />}
        {tab === 'team' && <Team />}
        {tab === 'pipeline' && <Pipeline />}
        {tab === 'scoring' && <Scoring />}
        {tab === 'templates' && <Templates />}
        {tab === 'fields' && <CustomFields />}
        {tab === 'sla' && <SlaSettings />}
      </div>
    </>
  );
}
