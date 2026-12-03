import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { Building2, IndianRupee, Search, Timer, TrendingDown, Users } from 'lucide-react';
import { get, patch } from '../lib/api';
import { useAuth, refreshMe } from '../lib/auth';
import { Badge, Modal, PageHeader, PageLoader, Field } from '../components/ui';
import type { OrgAccess, PlanId } from '../lib/types';

interface OrgRow {
  id: string; name: string; slug: string; plan: PlanId; status: string; trialEndsAt: string | null; currentPeriodEnd: string | null;
  billingProvider: string | null; createdAt: string; access: OrgAccess; users: number; leads: number; mrr: number;
}
interface Data { orgs: OrgRow[]; totals: { orgs: number; mrr: number; paying: number; trialing: number; churned: number } }

const inr = (n: number) => '₹' + n.toLocaleString('en-IN');
const TONE: Record<string, string> = { ACTIVE: '!bg-emerald-50 !text-emerald-700', TRIALING: '!bg-indigo-50 !text-indigo-700', PAST_DUE: '!bg-amber-50 !text-amber-700', CANCELLED: '!bg-slate-100 !text-slate-600', EXPIRED: '!bg-rose-50 !text-rose-700' };

function Kpi({ icon: Icon, label, value }: { icon: any; label: string; value: string | number }) {
  return <div className="card flex items-center gap-3 p-4"><div className="rounded-lg bg-brand-50 p-2 text-brand-600"><Icon size={18} /></div><div><p className="text-xs text-slate-500">{label}</p><p className="text-xl font-semibold tabular-nums">{value}</p></div></div>;
}

export default function PlatformAdmin() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<OrgRow | null>(null);
  const [f, setF] = useState({ plan: 'TRIAL' as PlanId, status: 'TRIALING', extendTrialDays: 0 });
  const { data, isLoading } = useQuery({ queryKey: ['platform-orgs'], queryFn: () => get<Data>('/platform/orgs'), enabled: !!user?.platformAdmin });
  const save = useMutation({
    mutationFn: () => patch(`/platform/orgs/${edit!.id}`, { plan: f.plan, ...(f.extendTrialDays ? { extendTrialDays: f.extendTrialDays } : { status: f.status }) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['platform-orgs'] }); refreshMe(); setEdit(null); toast.success('Workspace updated'); },
  });

  if (!user?.platformAdmin) return <Navigate to="/" replace />;
  if (isLoading || !data) return <PageLoader />;
  const rows = data.orgs.filter((o) => !q || `${o.name} ${o.slug}`.toLowerCase().includes(q.toLowerCase()));
  const open = (o: OrgRow) => { setEdit(o); setF({ plan: o.plan, status: o.status, extendTrialDays: 0 }); };

  return (
    <>
      <PageHeader title="Platform console" subtitle="Every company workspace on LeadOrbit. Visible only to platform operators." />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi icon={IndianRupee} label="MRR" value={inr(data.totals.mrr)} />
        <Kpi icon={Building2} label="Workspaces" value={data.totals.orgs} />
        <Kpi icon={Users} label="Paying" value={data.totals.paying} />
        <Kpi icon={Timer} label="On trial" value={data.totals.trialing} />
        <Kpi icon={TrendingDown} label="Inactive" value={data.totals.churned} />
      </div>
      <div className="card mt-4 overflow-hidden">
        <div className="border-b border-slate-100 p-3"><div className="relative max-w-xs"><Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" /><input className="input pl-9" placeholder="Search workspaces" value={q} onChange={(e) => setQ(e.target.value)} /></div></div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-50"><tr><th className="th">Workspace</th><th className="th">Plan</th><th className="th">Status</th><th className="th text-right">Users</th><th className="th text-right">Leads</th><th className="th text-right">MRR</th><th className="th">Renews / trial ends</th><th className="th">Created</th><th className="th" /></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((o) => (
                <tr key={o.id} className="hover:bg-slate-50">
                  <td className="td"><p className="font-medium">{o.name}</p><p className="text-xs text-slate-500">{o.slug}{o.id === user.orgId && ' · your workspace'}</p></td>
                  <td className="td">{o.plan.charAt(0) + o.plan.slice(1).toLowerCase()}</td>
                  <td className="td"><Badge className={o.access.active ? TONE[o.status] : TONE.EXPIRED}>{o.access.active ? o.status.replace('_', ' ').toLowerCase() : 'read-only'}</Badge></td>
                  <td className="td text-right tabular-nums">{o.users}</td>
                  <td className="td text-right tabular-nums">{o.leads.toLocaleString('en-IN')}</td>
                  <td className="td text-right tabular-nums">{o.mrr ? inr(o.mrr) : '—'}</td>
                  <td className="td whitespace-nowrap text-sm text-slate-600">{(() => { const d = o.status === 'TRIALING' ? o.trialEndsAt : o.currentPeriodEnd; return d ? format(new Date(d), 'd MMM yyyy') : '—'; })()}</td>
                  <td className="td whitespace-nowrap text-sm text-slate-600">{format(new Date(o.createdAt), 'd MMM yyyy')}</td>
                  <td className="td text-right"><button className="btn-secondary btn-sm" onClick={() => open(o)}>Manage</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={`Manage ${edit?.name ?? ''}`}
        footer={<><button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button><button className="btn-primary" disabled={save.isPending} onClick={() => save.mutate()}>Save</button></>}>
        <div className="space-y-3">
          <Field label="Plan"><select className="input" value={f.plan} onChange={(e) => setF({ ...f, plan: e.target.value as PlanId })}>{['TRIAL', 'STARTER', 'GROWTH', 'ENTERPRISE'].map((p) => <option key={p} value={p}>{p.charAt(0) + p.slice(1).toLowerCase()}</option>)}</select></Field>
          <Field label="Status"><select className="input" value={f.status} disabled={!!f.extendTrialDays} onChange={(e) => setF({ ...f, status: e.target.value })}>{['TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELLED', 'EXPIRED'].map((s) => <option key={s} value={s}>{s.replace('_', ' ').toLowerCase()}</option>)}</select></Field>
          <Field label="Extend trial by (days). Sets the status to trialing."><input className="input" type="number" min={0} max={365} value={f.extendTrialDays || ''} placeholder="0" onChange={(e) => setF({ ...f, extendTrialDays: Math.max(0, Math.min(365, Number(e.target.value) || 0)) })} /></Field>
          <p className="text-xs text-slate-500">Overrides are written to the workspace's billing history. They don't change anything in Razorpay.</p>
        </div>
      </Modal>
    </>
  );
}
