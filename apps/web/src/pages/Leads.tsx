import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, Bookmark, ChevronLeft, ChevronRight, Download, Filter, Mail, MessageCircle, Plus, Search, Trash2, Upload, Users, X } from 'lucide-react';
import BulkMessageModal from '../components/BulkMessageModal';
import { del, downloadFile, get, post, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useCustomFields, useDebounced, useFacets, useStages, useUsers, useViews } from '../lib/hooks';
import { formatCustom } from '../components/CustomFieldInput';
import { ago, fullName, money } from '../lib/format';
import { SlaChip } from '../components/Sla';
import { Avatar, Badge, Empty, PageHeader, PageLoader, ScoreBadge, StageBadge } from '../components/ui';
import LeadFormModal from '../components/LeadFormModal';
import ImportModal from '../components/ImportModal';
import type { Lead, Paged } from '../lib/types';

export default function Leads() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const q = useDebounced(search, 300);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showNew, setShowNew] = useState(false);
  const [bulkMsg, setBulkMsg] = useState<'EMAIL' | 'WHATSAPP' | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const { data: stages } = useStages();
  const { data: users } = useUsers();
  const { data: facets } = useFacets();
  const { data: customFields } = useCustomFields();
  const { data: views } = useViews();
  const listFields = customFields?.filter((c) => c.showInList) ?? [];
  const saveView = useMutation({
    mutationFn: (v: { name: string; shared: boolean }) => post('/views', { ...v, filters: Object.fromEntries([...params.entries()].filter(([k]) => k !== 'page').concat(search ? [['q', search]] : [])) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['views'] }); toast.success('View saved'); },
  });
  const deleteView = useMutation({ mutationFn: (id: string) => del(`/views/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['views'] }) });
  const applyView = (id: string) => {
    const v = views?.find((x) => x.id === id);
    if (!v) return;
    setParams(new URLSearchParams({ ...v.filters, view: v.id }), { replace: true });
    setSearch(v.filters.q ?? '');
  };

  const filters = {
    stageId: params.get('stageId') ?? '', source: params.get('source') ?? '', ownerId: params.get('ownerId') ?? '', tag: params.get('tag') ?? '',
    minScore: params.get('minScore') ?? '', maxScore: params.get('maxScore') ?? '', sla: params.get('sla') ?? '',
    sort: params.get('sort') ?? 'createdAt', order: params.get('order') ?? 'desc', page: Number(params.get('page') ?? 1),
  };
  const setFilter = (k: string, v: string) => { const p = new URLSearchParams(params); v ? p.set(k, v) : p.delete(k); if (k !== 'page') { p.delete('page'); p.delete('view'); } setParams(p, { replace: true }); setSelected(new Set()); };
  const activeFilters = ['stageId', 'source', 'ownerId', 'tag', 'minScore', 'maxScore', 'sla'].filter((k) => (filters as any)[k]);

  const query = { ...filters, q, pageSize: 25 };
  const { data, isLoading, isFetching } = useQuery({ queryKey: ['leads', query], queryFn: () => get<Paged<Lead>>(`/leads${qs(query)}`), placeholderData: keepPreviousData });

  const bulk = useMutation({
    mutationFn: (b: { action: string; value?: string | null }) => post('/leads/bulk', { ids: [...selected], ...b }),
    onSuccess: (r) => { toast.success(`Updated ${r.affected} lead(s)`); setSelected(new Set()); qc.invalidateQueries({ queryKey: ['leads'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); },
  });

  const sortBy = (col: string) => {
    const p = new URLSearchParams(params);
    p.set('sort', col); p.set('order', filters.sort === col && filters.order === 'desc' ? 'asc' : 'desc');
    setParams(p, { replace: true });
  };
  const SortTh = ({ col, children, className }: { col: string; children: React.ReactNode; className?: string }) => (
    <th className={clsx('th cursor-pointer select-none hover:text-slate-800', className)} onClick={() => sortBy(col)}>
      <span className="inline-flex items-center gap-1">{children}{filters.sort === col && (filters.order === 'desc' ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}</span>
    </th>
  );

  const items = data?.items ?? [];
  const allChecked = items.length > 0 && items.every((l) => selected.has(l.id));
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <>
      <PageHeader title="Leads" subtitle={data ? `${data.total.toLocaleString()} lead${data.total === 1 ? '' : 's'}` : ' '}
        actions={<>
          <button className="btn-secondary" onClick={() => downloadFile(`/leads/export${qs({ ...filters, q })}`, 'leads.csv').catch((e) => toast.error(e.message))}><Download size={16} /> Export</button>
          {can('ADMIN', 'MANAGER') && <button className="btn-secondary" onClick={() => setShowImport(true)}><Upload size={16} /> Import</button>}
          <button className="btn-primary" onClick={() => setShowNew(true)}><Plus size={16} /> New lead</button>
        </>} />

      <div className="card">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3">
          <div className="relative min-w-[220px] flex-1">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className="input pl-9" placeholder="Search name, email, phone, company…" value={search} onChange={(e) => { setSearch(e.target.value); setFilter('page', ''); }} />
          </div>
          <div className="flex items-center gap-1">
            <select className="input w-auto" value={params.get('view') ?? ''} onChange={(e) => e.target.value ? applyView(e.target.value) : (setParams({}, { replace: true }), setSearch(''))}>
              <option value="">All leads</option>
              {views?.map((v) => <option key={v.id} value={v.id}>{v.shared ? '👥 ' : '★ '}{v.name}</option>)}
            </select>
            {params.get('view') && views?.find((v) => v.id === params.get('view'))?.mine && <button className="btn-ghost p-1.5 hover:text-red-600" title="Delete view" onClick={() => { deleteView.mutate(params.get('view')!); setParams({}, { replace: true }); }}><Trash2 size={14} /></button>}
            <button className="btn-ghost p-1.5" title="Save current filters as a view" onClick={() => { const name = prompt('Name this view (e.g. Hot Google Ads leads)'); if (name) saveView.mutate({ name, shared: can('ADMIN', 'MANAGER') && confirm('Share this view with the whole team?') }); }}><Bookmark size={15} /></button>
          </div>
          <select className="input w-auto" value={filters.stageId} onChange={(e) => setFilter('stageId', e.target.value)}>
            <option value="">All stages</option>{stages?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          {can('ADMIN', 'MANAGER') && (
            <select className="input w-auto" value={filters.ownerId} onChange={(e) => setFilter('ownerId', e.target.value)}>
              <option value="">All owners</option><option value="unassigned">Unassigned</option>{users?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          )}
          <select className="input w-auto" value={filters.sla} onChange={(e) => setFilter('sla', e.target.value)} title="First-response SLA">
            <option value="">Any response status</option><option value="pending">Awaiting first response</option><option value="breached">SLA breached</option><option value="met">Responded</option>
          </select>
          <button className={clsx('btn-secondary', showFilters && 'ring-brand-500')} onClick={() => setShowFilters((v) => !v)}><Filter size={15} /> More {activeFilters.length > 0 && <span className="rounded-full bg-brand-600 px-1.5 text-[10px] text-white">{activeFilters.length}</span>}</button>
          {activeFilters.length > 0 && <button className="btn-ghost text-xs" onClick={() => { setParams({}, { replace: true }); setSearch(''); }}><X size={14} /> Clear</button>}
          {isFetching && !isLoading && <span className="text-xs text-slate-400">Updating…</span>}
        </div>
        {showFilters && (
          <div className="grid grid-cols-2 gap-3 border-b border-slate-100 bg-slate-50/50 p-3 md:grid-cols-4">
            <label><span className="label">Source</span><select className="input" value={filters.source} onChange={(e) => setFilter('source', e.target.value)}><option value="">Any</option>{facets?.sources.map((s) => <option key={s}>{s}</option>)}</select></label>
            <label><span className="label">Tag</span><select className="input" value={filters.tag} onChange={(e) => setFilter('tag', e.target.value)}><option value="">Any</option>{facets?.tags.map((s) => <option key={s}>{s}</option>)}</select></label>
            <label><span className="label">Min score</span><input type="number" className="input" value={filters.minScore} onChange={(e) => setFilter('minScore', e.target.value)} /></label>
            <label><span className="label">Max score</span><input type="number" className="input" value={filters.maxScore} onChange={(e) => setFilter('maxScore', e.target.value)} /></label>
          </div>
        )}

        {selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-brand-100 bg-brand-50 px-3 py-2 text-sm">
            <span className="font-medium text-brand-900">{selected.size} selected</span>
            <button className="btn-primary btn-sm" onClick={() => setBulkMsg('EMAIL')}><Mail size={14} /> Email</button>
            <button className="btn-secondary btn-sm" onClick={() => setBulkMsg('WHATSAPP')}><MessageCircle size={14} className="text-green-600" /> WhatsApp</button>
            <select className="input w-auto py-1.5" value="" onChange={(e) => e.target.value && bulk.mutate({ action: 'stage', value: e.target.value })}><option value="">Move to stage…</option>{stages?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            {can('ADMIN', 'MANAGER') && <select className="input w-auto py-1.5" value="" onChange={(e) => e.target.value && bulk.mutate({ action: 'assign', value: e.target.value === '__none' ? null : e.target.value })}><option value="">Assign to…</option><option value="__none">Unassign</option>{users?.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>}
            <button className="btn-secondary btn-sm" onClick={() => { const t = prompt('Tag to add'); if (t) bulk.mutate({ action: 'addTag', value: t }); }}>Add tag</button>
            {can('ADMIN', 'MANAGER') && <button className="btn-sm btn text-red-600 hover:bg-red-50" onClick={() => confirm(`Delete ${selected.size} lead(s)? This cannot be undone.`) && bulk.mutate({ action: 'delete' })}><Trash2 size={14} /> Delete</button>}
            <button className="btn-ghost btn-sm ml-auto" onClick={() => setSelected(new Set())}>Clear selection</button>
          </div>
        )}

        {isLoading ? <PageLoader /> : !items.length ? (
          <Empty icon={<Users />} title="No leads found" hint={q || activeFilters.length ? 'Try adjusting your search or filters.' : 'Create your first lead, import a CSV or publish a capture form.'} action={<button className="btn-primary" onClick={() => setShowNew(true)}><Plus size={16} /> New lead</button>} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50/80">
                <tr>
                  <th className="w-10 px-4"><input type="checkbox" checked={allChecked} onChange={() => setSelected(allChecked ? new Set() : new Set(items.map((l) => l.id)))} /></th>
                  <SortTh col="firstName">Lead</SortTh>
                  <th className="th">Stage</th>
                  <SortTh col="score">Score</SortTh>
                  <SortTh col="value" className="text-right">Value</SortTh>
                  <th className="th">Source</th>
                  <th className="th">Owner</th>
                  <th className="th">First response</th>
                  {listFields.map((cf) => <th key={cf.id} className="th">{cf.label}</th>)}
                  <SortTh col="lastActivityAt">Last activity</SortTh>
                  <SortTh col="createdAt">Created</SortTh>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {items.map((l) => (
                  <tr key={l.id} className={clsx('group hover:bg-slate-50/70', selected.has(l.id) && 'bg-brand-50/40')}>
                    <td className="px-4"><input type="checkbox" checked={selected.has(l.id)} onChange={() => { const s = new Set(selected); s.has(l.id) ? s.delete(l.id) : s.add(l.id); setSelected(s); }} /></td>
                    <td className="td">
                      <Link to={`/leads/${l.id}`} className="flex items-center gap-2.5">
                        <Avatar name={fullName(l)} size={32} />
                        <div className="min-w-0">
                          <p className="truncate font-medium text-slate-900 group-hover:text-brand-700">{fullName(l)}</p>
                          <p className="truncate text-xs text-slate-500">{[l.company, l.email ?? l.phone].filter(Boolean).join(' · ') || '—'}</p>
                        </div>
                        {l.tags.slice(0, 2).map((t) => <Badge key={t} className="hidden xl:inline-flex">{t}</Badge>)}
                      </Link>
                    </td>
                    <td className="td"><StageBadge stage={l.stage} /></td>
                    <td className="td"><ScoreBadge score={l.score} /></td>
                    <td className="td text-right tabular-nums">{l.value ? money(l.value) : '—'}</td>
                    <td className="td whitespace-nowrap text-slate-600">{l.source}</td>
                    <td className="td">{l.owner ? <span className="flex items-center gap-1.5"><Avatar name={l.owner.name} size={22} /><span className="truncate text-slate-700">{l.owner.name}</span></span> : <span className="text-slate-400">Unassigned</span>}</td>
                    <td className="td"><SlaChip lead={l} compact /></td>
                    {listFields.map((cf) => <td key={cf.id} className="td whitespace-nowrap text-slate-600">{formatCustom(cf, l.custom?.[cf.key]) ?? '—'}</td>)}
                    <td className={clsx('td whitespace-nowrap', !l.lastActivityAt || Date.now() - +new Date(l.lastActivityAt) > 7 * 864e5 ? 'text-amber-600' : 'text-slate-500')}>{ago(l.lastActivityAt)}</td>
                    <td className="td whitespace-nowrap text-slate-500">{ago(l.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data && data.total > data.pageSize && (
          <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-600">
            <span>Page {filters.page} of {totalPages}</span>
            <div className="flex gap-1">
              <button className="btn-secondary btn-sm" disabled={filters.page <= 1} onClick={() => setFilter('page', String(filters.page - 1))}><ChevronLeft size={14} /> Prev</button>
              <button className="btn-secondary btn-sm" disabled={filters.page >= totalPages} onClick={() => setFilter('page', String(filters.page + 1))}>Next <ChevronRight size={14} /></button>
            </div>
          </div>
        )}
      </div>

      <BulkMessageModal ids={[...selected]} channel={bulkMsg ?? 'EMAIL'} open={!!bulkMsg} onClose={() => setBulkMsg(null)} onSent={() => setSelected(new Set())} />
      <LeadFormModal open={showNew} onClose={() => setShowNew(false)} />
      <ImportModal open={showImport} onClose={() => setShowImport(false)} />
    </>
  );
}
