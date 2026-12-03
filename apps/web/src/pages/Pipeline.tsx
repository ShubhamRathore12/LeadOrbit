import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { Plus, Search } from 'lucide-react';
import { get, patch, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useDebounced, useStages, useUsers } from '../lib/hooks';
import { ago, fullName, money } from '../lib/format';
import { Avatar, PageHeader, PageLoader, ScoreBadge } from '../components/ui';
import LeadFormModal from '../components/LeadFormModal';
import type { Lead, Paged } from '../lib/types';

export default function Pipeline() {
  const qc = useQueryClient();
  const { can } = useAuth();
  const { data: stages } = useStages();
  const { data: users } = useUsers();
  const [ownerId, setOwnerId] = useState('');
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  const [dragId, setDragId] = useState<string | null>(null);
  const [overStage, setOverStage] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const key = ['leads', 'pipeline', ownerId, q];
  const { data, isLoading } = useQuery({ queryKey: key, queryFn: () => get<Paged<Lead>>(`/leads${qs({ pageSize: 500, ownerId, q, sort: 'updatedAt' })}`) });

  const move = useMutation({
    mutationFn: ({ id, stageId }: { id: string; stageId: string }) => patch(`/leads/${id}`, { stageId }),
    onMutate: async ({ id, stageId }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Paged<Lead>>(key);
      const stage = stages?.find((s) => s.id === stageId)!;
      qc.setQueryData<Paged<Lead>>(key, (old) => old && { ...old, items: old.items.map((l) => (l.id === id ? { ...l, stageId, stage } : l)) });
      return { prev };
    },
    onError: (_e, _v, ctx) => ctx?.prev && qc.setQueryData(key, ctx.prev),
    onSuccess: (_d, v) => { const s = stages?.find((x) => x.id === v.stageId); if (s?.type === 'WON') toast.success('🎉 Deal won!'); qc.invalidateQueries({ queryKey: ['dashboard'] }); },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });

  const grouped = useMemo(() => {
    const g: Record<string, Lead[]> = {};
    stages?.forEach((s) => (g[s.id] = []));
    data?.items.forEach((l) => g[l.stageId]?.push(l));
    return g;
  }, [data, stages]);

  if (isLoading || !stages) return <PageLoader />;
  const openValue = data?.items.filter((l) => l.stage.type === 'OPEN').reduce((a, l) => a + l.value, 0) ?? 0;

  return (
    <div className="flex h-[calc(100vh-3rem)] flex-col">
      <PageHeader title="Pipeline" subtitle={`${money(openValue)} in open deals · drag cards to move stages`}
        actions={<>
          <div className="relative"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input className="input w-56 pl-9" placeholder="Filter cards…" value={search} onChange={(e) => setSearch(e.target.value)} /></div>
          {can('ADMIN', 'MANAGER') && <select className="input w-auto" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}><option value="">Everyone</option>{users?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>}
          <button className="btn-primary" onClick={() => setShowNew(true)}><Plus size={16} /> New lead</button>
        </>} />
      <div className="-mx-4 flex flex-1 gap-3 overflow-x-auto px-4 pb-4 md:-mx-6 md:px-6">
        {stages.map((s) => {
          const leads = grouped[s.id] ?? [];
          const total = leads.reduce((a, l) => a + l.value, 0);
          return (
            <div key={s.id}
              onDragOver={(e) => { e.preventDefault(); setOverStage(s.id); }}
              onDragLeave={() => setOverStage((o) => (o === s.id ? null : o))}
              onDrop={(e) => { e.preventDefault(); setOverStage(null); const id = e.dataTransfer.getData('text/plain'); const lead = data?.items.find((l) => l.id === id); if (lead && lead.stageId !== s.id) move.mutate({ id, stageId: s.id }); setDragId(null); }}
              className={clsx('flex w-72 shrink-0 flex-col rounded-xl bg-slate-100/80 transition', overStage === s.id && 'bg-brand-50 ring-2 ring-brand-300')}>
              <div className="px-3 pb-2 pt-3">
                <div className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} /><h3 className="text-sm font-semibold">{s.name}</h3><span className="ml-auto rounded-full bg-white px-2 text-xs font-medium text-slate-500">{leads.length}</span></div>
                <p className="mt-0.5 pl-4 text-xs text-slate-500">{money(total, true)}</p>
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto px-2 pb-2">
                {leads.map((l) => (
                  <Link to={`/leads/${l.id}`} key={l.id} draggable
                    onDragStart={(e) => { e.dataTransfer.setData('text/plain', l.id); setDragId(l.id); }} onDragEnd={() => setDragId(null)}
                    className={clsx('block rounded-lg bg-white p-3 shadow-sm ring-1 ring-slate-200 transition hover:shadow-md hover:ring-slate-300', dragId === l.id && 'opacity-40')}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0"><p className="truncate text-sm font-medium">{fullName(l)}</p><p className="truncate text-xs text-slate-500">{l.company || l.email || l.phone}</p></div>
                      <ScoreBadge score={l.score} />
                    </div>
                    <div className="mt-2.5 flex items-center justify-between text-xs">
                      <span className="font-semibold tabular-nums text-slate-700">{l.value ? money(l.value, true) : '—'}</span>
                      <span className="flex items-center gap-1.5 text-slate-400">{ago(l.lastActivityAt ?? l.createdAt)}{l.owner && <Avatar name={l.owner.name} size={20} />}</span>
                    </div>
                  </Link>
                ))}
                {!leads.length && <p className="py-6 text-center text-xs text-slate-400">Drop leads here</p>}
              </div>
            </div>
          );
        })}
      </div>
      <LeadFormModal open={showNew} onClose={() => setShowNew(false)} />
    </div>
  );
}
