import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Code2, Copy, ExternalLink, FileInput, Pencil, Plus, Trash2, X } from 'lucide-react';
import { del, patch, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useCustomFields, useForms } from '../lib/hooks';
import { Badge, Empty, Field, Modal, PageHeader, PageLoader, Toggle } from '../components/ui';
import type { FormField, LeadForm } from '../lib/types';

const STANDARD: FormField[] = [
  { name: 'firstName', label: 'First name', type: 'text', required: true },
  { name: 'lastName', label: 'Last name', type: 'text', required: false },
  { name: 'email', label: 'Email', type: 'email', required: true },
  { name: 'phone', label: 'Phone', type: 'tel', required: false },
  { name: 'company', label: 'Company', type: 'text', required: false },
  { name: 'jobTitle', label: 'Job title', type: 'text', required: false },
  { name: 'city', label: 'City', type: 'text', required: false },
  { name: 'country', label: 'Country', type: 'text', required: false },
  { name: 'website', label: 'Website', type: 'text', required: false },
];

const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast.success('Copied to clipboard'));

function FormEditor({ open, onClose, form }: { open: boolean; onClose: () => void; form?: LeadForm }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', title: '', description: '', source: 'Website' });
  const [fields, setFields] = useState<FormField[]>([]);
  useEffect(() => {
    if (!open) return;
    setF({ name: form?.name ?? '', title: form?.title ?? 'Get in touch', description: form?.description ?? '', source: form?.source ?? 'Website' });
    setFields(form?.fields ?? STANDARD.filter((s) => ['firstName', 'lastName', 'email', 'phone'].includes(s.name)));
  }, [open, form]);
  const save = useMutation({
    mutationFn: () => { const body = { ...f, fields }; return form ? patch(`/forms/${form.id}`, body) : post('/forms', body); },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['forms'] }); toast.success('Form saved'); onClose(); },
  });
  const { data: customFields } = useCustomFields();
  const available: FormField[] = [...STANDARD, ...(customFields ?? []).map((cf) => ({ name: `custom.${cf.key}`, label: cf.label, type: cf.type === 'number' ? 'number' : cf.type === 'textarea' ? 'textarea' : 'text', required: false }))];
  const unused = available.filter((s) => !fields.some((x) => x.name === s.name));
  const upd = (i: number, p: Partial<FormField>) => setFields(fields.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const moveField = (i: number, d: number) => { const n = [...fields]; [n[i], n[i + d]] = [n[i + d], n[i]]; setFields(n); };
  const hasName = fields.some((x) => x.name === 'firstName');
  const hasContact = fields.some((x) => x.name === 'email' || x.name === 'phone');

  return (
    <Modal open={open} onClose={onClose} size="lg" title={form ? 'Edit form' : 'New capture form'}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!f.name || !hasName || !hasContact || save.isPending} onClick={() => save.mutate()}>Save form</button></>}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Internal name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Diwali landing page" autoFocus /></Field>
          <Field label="Lead source"><input className="input" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value })} /></Field>
          <Field label="Headline" className="col-span-2"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
          <Field label="Description" className="col-span-2"><input className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        </div>
        <div>
          <p className="label">Fields</p>
          <div className="divide-y divide-slate-100 rounded-lg ring-1 ring-slate-200">
            {fields.map((fl, i) => (
              <div key={fl.name} className="flex items-center gap-2 px-3 py-2">
                <div className="flex flex-col"><button disabled={i === 0} onClick={() => moveField(i, -1)} className="text-slate-400 disabled:opacity-30"><ArrowUp size={12} /></button><button disabled={i === fields.length - 1} onClick={() => moveField(i, 1)} className="text-slate-400 disabled:opacity-30"><ArrowDown size={12} /></button></div>
                <input className="input flex-1" value={fl.label} onChange={(e) => upd(i, { label: e.target.value })} />
                <code className="w-24 truncate text-xs text-slate-400">{fl.name}</code>
                {!available.some((s) => s.name === fl.name) && <select className="input w-28" value={fl.type} onChange={(e) => upd(i, { type: e.target.value })}>{['text', 'textarea', 'number', 'email', 'tel'].map((t) => <option key={t}>{t}</option>)}</select>}
                <label className="flex items-center gap-1 text-xs text-slate-600"><input type="checkbox" checked={fl.required} onChange={(e) => upd(i, { required: e.target.checked })} />Required</label>
                <button className="btn-ghost p-1" onClick={() => setFields(fields.filter((_, j) => j !== i))}><X size={14} /></button>
              </div>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {unused.map((s) => <button key={s.name} className="btn-secondary btn-sm" onClick={() => setFields([...fields, { ...s, required: false }])}><Plus size={12} />{s.label}</button>)}
            <button className="btn-secondary btn-sm" onClick={() => { const label = prompt('Custom question label (stored as a note on the lead)'); if (label) setFields([...fields, { name: label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `q${fields.length}`, label, type: 'text', required: false }]); }}><Plus size={12} />Custom question</button>
          </div>
          {(!hasName || !hasContact) && <p className="mt-2 text-xs text-amber-700">Forms need a First name field and an Email or Phone field.</p>}
        </div>
      </div>
    </Modal>
  );
}

function EmbedModal({ form, onClose }: { form: LeadForm | null; onClose: () => void }) {
  if (!form) return null;
  const url = `${location.origin}/f/${form.id}`;
  const attr = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  const iframe = `<iframe src="${url}?embed=1" style="width:100%;max-width:520px;height:640px;border:0" title="${attr(form.title)}"></iframe>`;
  const html = `<form id="lo-form">\n${form.fields.map((f) => `  <input name="${attr(f.name)}" placeholder="${attr(f.label)}"${f.required ? ' required' : ''}>`).join('\n')}\n  <button>Submit</button>\n</form>\n<script>\ndocument.getElementById('lo-form').onsubmit = async (e) => {\n  e.preventDefault();\n  const data = Object.fromEntries(new FormData(e.target));\n  data._utm = Object.fromEntries(new URLSearchParams(location.search));\n  const r = await fetch('${location.origin}/api/public/forms/${form.id}/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });\n  e.target.innerHTML = r.ok ? 'Thanks! We will be in touch.' : 'Something went wrong.';\n};\n</script>`;
  const Block = ({ title, code }: { title: string; code: string }) => (
    <div><div className="mb-1 flex items-center justify-between"><p className="label mb-0">{title}</p><button className="btn-ghost btn-sm" onClick={() => copy(code)}><Copy size={12} /> Copy</button></div>
      <pre className="max-h-48 overflow-auto rounded-lg bg-ink-950 p-3 text-xs text-ink-100">{code}</pre></div>
  );
  return (
    <Modal open onClose={onClose} size="lg" title={`Publish “${form.name}”`}>
      <div className="space-y-4">
        <Block title="Hosted link (share anywhere, append ?utm_source=…)" code={url} />
        <Block title="Embed with iframe" code={iframe} />
        <Block title="Or post from your own HTML form" code={html} />
      </div>
    </Modal>
  );
}

export default function Forms() {
  const qc = useQueryClient();
  const { can } = useAuth();
  const { data, isLoading } = useForms();
  const [editor, setEditor] = useState<{ open: boolean; form?: LeadForm }>({ open: false });
  const [embed, setEmbed] = useState<LeadForm | null>(null);
  const toggle = useMutation({ mutationFn: (f: LeadForm) => patch(`/forms/${f.id}`, { active: !f.active }), onSuccess: () => qc.invalidateQueries({ queryKey: ['forms'] }) });
  const remove = useMutation({ mutationFn: (id: string) => del(`/forms/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['forms'] }) });
  const admin = can('ADMIN', 'MANAGER');

  return (
    <>
      <PageHeader title="Lead capture" subtitle="Web forms that drop leads straight into your pipeline — with dedupe, UTM tracking and auto-routing"
        actions={admin && <button className="btn-primary" onClick={() => setEditor({ open: true })}><Plus size={16} /> New form</button>} />
      {isLoading ? <PageLoader /> : !data?.length ? (
        <div className="card"><Empty icon={<FileInput />} title="No forms yet" hint="Create a form and embed it on your website or landing pages." /></div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {data.map((f) => (
            <div key={f.id} className="card flex flex-col p-4">
              <div className="flex items-start justify-between gap-2">
                <div><p className="font-semibold">{f.name}</p><p className="text-sm text-slate-500">{f.title}</p></div>
                {admin && <Toggle checked={f.active} onChange={() => toggle.mutate(f)} label="Active" />}
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">{f.fields.map((x) => <Badge key={x.name}>{x.label}{x.required && '*'}</Badge>)}</div>
              <div className="mt-4 flex items-end justify-between">
                <div><p className="text-2xl font-semibold tabular-nums">{f.submissions}</p><p className="text-xs text-slate-500">submissions · source “{f.source}”</p></div>
              </div>
              <div className="mt-4 flex gap-1.5 border-t border-slate-100 pt-3">
                <a className="btn-secondary btn-sm" href={`/f/${f.id}`} target="_blank" rel="noreferrer"><ExternalLink size={13} /> Open</a>
                <button className="btn-secondary btn-sm" onClick={() => setEmbed(f)}><Code2 size={13} /> Embed</button>
                {admin && <><button className="btn-ghost btn-sm ml-auto" onClick={() => setEditor({ open: true, form: f })}><Pencil size={13} /></button>
                  <button className="btn-ghost btn-sm hover:text-red-600" onClick={() => confirm('Delete this form?') && remove.mutate(f.id)}><Trash2 size={13} /></button></>}
              </div>
            </div>
          ))}
        </div>
      )}
      <FormEditor open={editor.open} form={editor.form} onClose={() => setEditor({ open: false })} />
      <EmbedModal form={embed} onClose={() => setEmbed(null)} />
    </>
  );
}
