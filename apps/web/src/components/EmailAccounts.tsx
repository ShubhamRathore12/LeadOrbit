import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { AlertTriangle, CheckCircle2, ChevronDown, Inbox, Loader2, Mail, Pause, Play, RefreshCw, Server, Trash2, Users } from 'lucide-react';
import { del, get, patch, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useDebounced, useMailboxes } from '../lib/hooks';
import { ago } from '../lib/format';
import { Badge, Field, Modal, Toggle } from './ui';
import type { Mailbox } from '../lib/types';

interface Detected { preset: string; label: string; help: string; imapHost: string; imapPort: number; imapSecure: boolean; smtpHost: string; smtpPort: number; smtpSecure: boolean }

const GoogleIcon = () => (<svg viewBox="0 0 48 48" className="h-5 w-5"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" /><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" /><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" /><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" /></svg>);
const MicrosoftIcon = () => (<svg viewBox="0 0 23 23" className="h-5 w-5"><path fill="#f35325" d="M1 1h10v10H1z" /><path fill="#81bc06" d="M12 1h10v10H12z" /><path fill="#05a6f0" d="M1 12h10v10H1z" /><path fill="#ffba08" d="M12 12h10v10H12z" /></svg>);

function ConnectImap({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const [f, setF] = useState({ email: '', password: '', displayName: '', username: '', shared: false, createLeads: true });
  const [server, setServer] = useState<Detected | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const email = useDebounced(f.email, 500);
  useEffect(() => { if (open) { setF({ email: '', password: '', displayName: '', username: '', shared: false, createLeads: true }); setServer(null); setAdvanced(false); } }, [open]);
  useEffect(() => {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return;
    get<Detected>(`/mailboxes/detect?email=${encodeURIComponent(email)}`).then(setServer).catch(() => setServer(null));
  }, [email]);
  const connect = useMutation({
    mutationFn: () => post<Mailbox>('/mailboxes', { ...f, username: f.username || undefined, ...server }),
    onSuccess: (m) => { qc.invalidateQueries({ queryKey: ['mailboxes'] }); toast.success(`${m.email} connected. Importing the last 14 days of email…`); onClose(); },
  });
  const s = server;
  return (
    <Modal open={open} onClose={onClose} title="Connect a mailbox"
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={!f.email || !f.password || !s || connect.isPending} onClick={() => connect.mutate()}>{connect.isPending ? <><Loader2 size={15} className="animate-spin" /> Testing connection…</> : 'Connect'}</button></>}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); connect.mutate(); }}>
        <Field label="Email address"><input className="input" type="email" autoFocus value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="you@company.com" /></Field>
        {s && (
          <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
            <p className="flex items-center gap-1.5 font-medium text-slate-800"><Server size={13} /> {s.label} detected</p>
            {s.help && <p className="mt-1">{s.help}</p>}
          </div>
        )}
        <Field label="Password or app password"><input className="input" type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
        <Field label="Sender name (optional)"><input className="input" value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} placeholder="Rohan from Acme" /></Field>
        <button type="button" className="flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-800" onClick={() => {
          if (!server) { const d = f.email.split('@')[1] || 'example.com'; setServer({ preset: 'custom', label: 'Your mail server', help: '', imapHost: `imap.${d}`, imapPort: 993, imapSecure: true, smtpHost: `smtp.${d}`, smtpPort: 465, smtpSecure: true }); }
          setAdvanced((a) => !a);
        }}><ChevronDown size={14} className={clsx('transition', advanced && 'rotate-180')} /> Server settings</button>
        {advanced && s && (
          <div className="grid grid-cols-6 gap-2 rounded-lg ring-1 ring-slate-200 p-3">
            <div className="col-span-4"><Field label="IMAP server"><input className="input" value={s.imapHost} onChange={(e) => setServer({ ...s, imapHost: e.target.value })} /></Field></div>
            <div className="col-span-1"><Field label="Port"><input className="input" type="number" value={s.imapPort} onChange={(e) => setServer({ ...s, imapPort: Number(e.target.value) })} /></Field></div>
            <label className="col-span-1 flex flex-col text-xs"><span className="label">SSL</span><input type="checkbox" className="mt-2.5" checked={s.imapSecure} onChange={(e) => setServer({ ...s, imapSecure: e.target.checked })} /></label>
            <div className="col-span-4"><Field label="SMTP server"><input className="input" value={s.smtpHost} onChange={(e) => setServer({ ...s, smtpHost: e.target.value })} /></Field></div>
            <div className="col-span-1"><Field label="Port"><input className="input" type="number" value={s.smtpPort} onChange={(e) => setServer({ ...s, smtpPort: Number(e.target.value) })} /></Field></div>
            <label className="col-span-1 flex flex-col text-xs"><span className="label">SSL</span><input type="checkbox" className="mt-2.5" checked={s.smtpSecure} onChange={(e) => setServer({ ...s, smtpSecure: e.target.checked })} /></label>
            <div className="col-span-6"><Field label="Username (if different from the email)"><input className="input" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} /></Field></div>
          </div>
        )}
        <div className="flex items-center justify-between rounded-lg bg-slate-50 p-3"><div><p className="text-sm font-medium">Create leads from new senders</p><p className="text-xs text-slate-500">Newsletters and automated mail are ignored.</p></div><Toggle checked={f.createLeads} onChange={(v) => setF({ ...f, createLeads: v })} /></div>
        {can('ADMIN', 'MANAGER') && <div className="flex items-center justify-between rounded-lg bg-slate-50 p-3"><div><p className="text-sm font-medium">Shared team inbox</p><p className="text-xs text-slate-500">For addresses like sales@ or admissions@. The whole team can send from it.</p></div><Toggle checked={f.shared} onChange={(v) => setF({ ...f, shared: v })} /></div>}
        <p className="text-xs text-slate-500">We test both incoming and outgoing mail before saving. Passwords are encrypted at rest (AES-256-GCM) and never shown again.</p>
        <button hidden />
      </form>
    </Modal>
  );
}

function MailboxRow({ m }: { m: Mailbox }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const refresh = () => qc.invalidateQueries({ queryKey: ['mailboxes'] });
  const sync = useMutation({ mutationFn: () => post<{ imported: number }>(`/mailboxes/${m.id}/sync`), onSuccess: (r) => { refresh(); qc.invalidateQueries({ queryKey: ['inbox'] }); toast.success(r.imported ? `${r.imported} new email${r.imported === 1 ? '' : 's'} imported` : 'Up to date'); }, onError: refresh });
  const update = useMutation({ mutationFn: (b: object) => patch(`/mailboxes/${m.id}`, b), onSuccess: refresh });
  const remove = useMutation({ mutationFn: () => del(`/mailboxes/${m.id}`), onSuccess: () => { refresh(); toast.success('Mailbox disconnected. Emails already synced stay on lead timelines.'); } });
  const editable = m.mine || can('ADMIN');
  const [pw, setPw] = useState('');
  return (
    <div className="p-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className={clsx('rounded-xl p-2.5', m.provider === 'google' ? 'bg-amber-50' : m.provider === 'microsoft' ? 'bg-sky-50' : 'bg-slate-100')}>{m.provider === 'google' ? <GoogleIcon /> : m.provider === 'microsoft' ? <MicrosoftIcon /> : <Mail size={20} className="text-slate-500" />}</div>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 font-medium">{m.email}
            {m.shared && <Badge className="!bg-violet-50 !text-violet-700"><Users size={11} /> Team inbox</Badge>}
            {m.status === 'active' && <Badge className="!bg-emerald-50 !text-emerald-700"><CheckCircle2 size={11} /> Syncing</Badge>}
            {m.status === 'paused' && <Badge>Paused</Badge>}
            {m.status === 'error' && <Badge className="!bg-rose-50 !text-rose-700"><AlertTriangle size={11} /> Needs attention</Badge>}
          </p>
          <p className="text-xs text-slate-500">{!m.mine && m.user ? `${m.user.name} · ` : ''}{m.lastSyncAt ? `Last synced ${ago(m.lastSyncAt)}` : 'First sync in progress…'} · {m.sentToday}/{m.dailyLimit} sent today</p>
        </div>
        <div className="flex items-center gap-1">
          <button className="btn-secondary btn-sm" disabled={sync.isPending || m.status === 'paused'} onClick={() => sync.mutate()}><RefreshCw size={13} className={clsx(sync.isPending && 'animate-spin')} /> Sync now</button>
          {editable && <button className="btn-ghost btn-sm" title={m.status === 'paused' ? 'Resume' : 'Pause'} onClick={() => update.mutate({ paused: m.status !== 'paused' })}>{m.status === 'paused' ? <Play size={14} /> : <Pause size={14} />}</button>}
          {editable && <button className="btn-ghost btn-sm hover:text-red-600" title="Disconnect" onClick={() => confirm(`Disconnect ${m.email}?`) && remove.mutate()}><Trash2 size={14} /></button>}
        </div>
      </div>
      {m.status === 'error' && (
        <div className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-800">
          <p>{m.lastError}</p>
          {editable && m.provider === 'imap' && (
            <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); update.mutate({ password: pw }, { onSuccess: () => { setPw(''); toast.success('Reconnected'); sync.mutate(); } }); }}>
              <input className="input max-w-xs" type="password" placeholder="New password / app password" value={pw} onChange={(e) => setPw(e.target.value)} />
              <button className="btn-primary btn-sm" disabled={!pw || update.isPending}>Reconnect</button>
            </form>
          )}
        </div>
      )}
      {editable && (
        <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <label className="flex items-center gap-2"><Toggle checked={m.createLeads} onChange={(v) => update.mutate({ createLeads: v })} /> Create leads from new senders</label>
          {can('ADMIN', 'MANAGER') && <label className="flex items-center gap-2"><Toggle checked={m.shared} onChange={(v) => update.mutate({ shared: v })} /> Shared team inbox</label>}
          <label className="flex items-center gap-2 text-slate-600">Daily send limit
            <select className="input w-24 py-1" value={m.dailyLimit} onChange={(e) => update.mutate({ dailyLimit: Number(e.target.value) })}>{[100, 200, 400, 1000, 2000].map((n) => <option key={n} value={n}>{n}</option>)}</select>
          </label>
        </div>
      )}
    </div>
  );
}

export default function EmailAccounts() {
  const { data } = useMailboxes();
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [imapOpen, setImapOpen] = useState(false);
  const qc = useQueryClient();
  // Result of the OAuth redirect
  useEffect(() => {
    const ok = params.get('connected'), err = params.get('error');
    if (ok) toast.success(`${ok} connected. Importing the last 14 days of email…`);
    if (err) toast.error(err);
    if (ok || err) { qc.invalidateQueries({ queryKey: ['mailboxes'] }); setParams({ tab: 'email' }, { replace: true }); }
  }, [params, setParams, qc]);
  const oauth = useMutation({
    mutationFn: ({ provider, shared }: { provider: 'google' | 'microsoft'; shared?: boolean }) => get<{ url: string }>(`/mailboxes/oauth/${provider}/start${shared ? '?shared=true' : ''}`),
    onSuccess: (r) => { window.location.href = r.url; },
  });
  const mine = data?.mailboxes.filter((m) => m.mine) ?? [];
  const others = data?.mailboxes.filter((m) => !m.mine) ?? [];
  const btn = 'flex flex-1 items-center justify-center gap-2.5 rounded-xl bg-surface px-4 py-3 text-sm font-medium shadow-sm ring-1 ring-slate-200 transition hover:bg-slate-50 hover:ring-slate-300 disabled:opacity-50';

  return (
    <div className="max-w-3xl space-y-4">
      <div className="card p-5">
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-brand-50 p-2.5 text-brand-600"><Inbox size={20} /></div>
          <div><h3 className="font-semibold">Connect your email</h3><p className="text-sm text-slate-500">Two-way sync. Emails with leads, including ones you send from Gmail or Outlook, appear on the lead timeline and in the Inbox. Emails you send from LeadOrbit go out from your own address, so replies come back to you.</p></div>
        </div>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <button className={btn} disabled={oauth.isPending} onClick={() => oauth.mutate({ provider: 'google' })} title={data?.oauth.google ? '' : 'Needs GOOGLE_CLIENT_ID on the server'}><GoogleIcon /> Sign in with Google</button>
          <button className={btn} disabled={oauth.isPending} onClick={() => oauth.mutate({ provider: 'microsoft' })} title={data?.oauth.microsoft ? '' : 'Needs MICROSOFT_CLIENT_ID on the server'}><MicrosoftIcon /> Sign in with Microsoft</button>
          <button className={btn} onClick={() => setImapOpen(true)}><Mail size={18} className="text-slate-500" /> Other (IMAP / app password)</button>
        </div>
        {data && (!data.oauth.google || !data.oauth.microsoft) && (
          <p className="mt-3 text-xs text-slate-500">
            {[!data.oauth.google && 'Google', !data.oauth.microsoft && 'Microsoft'].filter(Boolean).join(' and ')} sign-in isn’t set up on this server yet{can('ADMIN') ? ' (add the OAuth client keys to the API’s .env)' : ''}. Gmail, Outlook, Zoho and others all work today through <b>Other</b> with an app password.
          </p>
        )}
      </div>
      <div className="card divide-y divide-slate-100">
        <div className="px-4 py-3"><h3 className="text-sm font-semibold">Your mailboxes</h3></div>
        {mine.length ? mine.map((m) => <MailboxRow key={m.id} m={m} />) : <p className="p-6 text-center text-sm text-slate-500">No mailbox connected yet.</p>}
      </div>
      {others.length > 0 && (
        <div className="card divide-y divide-slate-100">
          <div className="px-4 py-3"><h3 className="text-sm font-semibold">{can('ADMIN', 'MANAGER') ? 'Team mailboxes' : 'Shared team inboxes'}</h3></div>
          {others.map((m) => <MailboxRow key={m.id} m={m} />)}
        </div>
      )}
      <ConnectImap open={imapOpen} onClose={() => setImapOpen(false)} />
    </div>
  );
}
