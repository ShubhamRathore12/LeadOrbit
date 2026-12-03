// Delivery report for a campaign: how many messages were delivered, opened, bounced or failed — and why.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { AlertTriangle, Download, Info, RotateCcw, Search } from 'lucide-react';
import { downloadFile, get, post, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useDebounced } from '../lib/hooks';
import { ago } from '../lib/format';
import { Badge, Modal, PageLoader } from './ui';
import type { Campaign, DeliveryReport as Report, DeliveryStatus } from '../lib/types';

export const STATUS_STYLE: Record<DeliveryStatus, { label: string; cls: string; bar: string }> = {
  QUEUED: { label: 'Queued', cls: '!bg-slate-50 !text-slate-600', bar: 'bg-slate-300' },
  SENDING: { label: 'Sending', cls: '!bg-amber-50 !text-amber-700', bar: 'bg-amber-400' },
  SENT: { label: 'Delivered', cls: '!bg-emerald-50 !text-emerald-700', bar: 'bg-emerald-500' },
  DELIVERED: { label: 'Delivered', cls: '!bg-emerald-50 !text-emerald-700', bar: 'bg-emerald-500' },
  OPENED: { label: 'Opened', cls: '!bg-sky-50 !text-sky-700', bar: 'bg-sky-500' },
  READ: { label: 'Read', cls: '!bg-sky-50 !text-sky-700', bar: 'bg-sky-500' },
  BOUNCED: { label: 'Bounced', cls: '!bg-orange-50 !text-orange-700', bar: 'bg-orange-500' },
  FAILED: { label: 'Failed', cls: '!bg-rose-50 !text-rose-700', bar: 'bg-rose-500' },
  SKIPPED: { label: 'Skipped', cls: '!bg-slate-50 !text-slate-500', bar: 'bg-slate-200' },
};

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 0);

/** Stacked bar: delivered (incl. opened) · bounced · failed · pending. */
export function DeliveryBar({ c, className }: { c: Campaign; className?: string }) {
  const total = c.deliveredCount + c.bouncedCount + c.failedCount + c.queuedCount || 1;
  const opened = Math.min(c.openCount, c.deliveredCount);
  const seg = [
    { n: opened, cls: 'bg-sky-500', t: 'opened' },
    { n: c.deliveredCount - opened, cls: 'bg-emerald-500', t: 'delivered' },
    { n: c.bouncedCount, cls: 'bg-orange-500', t: 'bounced' },
    { n: c.failedCount, cls: 'bg-rose-500', t: 'failed' },
    { n: c.queuedCount, cls: 'bg-slate-200 dark:bg-slate-300', t: 'pending' },
  ];
  return (
    <div className={clsx('flex h-1.5 w-full overflow-hidden rounded-full bg-slate-100', className)} title={seg.filter((s) => s.n).map((s) => `${s.n} ${s.t}`).join(' · ')}>
      {seg.map((s) => s.n > 0 && <div key={s.t} className={clsx(s.cls, 'h-full transition-all')} style={{ width: `${(s.n / total) * 100}%` }} />)}
    </div>
  );
}

const FILTERS = [
  { key: '', label: 'All' }, { key: 'delivered', label: 'Delivered' }, { key: 'opened', label: 'Opened' },
  { key: 'bounced', label: 'Bounced' }, { key: 'failed', label: 'Failed' }, { key: 'pending', label: 'Pending' }, { key: 'skipped', label: 'Skipped' },
];

export default function DeliveryReport({ campaignId, onClose }: { campaignId: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const dq = useDebounced(q, 250);
  useEffect(() => { setStatus(''); setQ(''); setPage(1); }, [campaignId]);
  useEffect(() => setPage(1), [status, dq]);

  const { data, isLoading } = useQuery({
    queryKey: ['campaign-report', campaignId, status, dq, page],
    queryFn: () => get<Report>(`/campaigns/${campaignId}/report${qs({ status, q: dq, page, pageSize: 50 })}`),
    enabled: !!campaignId,
    refetchInterval: (query) => (query.state.data?.campaign.status === 'SENDING' ? 2000 : false),
  });
  const retry = useMutation({
    mutationFn: () => post<{ retrying: number }>(`/campaigns/${campaignId}/retry-failed`),
    onSuccess: (r) => { toast.success(`Retrying ${r.retrying} failed message${r.retrying === 1 ? '' : 's'}`); qc.invalidateQueries({ queryKey: ['campaign-report'] }); qc.invalidateQueries({ queryKey: ['campaigns'] }); },
  });

  const c = data?.campaign;
  const n = data?.counts;
  const email = c?.channel === 'EMAIL';
  const recipients = n ? Object.values(n).reduce((a, b) => a + b, 0) - n.SKIPPED : 0;
  const attempted = c ? c.deliveredCount + c.bouncedCount + c.failedCount : 0;
  const cards = c && n ? [
    { label: 'Recipients', value: recipients, sub: c.skippedCount ? `${c.skippedCount} skipped (unsubscribed / bounced before)` : 'all reachable' },
    { label: 'Delivered', value: c.deliveredCount, sub: `${pct(c.deliveredCount, attempted)}% delivery rate`, tone: 'text-emerald-600' },
    { label: email ? 'Opened' : 'Read', value: c.openCount, sub: `${pct(c.openCount, c.deliveredCount)}% of delivered`, tone: 'text-sky-600' },
    { label: 'Bounced', value: c.bouncedCount, sub: email ? 'rejected after sending' : 'n/a for WhatsApp', tone: c.bouncedCount ? 'text-orange-600' : '' },
    { label: 'Failed', value: c.failedCount, sub: c.failedCount ? 'see reasons below' : 'none', tone: c.failedCount ? 'text-rose-600' : '' },
    { label: 'Pending', value: c.queuedCount, sub: c.status === 'PAUSED' ? 'paused' : c.queuedCount ? 'in the queue' : 'done' },
  ] : [];

  return (
    <Modal open={!!campaignId} onClose={onClose} size="xl"
      title={<div className="min-w-0"><p className="truncate">{c?.name ?? 'Delivery report'}</p>{c && <p className="text-xs font-normal text-slate-500">{email ? 'Email' : 'WhatsApp'} · {c.sentAt ? `finished ${ago(c.sentAt)}` : `started ${ago(c.createdAt)}`}</p>}</div>}
      footer={<>
        {c && can('ADMIN', 'MANAGER') && c.failedCount > 0 && c.status !== 'SENDING' && (
          <button className="btn-secondary mr-auto" disabled={retry.isPending} onClick={() => confirm(`Send the ${c.failedCount} failed message(s) again?`) && retry.mutate()}><RotateCcw size={14} /> Retry failed</button>
        )}
        <button className="btn-secondary" disabled={!c} onClick={() => c && downloadFile(`/campaigns/${c.id}/report.csv`, `${c.name.replace(/[^\w.-]+/g, '_')}-delivery-report.csv`)}><Download size={14} /> Export CSV</button>
        <button className="btn-primary" onClick={onClose}>Done</button>
      </>}>
      {isLoading || !c || !n ? <PageLoader /> : (
        <div className="space-y-4">
          {c.status === 'PAUSED' && c.pauseReason && (
            <div className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-800"><AlertTriangle size={16} className="mt-0.5 shrink-0" /><span><b>Paused:</b> {c.pauseReason} Resume it from the campaigns list when ready — nobody gets a duplicate.</span></div>
          )}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {cards.map((k) => (
              <div key={k.label} className="rounded-xl p-3 ring-1 ring-slate-200">
                <p className="text-xs font-medium text-slate-500">{k.label}</p>
                <p className={clsx('mt-0.5 text-2xl font-semibold tabular-nums', k.tone)}>{k.value}</p>
                <p className="truncate text-[11px] text-slate-500" title={k.sub}>{k.sub}</p>
              </div>
            ))}
          </div>
          <DeliveryBar c={c} className="!h-2" />
          {email && (
            <p className="flex items-start gap-1.5 text-xs text-slate-500"><Info size={13} className="mt-0.5 shrink-0" />
              <span><b>Delivered</b> = accepted by the recipient’s mail server and not bounced. Bounce notices can arrive minutes later and are picked up from the sending inbox automatically; bounced addresses are excluded from future campaigns. Opens use a tracking pixel, so clients that block images undercount them.</span>
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-1">
              {FILTERS.map((f) => (
                <button key={f.key} onClick={() => setStatus(f.key)} className={clsx('rounded-lg px-2.5 py-1 text-xs font-medium transition', status === f.key ? 'bg-brand-600 text-white' : 'text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50')}>{f.label}</button>
              ))}
            </div>
            <label className="relative ml-auto w-full sm:w-56">
              <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input className="input !py-1.5 pl-8 text-sm" placeholder={email ? 'Search email address' : 'Search phone'} value={q} onChange={(e) => setQ(e.target.value)} />
            </label>
          </div>

          <div className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
            <table className="w-full text-sm">
              <thead className="bg-slate-50"><tr><th className="th">Recipient</th><th className="th">Status</th><th className="th text-right">Tries</th><th className="th">When</th><th className="th">Details</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((d) => {
                  const s = STATUS_STYLE[d.status];
                  const when = d.bouncedAt ?? d.failedAt ?? d.openedAt ?? d.deliveredAt ?? d.sentAt ?? d.updatedAt;
                  return (
                    <tr key={d.id}>
                      <td className="td">
                        {d.lead ? <Link to={`/leads/${d.lead.id}`} className="font-medium hover:underline">{`${d.lead.firstName} ${d.lead.lastName}`.trim()}</Link> : <span className="text-slate-400">Deleted lead</span>}
                        <p className="text-xs text-slate-500">{d.to}</p>
                      </td>
                      <td className="td"><Badge className={s.cls}>{s.label}</Badge></td>
                      <td className="td text-right tabular-nums text-slate-500">{d.attempts || '—'}</td>
                      <td className="td whitespace-nowrap text-slate-500">{ago(when)}</td>
                      <td className="td max-w-[22rem]"><p className={clsx('line-clamp-2 text-xs', d.status === 'FAILED' || d.status === 'BOUNCED' ? 'text-rose-600' : 'text-slate-500')} title={d.error ?? ''}>{d.error ?? (d.openedAt && email ? 'Opened' : '')}</p></td>
                    </tr>
                  );
                })}
                {!data.items.length && <tr><td className="td py-10 text-center text-slate-500" colSpan={5}>Nothing here.</td></tr>}
              </tbody>
            </table>
          </div>
          {data.total > 50 && (
            <div className="flex items-center justify-end gap-2 text-sm text-slate-500">
              <span>{(page - 1) * 50 + 1}–{Math.min(page * 50, data.total)} of {data.total}</span>
              <button className="btn-secondary btn-sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
              <button className="btn-secondary btn-sm" disabled={page * 50 >= data.total} onClick={() => setPage(page + 1)}>Next</button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
