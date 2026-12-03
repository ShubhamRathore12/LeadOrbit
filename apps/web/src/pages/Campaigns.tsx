import clsx from 'clsx';
import { useAuth } from '../lib/auth';
import { UpgradeNote } from '../components/Plan';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BarChart3, Mail, Megaphone, MessageCircle, Pause, Play, Plus, Send, Server, Trash2, Users } from 'lucide-react';
import DeliveryReport, { DeliveryBar } from '../components/DeliveryReport';
import { del, get, post } from '../lib/api';
import { useDebounced, useFacets, useStages, useUsers } from '../lib/hooks';
import MessageComposer, { draftPayload, draftValid, emptyDraft, type MessageDraft } from '../components/MessageComposer';
import { ago } from '../lib/format';
import { Badge, Empty, Field, Modal, PageHeader, PageLoader } from '../components/ui';
import type { Campaign, QueueHealth } from '../lib/types';

function NewCampaign({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: stages } = useStages();
  const { data: users } = useUsers();
  const { data: facets } = useFacets();
  const [name, setName] = useState('');
  const [draft, setDraft] = useState<MessageDraft>(emptyDraft());
  const [filters, setFilters] = useState<Record<string, string>>({});
  const df = useDebounced(JSON.stringify(filters), 250);
  const { data: audience } = useQuery({ queryKey: ['audience', draft.channel, df], queryFn: () => post<{ count: number; optedOut: number }>('/campaigns/audience', { channel: draft.channel, filters: JSON.parse(df) }), enabled: open });
  useEffect(() => { if (open) { setName(''); setFilters({}); setDraft(emptyDraft()); } }, [open]);

  const create = useMutation({
    mutationFn: async (sendNow: boolean) => {
      const c = await post<Campaign>('/campaigns', { name, filters: Object.fromEntries(Object.entries(filters).filter(([, v]) => v)), ...draftPayload(draft) });
      if (sendNow) await post(`/campaigns/${c.id}/send`);
      return sendNow;
    },
    onSuccess: (sent) => { qc.invalidateQueries({ queryKey: ['campaigns'] }); toast.success(sent ? 'Campaign is sending' : 'Draft saved'); onClose(); },
  });
  const setF = (k: string) => (e: React.ChangeEvent<HTMLSelectElement | HTMLInputElement>) => setFilters({ ...filters, [k]: e.target.value });
  const valid = !!name && draftValid(draft);

  return (
    <Modal open={open} onClose={onClose} size="lg" title="New campaign"
      footer={<>
        <button className="btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn-secondary" disabled={!valid || create.isPending} onClick={() => create.mutate(false)}>Save draft</button>
        <button className="btn-primary" disabled={!valid || !audience?.count || create.isPending} onClick={() => confirm(`Send to ${audience?.count} lead(s) now?`) && create.mutate(true)}><Send size={14} /> Send to {audience?.count ?? 0}</button>
      </>}>
      <div className="space-y-4">
        <Field label="Campaign name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Diwali offer — warm leads" autoFocus /></Field>
        <MessageComposer draft={draft} onChange={setDraft} open={open} />
        <div>
          <p className="label">Audience</p>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
            <select className="input" value={filters.stageId ?? ''} onChange={setF('stageId')}><option value="">Any stage</option>{stages?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            <select className="input" value={filters.source ?? ''} onChange={setF('source')}><option value="">Any source</option>{facets?.sources.map((s) => <option key={s}>{s}</option>)}</select>
            <select className="input" value={filters.tag ?? ''} onChange={setF('tag')}><option value="">Any tag</option>{facets?.tags.map((s) => <option key={s}>{s}</option>)}</select>
            <select className="input" value={filters.ownerId ?? ''} onChange={setF('ownerId')}><option value="">Any owner</option>{users?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
            <input className="input" type="number" placeholder="Min score" value={filters.minScore ?? ''} onChange={setF('minScore')} />
            <input className="input" type="number" placeholder="Max score" value={filters.maxScore ?? ''} onChange={setF('maxScore')} />
          </div>
          <p className="mt-2 flex items-center gap-1.5 text-sm text-slate-600"><Users size={14} /> <b>{audience?.count ?? '…'}</b> lead(s) will receive it{audience?.optedOut ? <span className="text-slate-400"> · {audience.optedOut} unsubscribed, skipped</span> : null}</p>
        </div>
      </div>
    </Modal>
  );
}

export default function Campaigns() {
  const qc = useQueryClient();
  const { hasFeature } = useAuth();
  const allowed = hasFeature('campaigns');
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const { data: queue } = useQuery({ queryKey: ['campaign-queue'], enabled: allowed, queryFn: () => get<QueueHealth>('/campaigns/queue'), refetchInterval: 10_000, retry: false });
  const { data, isLoading } = useQuery({ queryKey: ['campaigns'], enabled: allowed, queryFn: () => get<Campaign[]>('/campaigns'), refetchInterval: (q) => (q.state.data?.some((c) => c.status === 'SENDING') ? 2000 : false) });
  const send = useMutation({ mutationFn: (id: string) => post(`/campaigns/${id}/send`), onSuccess: () => qc.invalidateQueries({ queryKey: ['campaigns'] }) });
  const pause = useMutation({ mutationFn: (id: string) => post(`/campaigns/${id}/pause`), onSuccess: () => { qc.invalidateQueries({ queryKey: ['campaigns'] }); toast.success('Campaign paused. Resume any time and it carries on where it stopped.'); } });
  const remove = useMutation({ mutationFn: (id: string) => del(`/campaigns/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['campaigns'] }) });
  const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : 0);

  if (!allowed) return (<><PageHeader title="Campaigns" subtitle="Bulk Email and WhatsApp to smart segments of your leads" /><UpgradeNote feature="Bulk campaigns" /></>);
  return (
    <>
      <PageHeader title="Campaigns" subtitle="Bulk Email and WhatsApp to smart segments of your leads" actions={<>
        {queue && (
          <span className={clsx('hidden items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium ring-1 sm:inline-flex', queue.connected ? 'text-slate-600 ring-slate-200' : 'bg-rose-50 text-rose-700 ring-rose-200')}
            title={queue.queues.map((q) => `${q.queue}: ${q.ready} waiting · ${q.retrying} retrying · ${q.dead} dead-lettered · ${q.consumers} worker(s)`).join('\n')}>
            <Server size={13} /><span className={clsx('h-1.5 w-1.5 rounded-full', queue.connected ? 'bg-emerald-500' : 'bg-rose-500')} />
            {queue.driver === 'rabbitmq' ? (queue.connected ? 'RabbitMQ connected' : 'RabbitMQ reconnecting…') : 'In-process queue'}
          </span>
        )}
        <button className="btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> New campaign</button>
      </>} />
      {isLoading ? <PageLoader /> : !data?.length ? (
        <div className="card"><Empty icon={<Megaphone />} title="No campaigns yet" hint="Nurture cold leads, announce offers, or re-engage stale leads in a few clicks." action={<button className="btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> Create campaign</button>} /></div>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-50"><tr><th className="th">Campaign</th><th className="th">Status</th><th className="th min-w-[9rem]">Progress</th><th className="th text-right">Delivered</th><th className="th text-right">Opened</th><th className="th text-right">Bounced</th><th className="th text-right">Failed</th><th className="th" /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {data.map((c) => (
                <tr key={c.id} className={clsx(c.status !== 'DRAFT' && 'cursor-pointer hover:bg-slate-50/60')} onClick={() => c.status !== 'DRAFT' && setReport(c.id)}>
                  <td className="td"><div className="flex items-center gap-2.5">{c.channel === 'EMAIL' ? <Mail size={16} className="shrink-0 text-sky-600" /> : <MessageCircle size={16} className="shrink-0 text-green-600" />}<div className="min-w-0"><p className="truncate font-medium">{c.name}</p><p className="truncate text-xs text-slate-500" title={c.pauseReason ?? ''}>{c.sentAt ? `Sent ${ago(c.sentAt)}` : `Created ${ago(c.createdAt)}`}{c.status === 'PAUSED' && ` · ${c.pauseReason ?? 'paused'}`}</p></div></div></td>
                  <td className="td"><Badge className={c.status === 'SENT' ? '!bg-emerald-50 !text-emerald-700' : c.status === 'SENDING' ? '!bg-amber-50 !text-amber-700' : c.status === 'PAUSED' ? '!bg-sky-50 !text-sky-700' : c.status === 'FAILED' ? '!bg-rose-50 !text-rose-700' : ''}>{c.status.toLowerCase()}</Badge></td>
                  <td className="td">{c.status === 'DRAFT' ? <span className="text-xs text-slate-400">not sent</span> : <>
                    <DeliveryBar c={c} />
                    <p className="mt-1 text-[11px] tabular-nums text-slate-500">{c.audience - c.skippedCount - c.queuedCount}/{c.audience - c.skippedCount} processed{c.skippedCount ? ` · ${c.skippedCount} skipped` : ''}</p>
                  </>}</td>
                  <td className="td text-right tabular-nums">{c.status === 'DRAFT' ? '—' : <>{c.deliveredCount}<span className="ml-1 text-xs text-slate-400">{pct(c.deliveredCount, c.deliveredCount + c.bouncedCount + c.failedCount)}%</span></>}</td>
                  <td className="td text-right tabular-nums">{c.status === 'DRAFT' ? '—' : <>{c.openCount}<span className="ml-1 text-xs text-slate-400">{pct(c.openCount, c.deliveredCount)}%</span></>}</td>
                  <td className={clsx('td text-right tabular-nums', c.bouncedCount ? 'text-orange-600' : 'text-slate-400')}>{c.channel === 'EMAIL' ? c.bouncedCount : '—'}</td>
                  <td className={clsx('td text-right tabular-nums', c.failedCount ? 'text-rose-600' : 'text-slate-400')}>{c.failedCount}</td>
                  <td className="td whitespace-nowrap text-right" onClick={(e) => e.stopPropagation()}>
                    {c.status !== 'DRAFT' && <button className="btn-ghost btn-sm" onClick={() => setReport(c.id)} title="Delivery report"><BarChart3 size={13} /> Report</button>}
                    {c.status === 'DRAFT' && <button className="btn-primary btn-sm" onClick={() => confirm('Send this campaign now?') && send.mutate(c.id)}><Send size={13} /> Send</button>}
                    {c.status === 'SENDING' && <button className="btn-secondary btn-sm" onClick={() => pause.mutate(c.id)}><Pause size={13} /> Pause</button>}
                    {c.status === 'PAUSED' && <button className="btn-primary btn-sm" onClick={() => send.mutate(c.id)}><Play size={13} /> Resume</button>}
                    {c.status !== 'SENDING' && <button className="btn-ghost btn-sm hover:text-red-600" onClick={() => confirm('Delete campaign?') && remove.mutate(c.id)}><Trash2 size={13} /></button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <NewCampaign open={open} onClose={() => setOpen(false)} />
      <DeliveryReport campaignId={report} onClose={() => setReport(null)} />
    </>
  );
}
