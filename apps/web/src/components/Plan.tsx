import { Link } from 'react-router-dom';
import { AlertTriangle, Clock, Lock, Sparkles } from 'lucide-react';
import { useAuth } from '../lib/auth';
import type { Feature } from '../lib/types';

export const FEATURE_LABEL: Record<Feature, string> = {
  automations: 'Automations', customFields: 'Custom fields', api: 'REST API & Zapier', webhooks: 'Webhooks', sla: 'SLA timers',
  campaigns: 'Bulk campaigns', whatsapp: 'WhatsApp Business', telephony: 'Cloud telephony', slaEscalation: 'SLA auto-escalation',
};

/** Inline note shown inside a page/section whose feature isn't on the current plan. */
export function UpgradeNote({ feature }: { feature: string }) {
  const { can } = useAuth();
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <Lock size={16} className="shrink-0" />
      <span className="flex-1"><b>{feature}</b> isn't included in your current plan. You can still set it up, but it won't run until you upgrade.</span>
      {can('ADMIN') ? <Link to="/billing" className="btn-primary btn-sm"><Sparkles size={13} /> See plans</Link> : <span className="text-xs">Ask your admin to upgrade.</span>}
    </div>
  );
}

/** Full-width banner for trial countdown, past-due, cancelled or read-only workspaces. */
export function PlanBanner() {
  const { user, can } = useAuth();
  if (!user) return null;
  const { org } = user;
  const admin = can('ADMIN');
  const cta = admin ? <Link to="/billing" className="rounded-md bg-ink-50 px-2.5 py-1 text-xs font-semibold text-ink-900 hover:bg-ink-100">Choose a plan</Link> : <span className="text-xs opacity-80">Ask your admin to upgrade.</span>;
  if (!org.access.active) {
    return (
      <div className="flex flex-wrap items-center gap-3 bg-rose-600 px-4 py-2 text-sm text-white">
        <AlertTriangle size={16} /><span className="flex-1"><b>{org.access.reason ?? 'Subscription inactive'}.</b> Your workspace is read-only. All your data is safe.</span>{cta}
      </div>
    );
  }
  if (org.status === 'PAST_DUE' || org.status === 'CANCELLED') {
    return (
      <div className="flex flex-wrap items-center gap-3 bg-amber-500 px-4 py-2 text-sm text-white">
        <AlertTriangle size={16} /><span className="flex-1">{org.access.reason}{org.access.daysLeft ? ` (${org.access.daysLeft} days left)` : ''}.</span>{cta}
      </div>
    );
  }
  if (org.status === 'TRIALING' && org.access.daysLeft !== undefined && org.access.daysLeft <= 14) {
    return (
      <div className="flex flex-wrap items-center gap-3 bg-indigo-600 px-4 py-2 text-sm text-white">
        <Clock size={16} /><span className="flex-1">You're on the free trial with every feature on. <b>{org.access.daysLeft} day{org.access.daysLeft === 1 ? '' : 's'} left.</b></span>{cta}
      </div>
    );
  }
  return null;
}
