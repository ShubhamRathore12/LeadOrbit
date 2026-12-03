// SaaS plans, feature gates and usage limits.
export type Feature = 'automations' | 'customFields' | 'api' | 'webhooks' | 'sla' | 'campaigns' | 'whatsapp' | 'telephony' | 'slaEscalation';
export type PlanId = 'TRIAL' | 'STARTER' | 'GROWTH' | 'ENTERPRISE';

export interface Plan { id: PlanId; name: string; priceMonthly: number; users: number; leads: number; features: Feature[]; tagline: string; razorpayEnv?: string }

const ALL: Feature[] = ['automations', 'customFields', 'api', 'webhooks', 'sla', 'campaigns', 'whatsapp', 'telephony', 'slaEscalation'];

export const PLANS: Record<PlanId, Plan> = {
  TRIAL: { id: 'TRIAL', name: 'Free trial', priceMonthly: 0, users: 5, leads: 1000, features: ALL, tagline: '14 days of everything' },
  STARTER: { id: 'STARTER', name: 'Starter', priceMonthly: 2499, users: 5, leads: 5000, features: ['automations', 'customFields', 'api', 'webhooks', 'sla'], tagline: 'Small teams getting organised', razorpayEnv: 'RAZORPAY_PLAN_STARTER' },
  GROWTH: { id: 'GROWTH', name: 'Growth', priceMonthly: 7999, users: 20, leads: 50000, features: ['automations', 'customFields', 'api', 'webhooks', 'sla', 'campaigns', 'whatsapp', 'telephony'], tagline: 'WhatsApp, calling & campaigns', razorpayEnv: 'RAZORPAY_PLAN_GROWTH' },
  ENTERPRISE: { id: 'ENTERPRISE', name: 'Enterprise', priceMonthly: 24999, users: 200, leads: 1_000_000, features: ALL, tagline: 'Scale, escalations & priority support', razorpayEnv: 'RAZORPAY_PLAN_ENTERPRISE' },
};

export const FEATURE_LABEL: Record<Feature, string> = {
  automations: 'Automations', customFields: 'Custom fields', api: 'REST API & Zapier', webhooks: 'Webhooks', sla: 'SLA timers',
  campaigns: 'Bulk campaigns', whatsapp: 'WhatsApp Business', telephony: 'Cloud telephony', slaEscalation: 'SLA auto-escalation',
};

export interface OrgLike { plan: string; status: string; trialEndsAt: Date | null; currentPeriodEnd: Date | null }

/** Whether the org can currently use the product (vs read-only). */
export function orgAccess(org: OrgLike): { active: boolean; reason?: string; daysLeft?: number } {
  const now = Date.now();
  const days = (d: Date | null) => (d ? Math.ceil((d.getTime() - now) / 86400_000) : 0);
  switch (org.status) {
    case 'TRIALING': return org.trialEndsAt && org.trialEndsAt.getTime() > now ? { active: true, daysLeft: days(org.trialEndsAt) } : { active: false, reason: 'Your free trial has ended' };
    case 'ACTIVE': return { active: true };
    case 'PAST_DUE': return org.currentPeriodEnd && org.currentPeriodEnd.getTime() + 7 * 86400_000 > now ? { active: true, reason: 'Payment failed — please update your payment method' } : { active: false, reason: 'Subscription unpaid' };
    case 'CANCELLED': return org.currentPeriodEnd && org.currentPeriodEnd.getTime() > now ? { active: true, daysLeft: days(org.currentPeriodEnd), reason: 'Subscription cancelled — access ends at period end' } : { active: false, reason: 'Subscription cancelled' };
    default: return { active: false, reason: 'Subscription inactive' };
  }
}

export function planOf(org: OrgLike): Plan { return PLANS[(org.plan as PlanId)] ?? PLANS.TRIAL; }
export function hasFeature(org: OrgLike, f: Feature) { return orgAccess(org).active && planOf(org).features.includes(f); }
export function cheapestPlanWith(f: Feature) { return (['STARTER', 'GROWTH', 'ENTERPRISE'] as PlanId[]).map((p) => PLANS[p]).find((p) => p.features.includes(f))!; }
