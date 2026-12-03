import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import clsx from 'clsx';
import { format } from 'date-fns';
import { Check, CreditCard, ExternalLink, Info, Sparkles } from 'lucide-react';
import { get, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { FEATURE_LABEL } from '../components/Plan';
import { Badge, Modal, PageHeader, PageLoader } from '../components/ui';
import type { Feature, OrgAccess, Plan, PlanId } from '../lib/types';

interface BillingInfo {
  plan: PlanId; planName: string; status: string; access: OrgAccess; trialEndsAt: string | null; currentPeriodEnd: string | null; provider: string | null;
  usage: { users: number; leads: number }; plans: Plan[]; mode: 'razorpay' | 'demo' | 'disabled';
  history: { id: string; type: string; plan: string | null; amount: number | null; currency: string | null; providerRef: string | null; createdAt: string }[];
}

const ALL_FEATURES = Object.keys(FEATURE_LABEL) as Feature[];
const inr = (n: number) => '₹' + n.toLocaleString('en-IN');
const STATUS_TONE: Record<string, string> = { ACTIVE: '!bg-emerald-50 !text-emerald-700', TRIALING: '!bg-indigo-50 !text-indigo-700', PAST_DUE: '!bg-amber-50 !text-amber-700', CANCELLED: '!bg-slate-100 !text-slate-600', EXPIRED: '!bg-rose-50 !text-rose-700' };
const EVENT_LABEL: Record<string, string> = {
  'subscription.activated': 'Subscription activated', 'subscription.charged': 'Payment received', 'subscription.cancelled': 'Subscription cancelled',
  'payment.captured': 'Payment received', 'subscription.pending': 'Payment failed, retrying', 'subscription.halted': 'Payment failed', 'subscription.resumed': 'Subscription resumed', 'subscription.completed': 'Subscription ended', 'checkout.started': 'Checkout started', 'admin.override': 'Plan changed by LeadOrbit support',
};

function Meter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const pct = Math.min(100, Math.round((used / limit) * 100));
  return (
    <div>
      <div className="flex justify-between text-sm"><span className="font-medium">{label}</span><span className="tabular-nums text-slate-500">{used.toLocaleString('en-IN')} / {limit.toLocaleString('en-IN')}</span></div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100"><div className={clsx('h-full rounded-full', pct >= 90 ? 'bg-rose-500' : pct >= 70 ? 'bg-amber-500' : 'bg-brand-500')} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

export default function Billing() {
  const qc = useQueryClient();
  const { user, can, refresh } = useAuth();
  const [confirm, setConfirm] = useState<Plan | null>(null);
  const { data, isLoading } = useQuery({ queryKey: ['billing'], queryFn: () => get<BillingInfo>('/billing'), enabled: can('ADMIN') });
  const done = async (msg: string) => { await refresh(); qc.invalidateQueries(); toast.success(msg); setConfirm(null); };
  const checkout = useMutation({
    mutationFn: (plan: PlanId) => post<{ mode: 'demo' | 'razorpay'; url?: string }>('/billing/checkout', { plan }),
    onSuccess: (r, plan) => {
      if (r.mode === 'razorpay' && r.url) { window.location.href = r.url; return; }
      setConfirm(data!.plans.find((p) => p.id === plan) ?? null);
    },
  });
  const demoActivate = useMutation({ mutationFn: (plan: PlanId) => post('/billing/demo-activate', { plan }), onSuccess: () => done('Plan activated') });
  const cancel = useMutation({ mutationFn: () => post('/billing/cancel'), onSuccess: () => done('Subscription cancelled. You keep access until the end of the period.') });

  if (!can('ADMIN')) return <Navigate to="/" replace />;
  if (isLoading || !data) return <PageLoader />;
  const org = user!.org;
  const current = data.plans.find((p) => p.id === data.plan);
  const paid = data.status === 'ACTIVE' || data.status === 'PAST_DUE';
  const limits = current ?? { users: org.limits.users, leads: org.limits.leads };

  return (
    <>
      <PageHeader title="Plan & billing" subtitle={`Manage the ${org.name} subscription`} />
      {data.mode === 'demo' && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
          <Info size={16} className="mt-0.5 shrink-0" /><span><b>Demo billing mode.</b> No payment gateway is configured, so choosing a plan activates it right away without charging. Set the <code>RAZORPAY_*</code> variables on the server to take real payments.</span>
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="card space-y-3 p-5 lg:col-span-1">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Current plan</p>
          <div className="flex items-center gap-2"><h2 className="text-2xl font-semibold">{data.planName}</h2><Badge className={STATUS_TONE[data.status]}>{data.status.replace('_', ' ').toLowerCase()}</Badge></div>
          <p className="text-sm text-slate-600">
            {data.status === 'TRIALING' && data.trialEndsAt && (data.access.active ? `Trial ends ${format(new Date(data.trialEndsAt), 'd MMM yyyy')} (${data.access.daysLeft} days left).` : 'Your trial has ended. Choose a plan to unlock your workspace.')}
            {data.status === 'ACTIVE' && data.currentPeriodEnd && `Renews ${format(new Date(data.currentPeriodEnd), 'd MMM yyyy')}.`}
            {data.status === 'CANCELLED' && data.currentPeriodEnd && `Cancelled. Access ends ${format(new Date(data.currentPeriodEnd), 'd MMM yyyy')}.`}
            {data.status === 'PAST_DUE' && 'Your last payment failed. Update your payment method to avoid interruption.'}
          </p>
          {current && current.priceMonthly > 0 && <p className="text-sm"><b>{inr(current.priceMonthly)}</b> <span className="text-slate-500">/ month</span></p>}
          {paid && <button className="btn-secondary btn-sm" disabled={cancel.isPending} onClick={() => confirmBox('Cancel the subscription? You keep access until the end of the current billing period.') && cancel.mutate()}>Cancel subscription</button>}
        </div>
        <div className="card space-y-4 p-5 lg:col-span-2">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Usage</p>
          <Meter label="Active users" used={data.usage.users} limit={limits.users} />
          <Meter label="Leads" used={data.usage.leads} limit={limits.leads} />
          <div className="flex flex-wrap gap-1.5 pt-1">
            {ALL_FEATURES.map((f) => {
              const on = org.features.includes(f);
              return <span key={f} className={clsx('rounded-full px-2 py-0.5 text-xs', on ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-400 line-through')}>{FEATURE_LABEL[f]}</span>;
            })}
          </div>
        </div>
      </div>

      <h3 className="mb-3 mt-8 font-semibold">Plans</h3>
      <div className="grid gap-4 md:grid-cols-3">
        {data.plans.map((p) => {
          const isCurrent = p.id === data.plan && paid;
          const popular = p.id === 'GROWTH';
          return (
            <div key={p.id} className={clsx('card relative flex flex-col p-5', popular && 'ring-2 ring-brand-500')}>
              {popular && <span className="absolute -top-2.5 left-5 rounded-full bg-brand-600 px-2 py-0.5 text-[11px] font-semibold text-white">Most popular</span>}
              <h4 className="text-lg font-semibold">{p.name}</h4>
              <p className="text-sm text-slate-500">{p.tagline}</p>
              <p className="mt-3"><span className="text-3xl font-bold tracking-tight">{inr(p.priceMonthly)}</span><span className="text-sm text-slate-500"> / month</span></p>
              <p className="mt-1 text-xs text-slate-500">Up to {p.users} users · {p.leads.toLocaleString('en-IN')} leads</p>
              <ul className="mt-4 flex-1 space-y-1.5 text-sm">
                {ALL_FEATURES.map((f) => (
                  <li key={f} className={clsx('flex items-center gap-2', !p.features.includes(f) && 'text-slate-300')}>
                    <Check size={14} className={p.features.includes(f) ? 'text-emerald-600' : 'text-slate-200'} />{FEATURE_LABEL[f]}
                  </li>
                ))}
              </ul>
              <button className={clsx('mt-5', isCurrent ? 'btn-secondary' : popular ? 'btn-primary' : 'btn-secondary')} disabled={isCurrent || checkout.isPending}
                onClick={() => checkout.mutate(p.id)}>
                {isCurrent ? 'Current plan' : data.mode === 'razorpay' ? <>Subscribe <ExternalLink size={13} /></> : <><Sparkles size={14} /> Choose {p.name}</>}
              </button>
            </div>
          );
        })}
      </div>

      <h3 className="mb-3 mt-8 font-semibold">Billing history</h3>
      <div className="card overflow-hidden">
        {!data.history.length ? <p className="p-6 text-center text-sm text-slate-500">No billing events yet.</p> : (
          <table className="w-full">
            <thead className="bg-slate-50"><tr><th className="th">Date</th><th className="th">Event</th><th className="th">Plan</th><th className="th text-right">Amount</th><th className="th">Reference</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {data.history.map((h) => (
                <tr key={h.id}>
                  <td className="td whitespace-nowrap text-slate-600">{format(new Date(h.createdAt), 'd MMM yyyy, h:mm a')}</td>
                  <td className="td">{EVENT_LABEL[h.type] ?? h.type}</td>
                  <td className="td">{h.plan ? data.plans.find((p) => p.id === h.plan)?.name ?? h.plan : '—'}</td>
                  <td className="td text-right tabular-nums">{h.amount ? inr(h.amount) : '—'}</td>
                  <td className="td font-mono text-xs text-slate-500">{h.providerRef ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Modal open={!!confirm} onClose={() => setConfirm(null)} title={`Activate ${confirm?.name}`}
        footer={<><button className="btn-secondary" onClick={() => setConfirm(null)}>Back</button><button className="btn-primary" disabled={demoActivate.isPending} onClick={() => confirm && demoActivate.mutate(confirm.id)}><CreditCard size={15} /> Activate {confirm && inr(confirm.priceMonthly)}/mo</button></>}>
        <p className="text-sm text-slate-600">This server is in <b>demo billing mode</b>, so no card is charged. The {confirm?.name} plan starts now with a 30-day billing period, exactly as it would after a successful Razorpay payment.</p>
      </Modal>
    </>
  );
}

const confirmBox = (msg: string) => window.confirm(msg);
