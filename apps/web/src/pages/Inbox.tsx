import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { format } from 'date-fns';
import { AlertTriangle, Check, CheckCheck, ChevronDown, Clock, CornerUpLeft, ExternalLink, FileText, Inbox as InboxIcon, Lock, Mail, MessageCircle, Paperclip, Search, Send, Settings2, X } from 'lucide-react';
import { get, post, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useDebounced, useMailboxes } from '../lib/hooks';
import { ago, fullName } from '../lib/format';
import { Avatar, Empty, PageLoader, StageBadge } from '../components/ui';
import type { Lead } from '../lib/types';

type Channel = 'all' | 'email' | 'whatsapp';
interface Conversation {
  lead: Pick<Lead, 'id' | 'firstName' | 'lastName' | 'email' | 'phone' | 'company'> & { owner: { name: string } | null };
  channels: ('EMAIL' | 'WHATSAPP')[]; unanswered: boolean;
  last: { channel: 'EMAIL' | 'WHATSAPP'; subject: string | null; body: string; direction: string; status?: string; createdAt: string };
}
interface Msg { id: string; type: 'EMAIL' | 'WHATSAPP'; subject: string | null; body: string | null; createdAt: string; threadId: string | null; meta: Record<string, any>; user: { name: string } | null }
interface WaTemplate { name: string; language: string; category: string; body: string }

function StatusTick({ status }: { status?: string }) {
  if (status === 'read') return <CheckCheck size={14} className="text-sky-500" />;
  if (status === 'delivered') return <CheckCheck size={14} className="text-slate-400" />;
  if (status === 'sent') return <Check size={14} className="text-slate-400" />;
  if (status === 'failed') return <AlertTriangle size={13} className="text-rose-500" />;
  if (status === 'simulated') return <span className="text-[10px] text-slate-400">simulated</span>;
  if (status === 'queued') return <Clock size={12} className="text-slate-400" />;
  return null;
}

/** Renders the original HTML email isolated in a sandbox (no scripts, no access to the app). */
function HtmlEmail({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [h, setH] = useState(200);
  // Defence in depth on top of the sandbox: a strict CSP (no scripts, frames, forms or plugins; images/styles only),
  // and no <meta refresh> that could navigate the frame to a phishing page.
  const safe = html.replace(/<meta[^>]*http-equiv\s*=\s*["']?refresh[^>]*>/gi, '');
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: cid: https:; style-src 'unsafe-inline' https:; font-src data: https:; form-action 'none'; frame-src 'none'; object-src 'none'; script-src 'none'">`;
  const doc = `${csp}<base target="_blank"><style>body{font:14px/1.5 -apple-system,Segoe UI,Inter,sans-serif;color:#0f172a;margin:0;padding:12px;word-wrap:break-word}img{max-width:100%;height:auto}</style>${safe}`;
  return <iframe ref={ref} title="Email" sandbox="allow-popups allow-same-origin" srcDoc={doc} className="w-full rounded-lg bg-white ring-1 ring-slate-200" style={{ height: h }}
    onLoad={() => { const b = ref.current?.contentDocument?.body; if (b) setH(Math.min(1200, b.scrollHeight + 24)); }} />;
}

function EmailCard({ m, onReply }: { m: Msg; onReply: (m: Msg) => void }) {
  const [full, setFull] = useState(false);
  const inbound = m.meta.direction === 'inbound';
  const from = inbound ? (m.meta.fromName ? `${m.meta.fromName} <${m.meta.from}>` : m.meta.from) : m.user?.name ?? m.meta.from ?? 'You';
  const hasMore = !!(m.meta.html || m.meta.fullText);
  return (
    <div className={clsx('rounded-xl p-4 ring-1', inbound ? 'bg-surface ring-slate-200' : 'bg-brand-50/40 ring-brand-100')}>
      <div className="flex flex-wrap items-start gap-2">
        <div className={clsx('rounded-lg p-1.5', inbound ? 'bg-sky-50 text-sky-600' : 'bg-brand-50 text-brand-600')}><Mail size={14} /></div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{m.subject}</p>
          <p className="truncate text-xs text-slate-500">{inbound ? 'From' : 'Sent by'} {from}{!inbound && m.meta.to ? ` → ${Array.isArray(m.meta.to) ? m.meta.to.join(', ') : m.meta.to}` : ''}{m.meta.mailbox ? ` · via ${m.meta.mailbox}` : ''}</p>
        </div>
        <span className="text-xs text-slate-400" title={format(new Date(m.createdAt), 'd MMM yyyy, h:mm a')}>{format(new Date(m.createdAt), 'd MMM, h:mm a')}</span>
      </div>
      <div className="mt-3 text-sm">
        {full && m.meta.html ? <HtmlEmail html={m.meta.html} /> : <p className="whitespace-pre-wrap break-words text-slate-700">{full && m.meta.fullText ? m.meta.fullText : m.body}</p>}
      </div>
      {!!m.meta.attachments?.length && (
        <div className="mt-3 flex flex-wrap gap-1.5">{m.meta.attachments.map((a: any, i: number) => <span key={i} className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-600"><Paperclip size={11} />{a.filename} <span className="text-slate-400">{Math.ceil(a.size / 1024)} KB</span></span>)}</div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        {inbound && <button className="btn-secondary btn-sm" onClick={() => onReply(m)}><CornerUpLeft size={13} /> Reply</button>}
        {hasMore && <button className="btn-ghost btn-sm" onClick={() => setFull((f) => !f)}><ChevronDown size={13} className={clsx(full && 'rotate-180')} /> {full ? 'Show less' : 'Show full email'}</button>}
        {m.meta.delivered && <span className="text-emerald-600">Delivered</span>}
        {m.meta.openedAt && <span className="text-violet-600">Opened {ago(m.meta.openedAt)}</span>}
        {m.meta.simulated && <span className="text-slate-400">Simulated (no mailbox connected)</span>}
        {m.meta.error && <span className="text-rose-600">{m.meta.error}</span>}
        {m.meta.campaignId && <span className="text-slate-400">Campaign</span>}
      </div>
    </div>
  );
}

function WaBubble({ m }: { m: Msg }) {
  const out = m.meta.direction !== 'inbound';
  return (
    <div className={clsx('flex', out ? 'justify-end' : 'justify-start')}>
      <div className={clsx('max-w-[75%] rounded-xl px-3 py-1.5 text-sm shadow-sm', out ? 'rounded-tr-sm bg-[#d9fdd3] text-[#111b21] dark:bg-[#005c4b] dark:text-[#e9edef]' : 'rounded-tl-sm bg-surface ring-1 ring-slate-200')}>
        <p className="mb-0.5 flex items-center gap-1 text-[10px] font-medium uppercase tracking-wide text-green-700 dark:text-green-300"><MessageCircle size={10} /> WhatsApp</p>
        <p className="whitespace-pre-wrap break-words">{m.body}</p>
        <div className="mt-0.5 flex items-center justify-end gap-1 text-[10px] opacity-60">
          {out && m.user && <span>{m.user.name.split(' ')[0]} ·</span>}
          {format(new Date(m.createdAt), 'd MMM, h:mm a')}
          {out && <StatusTick status={m.meta.status} />}
        </div>
        {m.meta.error && <p className="mt-1 text-[11px] text-rose-600">{m.meta.error}</p>}
      </div>
    </div>
  );
}

function Thread({ leadId }: { leadId: string }) {
  const qc = useQueryClient();
  const { hasFeature } = useAuth();
  const { data: mb } = useMailboxes();
  const endRef = useRef<HTMLDivElement>(null);
  const { data, isLoading } = useQuery({ queryKey: ['inbox', 'thread', leadId], queryFn: () => get<{ lead: Lead; messages: Msg[] }>(`/inbox/conversations/${leadId}`), refetchInterval: 10_000 });
  const lastEmail = useMemo(() => [...(data?.messages ?? [])].reverse().find((m) => m.type === 'EMAIL'), [data]);
  const lastMsg = data?.messages[data.messages.length - 1];
  const [channel, setChannel] = useState<'EMAIL' | 'WHATSAPP'>('EMAIL');
  const [replyTo, setReplyTo] = useState<Msg | null>(null);
  const [text, setText] = useState('');
  const [subject, setSubject] = useState('');
  const [mailboxId, setMailboxId] = useState('');
  const [tplOpen, setTplOpen] = useState(false);
  const [tpl, setTpl] = useState({ name: '', language: 'en', params: '' });
  const { data: templates } = useQuery({ queryKey: ['wa-templates'], queryFn: () => get<WaTemplate[]>('/whatsapp/templates'), retry: false, staleTime: 300_000, enabled: channel === 'WHATSAPP' });
  const senders = (mb?.mailboxes ?? []).filter((m) => (m.mine || m.shared) && m.status !== 'paused');

  // Default the composer to the channel of the latest message, replying to the latest email
  useEffect(() => {
    if (!data) return;
    setChannel(lastMsg?.type === 'WHATSAPP' && data.lead.phone && hasFeature('whatsapp') ? 'WHATSAPP' : data.lead.email ? 'EMAIL' : 'WHATSAPP');
    setReplyTo(lastEmail ?? null);
  }, [leadId, !!data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!mailboxId && senders[0]) setMailboxId(senders.find((s) => s.mine)?.id ?? senders[0].id); }, [senders.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [data?.messages.length]);

  const done = () => { setText(''); setSubject(''); setTplOpen(false); qc.invalidateQueries({ queryKey: ['inbox'] }); };
  const sendEmail = useMutation({
    mutationFn: () => post<{ meta: any }>(`/leads/${leadId}/email`, { body: text, subject: replyTo ? undefined : subject, replyToActivityId: replyTo?.id ?? null, mailboxId: mailboxId || null }),
    onSuccess: (a) => { done(); a.meta?.error ? toast.error(`Not delivered: ${a.meta.error}`) : a.meta?.simulated ? toast.message('Logged (connect a mailbox to deliver for real)') : toast.success('Email sent'); },
  });
  const sendWa = useMutation({ mutationFn: (body: object) => post(`/leads/${leadId}/whatsapp`, body), onSuccess: done });

  if (isLoading || !data) return <PageLoader />;
  const lastWaIn = [...data.messages].reverse().find((m) => m.type === 'WHATSAPP' && m.meta.direction === 'inbound');
  const waWindowOpen = !!lastWaIn && Date.now() - +new Date(lastWaIn.createdAt) < 24 * 3600_000;
  const waLocked = !hasFeature('whatsapp');
  const submit = () => {
    if (!text.trim()) return;
    if (channel === 'EMAIL') sendEmail.mutate(); else sendWa.mutate({ text });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3">
        <Avatar name={fullName(data.lead)} size={36} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{fullName(data.lead)}</p>
          <p className="truncate text-xs text-slate-500">{[data.lead.email, data.lead.phone, data.lead.owner ? `Owner: ${data.lead.owner.name}` : null].filter(Boolean).join(' · ')}</p>
        </div>
        <StageBadge stage={data.lead.stage} />
        <Link to={`/leads/${leadId}`} className="btn-secondary btn-sm"><ExternalLink size={13} /> Lead</Link>
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50 px-4 py-4">
        {!data.messages.length && <p className="py-10 text-center text-sm text-slate-500">No messages yet. Say hello below.</p>}
        {data.messages.map((m) => (m.type === 'EMAIL' ? <EmailCard key={m.id} m={m} onReply={(x) => { setChannel('EMAIL'); setReplyTo(x); }} /> : <WaBubble key={m.id} m={m} />))}
        <div ref={endRef} />
      </div>

      <div className="border-t border-slate-100 bg-surface">
        <div className="flex items-center gap-1 px-3 pt-2">
          <button className={clsx('flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium disabled:opacity-40', channel === 'EMAIL' ? 'bg-sky-50 text-sky-700' : 'text-slate-500 hover:bg-slate-100')} disabled={!data.lead.email} onClick={() => setChannel('EMAIL')} title={data.lead.email ? '' : 'Lead has no email'}><Mail size={13} /> Email</button>
          <button className={clsx('flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium disabled:opacity-40', channel === 'WHATSAPP' ? 'bg-green-50 text-green-700' : 'text-slate-500 hover:bg-slate-100')} disabled={!data.lead.phone || waLocked} onClick={() => setChannel('WHATSAPP')} title={waLocked ? 'WhatsApp is on the Growth plan' : data.lead.phone ? '' : 'Lead has no phone'}><MessageCircle size={13} /> WhatsApp {waLocked && <Lock size={11} />}</button>
          {channel === 'EMAIL' && senders.length > 0 && (
            <select className="input ml-auto w-auto max-w-[16rem] py-1 text-xs" value={mailboxId} onChange={(e) => setMailboxId(e.target.value)} title="Send from">
              {senders.map((s) => <option key={s.id} value={s.id}>From: {s.email}</option>)}
            </select>
          )}
        </div>
        {channel === 'EMAIL' && !senders.length && <p className="mx-3 mt-2 flex items-center gap-1.5 rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-800"><AlertTriangle size={13} /> No mailbox connected, so emails are only logged. <Link to="/settings?tab=email" className="font-medium underline">Connect your email</Link></p>}
        {channel === 'WHATSAPP' && !waWindowOpen && <p className="mx-3 mt-2 flex items-center gap-1.5 rounded-lg bg-amber-50 px-3 py-1.5 text-xs text-amber-800"><AlertTriangle size={13} /> 24-hour window closed. WhatsApp only delivers approved templates until the customer replies.</p>}
        {channel === 'EMAIL' && (
          replyTo
            ? <p className="mx-3 mt-2 flex items-center gap-2 text-xs text-slate-500"><CornerUpLeft size={12} /> Replying to “{replyTo.subject}” <button className="text-brand-600 hover:underline" onClick={() => setReplyTo(null)}>New email instead</button></p>
            : <div className="px-3 pt-2"><input className="input" placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} /></div>
        )}
        {tplOpen && channel === 'WHATSAPP' && (
          <div className="mx-3 mt-2 space-y-2 rounded-lg bg-slate-50 p-3">
            <div className="flex items-center justify-between"><p className="text-sm font-medium">Send approved template</p><button className="btn-ghost p-1" onClick={() => setTplOpen(false)}><X size={14} /></button></div>
            {templates?.length ? (
              <select className="input" value={tpl.name} onChange={(e) => { const t = templates.find((x) => x.name === e.target.value); setTpl({ ...tpl, name: e.target.value, language: t?.language ?? 'en' }); }}><option value="">Choose template…</option>{templates.map((t) => <option key={t.name + t.language} value={t.name}>{t.name} ({t.language}) — {t.body.slice(0, 50)}</option>)}</select>
            ) : <div className="grid grid-cols-3 gap-2"><input className="input col-span-2" placeholder="Template name (e.g. hello_world)" value={tpl.name} onChange={(e) => setTpl({ ...tpl, name: e.target.value })} /><input className="input" placeholder="Language" value={tpl.language} onChange={(e) => setTpl({ ...tpl, language: e.target.value })} /></div>}
            <input className="input" placeholder="Variables separated by |" value={tpl.params} onChange={(e) => setTpl({ ...tpl, params: e.target.value })} />
            <button className="btn-primary btn-sm" disabled={!tpl.name || sendWa.isPending} onClick={() => sendWa.mutate({ template: { name: tpl.name, language: tpl.language, params: tpl.params.split('|').map((x) => x.trim()).filter(Boolean) } })}><Send size={13} /> Send template</button>
          </div>
        )}
        <form className="flex items-end gap-2 p-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          {channel === 'WHATSAPP' && <button type="button" className="btn-secondary h-10" title="Templates" onClick={() => setTplOpen((o) => !o)}><FileText size={16} /></button>}
          <textarea className="input max-h-48 min-h-[40px] flex-1 resize-y" rows={channel === 'EMAIL' ? 3 : 1} placeholder={channel === 'EMAIL' ? 'Write your email… ({{firstName}} works · ⌘+Enter to send)' : 'Type a WhatsApp message…'} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (channel === 'WHATSAPP' ? !e.shiftKey : e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } }} />
          <button className="btn-primary h-10" aria-label="Send" disabled={!text.trim() || (channel === 'EMAIL' && !replyTo && !subject.trim()) || sendEmail.isPending || sendWa.isPending}><Send size={16} /></button>
        </form>
      </div>
    </div>
  );
}

export default function Inbox() {
  const [params, setParams] = useSearchParams();
  const active = params.get('lead');
  const channel = (params.get('channel') as Channel) || 'all';
  const filter = params.get('filter') || 'all';
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); v && v !== 'all' ? p.set(k, v) : p.delete(k); setParams(p, { replace: true }); };
  const { data, isLoading } = useQuery({ queryKey: ['inbox', 'list', channel, filter, q], queryFn: () => get<{ conversations: Conversation[]; unanswered: number }>(`/inbox/conversations${qs({ channel, filter, q })}`), refetchInterval: 10_000 });
  const { data: mb } = useMailboxes();
  const noMailbox = mb && !mb.mailboxes.some((m) => m.mine);

  return (
    <div className="card flex h-[calc(100vh-3rem)] overflow-hidden">
      <div className={clsx('flex w-full flex-col border-r border-slate-100 md:w-[22rem]', active && 'hidden md:flex')}>
        <div className="space-y-2.5 border-b border-slate-100 p-3">
          <div className="flex items-center justify-between">
            <h1 className="flex items-center gap-2 font-semibold"><InboxIcon size={18} className="text-brand-600" /> Inbox {!!data?.unanswered && <span className="rounded-full bg-brand-600 px-1.5 text-[11px] font-semibold text-white">{data.unanswered}</span>}</h1>
            <Link to="/settings?tab=email" className="btn-ghost btn-sm" title="Email accounts"><Settings2 size={15} /></Link>
          </div>
          <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs font-medium">
            {(['all', 'email', 'whatsapp'] as Channel[]).map((c) => (
              <button key={c} onClick={() => set('channel', c)} className={clsx('flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 transition', channel === c ? 'bg-surface text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800')}>
                {c === 'email' ? <Mail size={13} /> : c === 'whatsapp' ? <MessageCircle size={13} /> : <InboxIcon size={13} />}{c === 'all' ? 'All' : c === 'email' ? 'Email' : 'WhatsApp'}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <div className="relative flex-1"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input className="input pl-9" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
            <select className="input w-auto" value={filter} onChange={(e) => set('filter', e.target.value)}><option value="all">All</option><option value="unanswered">Awaiting reply</option><option value="mine">My leads</option></select>
          </div>
        </div>
        {noMailbox && <Link to="/settings?tab=email" className="flex items-center gap-2 border-b border-amber-100 bg-amber-50 px-3 py-2 text-xs text-amber-800 hover:bg-amber-100"><Mail size={14} /> Connect your email to see and answer it here →</Link>}
        <div className="flex-1 overflow-y-auto">
          {isLoading ? <PageLoader /> : !data?.conversations.length ? <Empty title="No conversations" hint="Emails and WhatsApp messages with your leads show up here." /> : data.conversations.map((c) => (
            <button key={c.lead.id} onClick={() => set('lead', c.lead.id)}
              className={clsx('flex w-full gap-3 border-b border-slate-50 px-3 py-3 text-left transition hover:bg-slate-50', active === c.lead.id && 'bg-brand-50')}>
              <Avatar name={fullName(c.lead)} size={38} />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2"><p className={clsx('truncate text-sm', c.unanswered ? 'font-semibold' : 'font-medium')}>{fullName(c.lead)}</p><span className="shrink-0 text-[11px] text-slate-400">{ago(c.last.createdAt)}</span></div>
                <p className={clsx('flex items-center gap-1 truncate text-xs', c.unanswered ? 'text-slate-800' : 'text-slate-500')}>
                  {c.last.channel === 'EMAIL' ? <Mail size={12} className="shrink-0 text-sky-500" /> : <MessageCircle size={12} className="shrink-0 text-green-500" />}
                  {c.last.direction !== 'inbound' && c.last.channel === 'WHATSAPP' && <StatusTick status={c.last.status} />}
                  <span className="truncate">{c.last.channel === 'EMAIL' && c.last.subject ? <><b className="font-medium">{c.last.subject}</b> · {c.last.body}</> : c.last.body}</span>
                </p>
              </div>
              {c.unanswered && <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-brand-500" title="Awaiting your reply" />}
            </button>
          ))}
        </div>
      </div>
      <div className={clsx('min-w-0 flex-1', !active && 'hidden md:block')}>
        {active ? <Thread key={active} leadId={active} /> : <div className="flex h-full items-center justify-center"><Empty icon={<InboxIcon />} title="Select a conversation" hint="Answer email and WhatsApp from one place. Every message is logged on the lead." /></div>}
      </div>
    </div>
  );
}
