// Shared bulk-message editor: Email (from a connected mailbox, template or custom) or WhatsApp (template or text).
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { AlertTriangle, Lock, Mail, MessageCircle } from 'lucide-react';
import { get } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useMailboxes, useTemplates } from '../lib/hooks';
import { Field } from './ui';

export interface MessageDraft {
  channel: 'EMAIL' | 'WHATSAPP';
  mailboxId: string; emailMode: 'template' | 'custom'; templateId: string; subject: string; body: string;
  waMode: 'template' | 'text'; waName: string; waLanguage: string; waParams: string; waText: string;
}
export const emptyDraft = (channel: MessageDraft['channel'] = 'EMAIL'): MessageDraft => ({
  channel, mailboxId: '', emailMode: 'custom', templateId: '', subject: '', body: '', waMode: 'template', waName: '', waLanguage: 'en', waParams: '', waText: '',
});

/** Converts the draft into the API's campaign content fields. */
export function draftPayload(d: MessageDraft) {
  return d.channel === 'EMAIL'
    ? { channel: d.channel, mailboxId: d.mailboxId || null, ...(d.emailMode === 'template' ? { templateId: d.templateId, subject: null, body: null } : { templateId: null, subject: d.subject, body: d.body }), waTemplate: null }
    : { channel: d.channel, templateId: null, waTemplate: d.waMode === 'template' ? { name: d.waName, language: d.waLanguage, params: d.waParams.split('|').map((x) => x.trim()).filter(Boolean) } : { text: d.waText } };
}
export const draftValid = (d: MessageDraft) => (d.channel === 'EMAIL' ? (d.emailMode === 'template' ? !!d.templateId : !!(d.subject.trim() && d.body.trim())) : d.waMode === 'template' ? !!d.waName : !!d.waText.trim());

export default function MessageComposer({ draft, onChange, open = true }: { draft: MessageDraft; onChange: (d: MessageDraft) => void; open?: boolean }) {
  const { hasFeature } = useAuth();
  const { data: templates } = useTemplates();
  const { data: mb } = useMailboxes();
  const { data: waTemplates } = useQuery({ queryKey: ['wa-templates'], queryFn: () => get<{ name: string; language: string; body: string }[]>('/whatsapp/templates'), retry: false, enabled: open && draft.channel === 'WHATSAPP' });
  const set = (patch: Partial<MessageDraft>) => onChange({ ...draft, ...patch });
  const senders = (mb?.mailboxes ?? []).filter((m) => (m.mine || m.shared) && m.status !== 'paused');
  const waLocked = !hasFeature('whatsapp');

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        {(['EMAIL', 'WHATSAPP'] as const).map((c) => {
          const locked = c === 'WHATSAPP' && waLocked;
          return (
            <button key={c} type="button" disabled={locked} onClick={() => set({ channel: c })}
              className={clsx('flex items-center gap-2.5 rounded-xl p-3 text-left ring-1 transition disabled:opacity-50', draft.channel === c ? 'bg-brand-50 ring-2 ring-brand-500' : 'ring-slate-200 hover:ring-slate-300')}>
              {c === 'EMAIL' ? <Mail className="text-sky-600" size={20} /> : <MessageCircle className="text-green-600" size={20} />}
              <div className="min-w-0"><p className="flex items-center gap-1 text-sm font-semibold">{c === 'EMAIL' ? 'Email' : 'WhatsApp'}{locked && <Lock size={12} />}</p><p className="truncate text-xs text-slate-500">{c === 'EMAIL' ? 'From your own inbox, with open tracking' : locked ? 'Growth plan and above' : 'Templates via the Cloud API'}</p></div>
            </button>
          );
        })}
      </div>

      {draft.channel === 'EMAIL' ? (
        <div className="space-y-3">
          <Field label="Send from">
            <select className="input" value={draft.mailboxId} onChange={(e) => set({ mailboxId: e.target.value })}>
              <option value="">{senders.length ? 'Each lead’s owner (their connected inbox)' : 'Workspace default sender'}</option>
              {senders.map((m) => <option key={m.id} value={m.id}>{m.displayName ? `${m.displayName} <${m.email}>` : m.email}{m.shared ? ' · team inbox' : ''}</option>)}
            </select>
          </Field>
          {!senders.length && <p className="flex items-start gap-1.5 text-xs text-amber-700"><AlertTriangle size={13} className="mt-0.5 shrink-0" /><span>Connect your mailbox in <Link to="/settings?tab=email" className="underline">Settings → Email accounts</Link> so emails come from you and replies land back in LeadOrbit.</span></p>}
          <div className="flex gap-4 text-sm">
            <label className="flex items-center gap-1.5"><input type="radio" checked={draft.emailMode === 'custom'} onChange={() => set({ emailMode: 'custom' })} /> Write a message</label>
            <label className="flex items-center gap-1.5"><input type="radio" checked={draft.emailMode === 'template'} onChange={() => set({ emailMode: 'template' })} /> Use a template</label>
          </div>
          {draft.emailMode === 'template' ? (
            <select className="input" value={draft.templateId} onChange={(e) => set({ templateId: e.target.value })}><option value="">Choose a template…</option>{templates?.map((t) => <option key={t.id} value={t.id}>{t.name} — {t.subject}</option>)}</select>
          ) : (
            <>
              <input className="input" placeholder="Subject — e.g. {{firstName}}, your quote is ready" value={draft.subject} onChange={(e) => set({ subject: e.target.value })} />
              <textarea className="input" rows={7} placeholder={'Hi {{firstName}},\n\n…\n\nThanks,\n{{ownerName}}'} value={draft.body} onChange={(e) => set({ body: e.target.value })} />
            </>
          )}
          <p className="text-xs text-slate-500">Variables: <code>{'{{firstName}}'}</code> <code>{'{{company}}'}</code> <code>{'{{ownerName}}'}</code> <code>{'{{custom.key}}'}</code>. An unsubscribe link is added automatically, and unsubscribed leads are skipped.</p>
        </div>
      ) : (
        <div className="space-y-2 rounded-xl bg-slate-50 p-3">
          <div className="flex flex-wrap gap-4 text-sm"><label className="flex items-center gap-1.5"><input type="radio" checked={draft.waMode === 'template'} onChange={() => set({ waMode: 'template' })} /> Approved template (recommended)</label><label className="flex items-center gap-1.5"><input type="radio" checked={draft.waMode === 'text'} onChange={() => set({ waMode: 'text' })} /> Free text (24h window only)</label></div>
          {draft.waMode === 'template' ? <>
            {waTemplates?.length ? (
              <select className="input" value={draft.waName} onChange={(e) => { const t = waTemplates.find((x) => x.name === e.target.value); set({ waName: e.target.value, waLanguage: t?.language ?? 'en' }); }}><option value="">Choose template…</option>{waTemplates.map((t) => <option key={t.name + t.language} value={t.name}>{t.name} ({t.language}) — {t.body.slice(0, 40)}</option>)}</select>
            ) : <div className="grid grid-cols-3 gap-2"><input className="input col-span-2" placeholder="Template name (e.g. hello_world)" value={draft.waName} onChange={(e) => set({ waName: e.target.value })} /><input className="input" placeholder="Language" value={draft.waLanguage} onChange={(e) => set({ waLanguage: e.target.value })} /></div>}
            <input className="input" placeholder="Variables separated by | — e.g. {{firstName}} | 20% off" value={draft.waParams} onChange={(e) => set({ waParams: e.target.value })} />
          </> : <textarea className="input" rows={4} placeholder="Hi {{firstName}}, …" value={draft.waText} onChange={(e) => set({ waText: e.target.value })} />}
          <p className="text-xs text-slate-500">Leads who replied STOP are skipped automatically.</p>
        </div>
      )}
    </div>
  );
}
