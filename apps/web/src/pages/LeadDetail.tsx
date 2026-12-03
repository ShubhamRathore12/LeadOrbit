import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import {
  ArrowLeft, Bot, Building2, Calendar, Check, CheckSquare, FileInput, Globe, Mail, MapPin, MessageCircle, MessageSquare,
  Pencil, Phone, Plus, Send, StickyNote, Trash2, TrendingUp, UserRound, Users,
} from 'lucide-react';
import { del, get, patch, post, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useCustomFields, useMailboxes, useStages, useTemplates, useUsers } from '../lib/hooks';
import { formatCustom } from '../components/CustomFieldInput';
import { ago, dateTime, fullName, money, scoreTone } from '../lib/format';
import { SlaChip } from '../components/Sla';
import { Avatar, Badge, Empty, PageLoader, ScoreBadge, Spinner, Tabs, Toggle } from '../components/ui';
import LeadFormModal from '../components/LeadFormModal';
import TaskModal from '../components/TaskModal';
import TaskRow from '../components/TaskRow';
import type { Activity, Lead, Task } from '../lib/types';

const actMeta: Record<string, { icon: any; color: string; label: string }> = {
  NOTE: { icon: StickyNote, color: 'bg-amber-100 text-amber-700', label: 'Note' },
  CALL: { icon: Phone, color: 'bg-emerald-100 text-emerald-700', label: 'Call' },
  EMAIL: { icon: Mail, color: 'bg-sky-100 text-sky-700', label: 'Email' },
  MEETING: { icon: Users, color: 'bg-violet-100 text-violet-700', label: 'Meeting' },
  WHATSAPP: { icon: MessageCircle, color: 'bg-green-100 text-green-700', label: 'WhatsApp' },
  SMS: { icon: MessageSquare, color: 'bg-cyan-100 text-cyan-700', label: 'SMS' },
  STAGE_CHANGE: { icon: TrendingUp, color: 'bg-indigo-100 text-indigo-700', label: 'Stage' },
  OWNER_CHANGE: { icon: UserRound, color: 'bg-slate-100 text-slate-700', label: 'Owner' },
  FORM: { icon: FileInput, color: 'bg-pink-100 text-pink-700', label: 'Form' },
  SYSTEM: { icon: Bot, color: 'bg-slate-100 text-slate-600', label: 'System' },
};

type ComposerTab = 'NOTE' | 'CALL' | 'EMAIL' | 'MEETING' | 'WHATSAPP';

function Composer({ lead }: { lead: Lead }) {
  const qc = useQueryClient();
  const { data: templates } = useTemplates();
  const [tab, setTab] = useState<ComposerTab>('NOTE');
  const [body, setBody] = useState('');
  const [subject, setSubject] = useState('');
  const [outcome, setOutcome] = useState('Connected');
  const [duration, setDuration] = useState('5');
  const [direction, setDirection] = useState('outbound');
  const { data: mb } = useMailboxes();
  const senders = (mb?.mailboxes ?? []).filter((m) => (m.mine || m.shared) && m.status !== 'paused');
  const [mailboxId, setMailboxId] = useState('');
  useEffect(() => { if (!mailboxId && senders.length) setMailboxId(senders.find((x) => x.mine)?.id ?? senders[0].id); }, [senders.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const reset = () => { setBody(''); setSubject(''); };
  const refresh = () => { qc.invalidateQueries({ queryKey: ['activities', lead.id] }); qc.invalidateQueries({ queryKey: ['lead', lead.id] }); };

  const log = useMutation({
    mutationFn: () => {
      if (tab === 'EMAIL') return post(`/leads/${lead.id}/email`, { subject, body, mailboxId: mailboxId || null });
      if (tab === 'WHATSAPP' && direction === 'outbound') return post(`/leads/${lead.id}/whatsapp`, { text: body });
      const meta = tab === 'CALL' ? { outcome, durationMin: Number(duration), direction } : tab === 'WHATSAPP' ? { direction } : {};
      const subj = tab === 'CALL' ? `${direction === 'inbound' ? 'Inbound' : 'Outbound'} call · ${outcome}` : tab === 'MEETING' ? subject || 'Meeting' : tab === 'WHATSAPP' ? 'WhatsApp message' : undefined;
      return post(`/leads/${lead.id}/activities`, { type: tab, subject: subj, body, meta });
    },
    onSuccess: (a: any) => {
      if (tab === 'EMAIL') toast.success(a.meta?.delivered ? 'Email sent' : a.meta?.error ? `Email failed: ${a.meta.error}` : 'Email logged. Connect your mailbox in Settings → Email accounts to deliver for real.');
      else if (tab === 'WHATSAPP' && a.meta?.status) a.meta.status === 'failed' ? toast.error(`WhatsApp failed: ${a.meta.error}`) : toast.success(a.meta.status === 'simulated' ? 'WhatsApp logged (connect WhatsApp in Integrations to send for real)' : 'WhatsApp sent');
      else toast.success('Activity logged');
      reset(); refresh();
    },
  });

  const canSubmit = tab === 'EMAIL' ? !!lead.email && subject && body : tab === 'NOTE' || tab === 'WHATSAPP' ? body.trim() : true;

  return (
    <div className="card">
      <div className="px-4 pt-2">
        <Tabs<ComposerTab> value={tab} onChange={(t) => { setTab(t); reset(); }} tabs={[
          { id: 'NOTE', label: <span className="flex items-center gap-1.5"><StickyNote size={14} />Note</span> },
          { id: 'CALL', label: <span className="flex items-center gap-1.5"><Phone size={14} />Call</span> },
          { id: 'EMAIL', label: <span className="flex items-center gap-1.5"><Mail size={14} />Email</span> },
          { id: 'MEETING', label: <span className="flex items-center gap-1.5"><Users size={14} />Meeting</span> },
          { id: 'WHATSAPP', label: <span className="flex items-center gap-1.5"><MessageCircle size={14} />WhatsApp</span> },
        ]} />
      </div>
      <form className="space-y-2 p-4" onSubmit={(e) => { e.preventDefault(); log.mutate(); }}>
        {tab === 'EMAIL' && (
          !lead.email ? <p className="text-sm text-amber-700">This lead has no email address.</p> : <>
            <div className="flex gap-2">
              <input className="input flex-1" placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
              <select className="input w-48" value="" onChange={(e) => { const t = templates?.find((x) => x.id === e.target.value); if (t) { setSubject(t.subject); setBody(t.body); } }}>
                <option value="">Use template…</option>{templates?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              {senders.length > 0 ? (
                <select className="input w-auto max-w-[18rem] py-1 text-xs" value={mailboxId} onChange={(e) => setMailboxId(e.target.value)} title="Send from">{senders.map((x) => <option key={x.id} value={x.id}>From: {x.email}</option>)}</select>
              ) : <Link to="/settings?tab=email" className="text-amber-600 hover:underline">Connect your mailbox to send from your own address</Link>}
              <span>To: {lead.email}{lead.emailOptOut ? ' (unsubscribed from marketing)' : ''} · {'{{firstName}}'}, {'{{company}}'}, {'{{ownerName}}'} are filled in automatically.</span>
            </div>
          </>
        )}
        {tab === 'CALL' && (
          <div className="grid grid-cols-3 gap-2">
            <select className="input" value={direction} onChange={(e) => setDirection(e.target.value)}><option value="outbound">Outbound</option><option value="inbound">Inbound</option></select>
            <select className="input" value={outcome} onChange={(e) => setOutcome(e.target.value)}>{['Connected', 'No answer', 'Busy', 'Call back later', 'Wrong number', 'Not interested'].map((o) => <option key={o}>{o}</option>)}</select>
            <div className="relative"><input className="input pr-10" type="number" min={0} value={duration} onChange={(e) => setDuration(e.target.value)} /><span className="absolute right-3 top-2 text-xs text-slate-400">min</span></div>
          </div>
        )}
        {tab === 'MEETING' && <input className="input" placeholder="Meeting title (e.g. Product demo)" value={subject} onChange={(e) => setSubject(e.target.value)} />}
        {tab === 'WHATSAPP' && (
          <div className="flex items-center gap-2 text-sm">
            <select className="input w-auto" value={direction} onChange={(e) => setDirection(e.target.value)}><option value="outbound">Send via WhatsApp API</option><option value="inbound">Log a received message</option></select>
            <Link className="btn-secondary btn-sm" to={`/inbox?lead=${lead.id}`}>Open chat</Link>
          </div>
        )}
        {!(tab === 'EMAIL' && !lead.email) && (
          <textarea className="input" rows={tab === 'EMAIL' ? 6 : 3} value={body} onChange={(e) => setBody(e.target.value)}
            placeholder={{ NOTE: 'Write a note…', CALL: 'Call summary (optional)', EMAIL: 'Write your email…', MEETING: 'Meeting notes', WHATSAPP: 'Hi {{firstName}}, …' }[tab]} />
        )}
        <div className="flex justify-end">
          <button className="btn-primary" disabled={!canSubmit || log.isPending}>
            {log.isPending ? <Spinner className="text-white" /> : tab === 'EMAIL' ? <><Send size={14} /> Send email</> : <><Check size={14} /> {tab === 'NOTE' ? 'Save note' : 'Log activity'}</>}
          </button>
        </div>
      </form>
    </div>
  );
}

function Timeline({ leadId }: { leadId: string }) {
  const [filter, setFilter] = useState('ALL');
  const { data, isLoading } = useQuery({ queryKey: ['activities', leadId], queryFn: () => get<Activity[]>(`/leads/${leadId}/activities`) });
  if (isLoading) return <PageLoader />;
  const items = (data ?? []).filter((a) => filter === 'ALL' || (filter === 'ENGAGEMENT' ? ['CALL', 'EMAIL', 'MEETING', 'WHATSAPP', 'SMS', 'NOTE'].includes(a.type) : !['CALL', 'EMAIL', 'MEETING', 'WHATSAPP', 'SMS', 'NOTE'].includes(a.type)));
  return (
    <div className="card mt-4">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
        <h3 className="font-semibold">Activity timeline</h3>
        <select className="input w-auto py-1 text-xs" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="ALL">All activity</option><option value="ENGAGEMENT">Engagement only</option><option value="SYSTEM">System events</option>
        </select>
      </div>
      {!items.length ? <Empty title="No activity yet" hint="Log a call, send an email or add a note." /> : (
        <ol className="relative px-4 py-4">
          <span className="absolute bottom-6 left-[31px] top-6 w-px bg-slate-200" />
          {items.map((a) => {
            const m = actMeta[a.type] ?? actMeta.SYSTEM;
            return (
              <li key={a.id} className="relative flex gap-3 pb-5 last:pb-0">
                <span className={clsx('relative z-10 flex h-8 w-8 shrink-0 items-center justify-center rounded-full ring-4 ring-white', m.color)}><m.icon size={14} /></span>
                <div className="min-w-0 flex-1 pt-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <p className="text-sm font-medium text-slate-800">{a.subject || m.label}</p>
                    {a.type === 'EMAIL' && a.meta?.simulated && <Badge>simulated</Badge>}
                    {a.type === 'EMAIL' && a.meta?.delivered && <Badge className="!bg-emerald-50 !text-emerald-700">delivered</Badge>}
                    {a.type === 'CALL' && a.meta?.durationMin !== undefined && <span className="text-xs text-slate-500">{a.meta.durationMin} min</span>}
                    {a.type === 'WHATSAPP' && a.meta?.status && <Badge className={a.meta.status === 'failed' ? '!bg-rose-50 !text-rose-700' : a.meta.status === 'read' ? '!bg-sky-50 !text-sky-700' : ''}>{a.meta.status}</Badge>}
                    {a.type === 'EMAIL' && a.meta?.openedAt && <Badge className="!bg-violet-50 !text-violet-700">opened</Badge>}
                  </div>
                  {a.meta?.recordingUrl && <audio controls preload="none" src={a.meta.recordingUrl} className="mt-1 h-8 w-full max-w-sm" />}
                  {a.meta?.error && <p className="mt-1 text-xs text-rose-600">{a.meta.error}</p>}
                  {a.body && <p className="mt-1 whitespace-pre-wrap rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-600">{a.body}</p>}
                  <p className="mt-1 text-xs text-slate-400" title={dateTime(a.createdAt)}>{a.user?.name ?? 'System'} · {ago(a.createdAt)}</p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/** Marketing consent: bulk email / WhatsApp skip leads who opted out (unsubscribe link or STOP reply). */
function Consent({ lead }: { lead: Lead }) {
  const qc = useQueryClient();
  const save = useMutation({ mutationFn: (b: object) => patch(`/leads/${lead.id}/consent`, b), onSuccess: () => { qc.invalidateQueries({ queryKey: ['lead', lead.id] }); qc.invalidateQueries({ queryKey: ['activities', lead.id] }); } });
  const row = (label: string, key: 'emailOptOut' | 'waOptOut') => (
    <div className="flex items-center justify-between py-1.5 text-sm">
      <span className="text-slate-600">{label}</span>
      <span className="flex items-center gap-2"><span className={clsx('text-xs', lead[key] ? 'text-rose-600' : 'text-emerald-600')}>{lead[key] ? 'Opted out' : 'Subscribed'}</span><Toggle checked={!lead[key]} onChange={(v) => save.mutate({ [key]: !v })} label={label} /></span>
    </div>
  );
  return (
    <div className="card p-4">
      <h3 className="mb-1 text-sm font-semibold">Marketing consent</h3>
      {row('Bulk email', 'emailOptOut')}
      {row('Bulk WhatsApp', 'waOptOut')}
      <p className="mt-1 text-xs text-slate-400">Personal one-to-one messages are always allowed.</p>
    </div>
  );
}

export default function LeadDetail() {
  const { id } = useParams<{ id: string }>();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { can } = useAuth();
  const { data: stages } = useStages();
  const { data: users } = useUsers();
  const [editing, setEditing] = useState(false);
  const [taskModal, setTaskModal] = useState<{ open: boolean; task?: Task }>({ open: false });
  const { data: lead, isLoading, error } = useQuery({ queryKey: ['lead', id], queryFn: () => get<Lead>(`/leads/${id}`) });
  const { data: tasks } = useQuery({ queryKey: ['tasks', 'lead', id], queryFn: () => get<Task[]>(`/tasks${qs({ leadId: id, status: 'ALL' })}`) });

  const refresh = () => { qc.invalidateQueries({ queryKey: ['lead', id] }); qc.invalidateQueries({ queryKey: ['activities', id] }); qc.invalidateQueries({ queryKey: ['leads'] }); qc.invalidateQueries({ queryKey: ['tasks'] }); };
  const update = useMutation({ mutationFn: (body: Record<string, unknown>) => patch(`/leads/${id}`, body), onSuccess: () => { refresh(); toast.success('Lead updated'); } });
  const call = useMutation({
    mutationFn: () => post<{ mode: string }>(`/leads/${id}/call`),
    onSuccess: (r) => {
      if (r.mode === 'twilio') toast.success('Calling your phone… pick up to connect to the lead. The call is logged automatically.');
      else { window.location.href = `tel:${lead!.phone}`; toast.info('Dialing from your device — log the outcome in the “Log call” tab.'); }
    },
  });
  const { data: customFields } = useCustomFields();
  const remove = useMutation({ mutationFn: () => del(`/leads/${id}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ['leads'] }); toast.success('Lead deleted'); nav('/leads'); } });

  if (isLoading) return <PageLoader />;
  if (error || !lead) return <Empty title="Lead not found" hint={(error as Error)?.message} action={<Link to="/leads" className="btn-secondary">Back to leads</Link>} />;

  const currentIdx = stages?.findIndex((s) => s.id === lead.stageId) ?? -1;
  const openTasks = tasks?.filter((t) => t.status === 'OPEN') ?? [];
  const doneTasks = tasks?.filter((t) => t.status === 'DONE') ?? [];
  const tone = scoreTone(lead.score);

  const info: [any, string, React.ReactNode][] = [
    [Mail, 'Email', lead.email ? <a href={`mailto:${lead.email}`} className="text-brand-600 hover:underline">{lead.email}</a> : null],
    [Phone, 'Phone', lead.phone ? <a href={`tel:${lead.phone}`} className="text-brand-600 hover:underline">{lead.phone}</a> : null],
    [Building2, 'Company', [lead.jobTitle, lead.company].filter(Boolean).join(' at ') || null],
    [MapPin, 'Location', [lead.city, lead.country].filter(Boolean).join(', ') || null],
    [Globe, 'Website', lead.website ? <a href={lead.website.startsWith('http') ? lead.website : `https://${lead.website}`} target="_blank" rel="noreferrer" className="text-brand-600 hover:underline">{lead.website}</a> : null],
    [TrendingUp, 'Source', `${lead.source}${lead.campaign ? ` · ${lead.campaign}` : ''}`],
    [Calendar, 'Created', dateTime(lead.createdAt)],
  ];

  return (
    <>
      <Link to="/leads" className="mb-3 inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft size={14} /> Leads</Link>

      <div className="card p-5">
        <div className="flex flex-wrap items-start gap-4">
          <Avatar name={fullName(lead)} size={56} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight">{fullName(lead)}</h1>
              <span className={clsx('rounded-md px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', tone.cls)}>{tone.label} · {lead.score}</span>
              <SlaChip lead={lead} />
              {lead.tags.map((t) => <Badge key={t}>{t}</Badge>)}
            </div>
            <p className="mt-0.5 text-sm text-slate-500">{[lead.jobTitle, lead.company].filter(Boolean).join(' · ') || 'No company info'}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {lead.phone && <button onClick={() => call.mutate()} disabled={call.isPending} className="btn-secondary btn-sm"><Phone size={14} /> Call</button>}
              {lead.email && <a href={`mailto:${lead.email}`} className="btn-secondary btn-sm"><Mail size={14} /> Mail client</a>}
              {lead.phone && <Link to={`/inbox?lead=${lead.id}`} className="btn-secondary btn-sm"><MessageCircle size={14} /> WhatsApp</Link>}
              <button className="btn-secondary btn-sm" onClick={() => setTaskModal({ open: true })}><CheckSquare size={14} /> Task</button>
              <button className="btn-secondary btn-sm" onClick={() => setEditing(true)}><Pencil size={14} /> Edit</button>
              {can('ADMIN', 'MANAGER') && <button className="btn-sm btn text-red-600 hover:bg-red-50" onClick={() => confirm('Delete this lead and all its history?') && remove.mutate()}><Trash2 size={14} /></button>}
            </div>
          </div>
          <div className="text-right">
            <p className="text-xs text-slate-500">Deal value</p>
            <p className="text-2xl font-semibold tabular-nums">{money(lead.value)}</p>
            <p className="mt-1 text-xs text-slate-400">Last activity {ago(lead.lastActivityAt)}</p>
          </div>
        </div>

        {/* Stage path */}
        <div className="mt-5 flex overflow-x-auto rounded-lg ring-1 ring-slate-200">
          {stages?.map((s, i) => {
            const active = s.id === lead.stageId;
            const passed = currentIdx > i && s.type === 'OPEN';
            return (
              <button key={s.id} disabled={update.isPending} onClick={() => !active && update.mutate({ stageId: s.id })}
                className={clsx('relative flex min-w-[110px] flex-1 items-center justify-center gap-1 px-3 py-2 text-xs font-medium transition', i > 0 && 'border-l border-slate-200',
                  active ? 'text-white' : passed ? 'bg-slate-50 text-slate-700' : 'bg-white text-slate-500 hover:bg-slate-50')}
                style={active ? { background: s.color } : undefined} title={`Move to ${s.name}`}>
                {passed && <Check size={12} />}{s.name}
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[300px_1fr_340px]">
        <div className="space-y-4">
          <div className="card p-4">
            <h3 className="mb-3 text-sm font-semibold">Details</h3>
            <dl className="space-y-3">
              {info.map(([Icon, label, val]) => (
                <div key={label} className="flex gap-2.5 text-sm">
                  <Icon size={15} className="mt-0.5 shrink-0 text-slate-400" />
                  <div className="min-w-0"><dt className="text-xs text-slate-400">{label}</dt><dd className="break-words text-slate-700">{val || <span className="text-slate-300">—</span>}</dd></div>
                </div>
              ))}
            </dl>
          </div>
          {!!customFields?.length && (
            <div className="card p-4">
              <h3 className="mb-3 text-sm font-semibold">Additional info</h3>
              <dl className="space-y-2.5">
                {customFields.map((cf) => (
                  <div key={cf.id} className="text-sm"><dt className="text-xs text-slate-400">{cf.label}</dt><dd className="break-words text-slate-700">{formatCustom(cf, lead.custom?.[cf.key]) ?? <span className="text-slate-300">—</span>}</dd></div>
                ))}
              </dl>
            </div>
          )}
          <div className="card p-4">
            <h3 className="mb-2 text-sm font-semibold">Owner</h3>
            {can('ADMIN', 'MANAGER') ? (
              <select className="input" value={lead.ownerId ?? ''} onChange={(e) => update.mutate({ ownerId: e.target.value || null })}>
                <option value="">Unassigned</option>{users?.filter((u) => u.active || u.id === lead.ownerId).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            ) : <div className="flex items-center gap-2 text-sm">{lead.owner && <Avatar name={lead.owner.name} size={24} />}{lead.owner?.name ?? 'Unassigned'}</div>}
          </div>
          <Consent lead={lead} />
        </div>

        <div className="min-w-0">
          <Composer lead={lead} />
          <Timeline leadId={lead.id} />
        </div>

        <div className="space-y-4">
          <div className="card">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
              <h3 className="text-sm font-semibold">Tasks <span className="font-normal text-slate-400">({openTasks.length} open)</span></h3>
              <button className="btn-ghost btn-sm" onClick={() => setTaskModal({ open: true })}><Plus size={14} /> Add</button>
            </div>
            {!tasks?.length ? <p className="px-4 py-6 text-center text-sm text-slate-400">No tasks scheduled</p> : (
              <div className="divide-y divide-slate-100">{[...openTasks, ...doneTasks.slice(0, 5)].map((t) => <TaskRow key={t.id} task={t} showLead={false} showAssignee onEdit={(task) => setTaskModal({ open: true, task })} />)}</div>
            )}
          </div>
          <div className="card p-4">
            <h3 className="mb-2 text-sm font-semibold">Lead score</h3>
            <div className="flex items-center gap-3">
              <div className="relative h-2 flex-1 rounded-full bg-slate-100"><div className="h-2 rounded-full bg-gradient-to-r from-sky-400 via-amber-400 to-rose-500" style={{ width: `${lead.score}%` }} /></div>
              <ScoreBadge score={lead.score} />
            </div>
            <p className="mt-2 text-xs text-slate-500">Calculated from profile completeness, fit and engagement. <Link to="/settings?tab=scoring" className="text-brand-600 hover:underline">Edit rules</Link></p>
          </div>
        </div>
      </div>

      <LeadFormModal open={editing} onClose={() => setEditing(false)} lead={lead} />
      <TaskModal open={taskModal.open} task={taskModal.task} leadId={lead.id} defaultAssigneeId={lead.ownerId} onClose={() => { setTaskModal({ open: false }); refresh(); }} />
    </>
  );
}
