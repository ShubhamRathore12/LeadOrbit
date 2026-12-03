import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { AlertTriangle } from 'lucide-react';
import { ApiError, get, patch, post, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useCustomFields, useStages, useUsers } from '../lib/hooks';
import { CustomFieldInput } from './CustomFieldInput';
import { Field, Modal } from './ui';
import type { Lead } from '../lib/types';

const SOURCES = ['Manual', 'Website', 'Google Ads', 'Facebook Ads', 'LinkedIn', 'Referral', 'Walk-in', 'Webinar', 'Cold Call', 'Event', 'Partner'];
const empty = { firstName: '', lastName: '', email: '', phone: '', company: '', jobTitle: '', city: '', country: '', website: '', source: 'Manual', campaign: '', value: '', tags: '', stageId: '', ownerId: '' };

export default function LeadFormModal({ open, onClose, lead }: { open: boolean; onClose: () => void; lead?: Lead }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { data: stages } = useStages();
  const { data: users } = useUsers();
  const { data: customFields } = useCustomFields();
  const [custom, setCustom] = useState<Record<string, any>>({});
  const [f, setF] = useState<Record<string, string>>(empty);
  const [dup, setDup] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setDup(null);
    setCustom(lead?.custom ?? {});
    setF(lead ? Object.fromEntries(Object.keys(empty).map((k) => [k, k === 'tags' ? lead.tags.join(', ') : String((lead as any)[k] ?? '')])) : empty);
  }, [open, lead]);

  // Live duplicate detection
  useEffect(() => {
    if (!open || (!f.email && !f.phone)) return setDup(null);
    const t = setTimeout(() => {
      get(`/leads/check-duplicate${qs({ email: f.email, phone: f.phone, excludeId: lead?.id })}`).then((r) => setDup(r.duplicate)).catch(() => {});
    }, 400);
    return () => clearTimeout(t);
  }, [f.email, f.phone, open, lead?.id]);

  const save = useMutation({
    mutationFn: async () => {
      const body: Record<string, any> = { ...f, custom: Object.fromEntries((customFields ?? []).map((cf) => [cf.key, custom[cf.key] ?? ''])), tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean), value: Number(f.value) || 0 };
      if (!body.stageId) delete body.stageId;
      if (!can('ADMIN', 'MANAGER')) delete body.ownerId;
      else body.ownerId = body.ownerId || null;
      return lead ? patch<Lead>(`/leads/${lead.id}`, body) : post<Lead>('/leads', body);
    },
    onSuccess: (l) => {
      qc.invalidateQueries({ queryKey: ['leads'] });
      qc.invalidateQueries({ queryKey: ['lead', l.id] });
      qc.invalidateQueries({ queryKey: ['activities', l.id] });
      toast.success(lead ? 'Lead updated' : 'Lead created');
      onClose();
      if (!lead) nav(`/leads/${l.id}`);
    },
    onError: (e) => { if (e instanceof ApiError && e.details?.duplicateId) setDup({ id: e.details.duplicateId, name: 'existing lead' }); },
  });

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF((p) => ({ ...p, [k]: e.target.value }));
  const inp = (k: string, label: string, type = 'text', props: any = {}) => <Field label={label}><input className="input" type={type} value={f[k]} onChange={set(k)} {...props} /></Field>;

  return (
    <Modal open={open} onClose={onClose} size="lg" title={lead ? 'Edit lead' : 'New lead'}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" form="lead-form" disabled={save.isPending}>{save.isPending ? 'Saving…' : lead ? 'Save changes' : 'Create lead'}</button></>}>
      <form id="lead-form" onSubmit={(e) => { e.preventDefault(); save.mutate(); }} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {dup && (
          <div className="flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 ring-1 ring-amber-200 sm:col-span-2">
            <AlertTriangle size={16} /> Possible duplicate of <button type="button" className="font-semibold underline" onClick={() => { onClose(); nav(`/leads/${dup.id}`); }}>{dup.name}</button> (same email or phone)
          </div>
        )}
        {inp('firstName', 'First name *', 'text', { required: true, autoFocus: true })}
        {inp('lastName', 'Last name')}
        {inp('email', 'Email', 'email')}
        {inp('phone', 'Phone', 'tel')}
        {inp('company', 'Company')}
        {inp('jobTitle', 'Job title')}
        {inp('city', 'City')}
        {inp('country', 'Country')}
        <Field label="Source"><select className="input" value={f.source} onChange={set('source')}>{Array.from(new Set([...SOURCES, f.source])).map((s) => <option key={s}>{s}</option>)}</select></Field>
        {inp('campaign', 'Campaign')}
        {inp('value', 'Deal value', 'number', { min: 0 })}
        {inp('website', 'Website')}
        <Field label="Stage"><select className="input" value={f.stageId} onChange={set('stageId')}><option value="">{lead ? '' : 'First stage (default)'}</option>{stages?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        {can('ADMIN', 'MANAGER') && (
          <Field label="Owner"><select className="input" value={f.ownerId} onChange={set('ownerId')}><option value="">{lead ? 'Unassigned' : 'Auto-assign (round robin)'}</option>{users?.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        )}
        {customFields?.map((cf) => (
          <Field key={cf.id} label={`${cf.label}${cf.required ? ' *' : ''}`} className={cf.type === 'textarea' ? 'sm:col-span-2' : ''}>
            <CustomFieldInput field={cf} value={custom[cf.key]} onChange={(v) => setCustom((c) => ({ ...c, [cf.key]: v }))} />
          </Field>
        ))}
        <Field label="Tags (comma separated)" className="sm:col-span-2"><input className="input" value={f.tags} onChange={set('tags')} placeholder="Enterprise, Hot" /></Field>
      </form>
    </Modal>
  );
}
