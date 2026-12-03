// Subscription billing via Razorpay Subscriptions (India: UPI Autopay, cards, e-mandate).
// Platform-level keys live in .env (they belong to you, the SaaS operator, not to tenants).
// Without keys, "demo billing" activates plans instantly so the full flow can be exercised.
import crypto from 'node:crypto';
import type { Organization } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { runAsOrg, runSystem } from '../lib/tenant.js';
import { HttpError } from '../lib/http.js';
import { PLANS, type PlanId } from '../lib/plans.js';

const RZP = 'https://api.razorpay.com/v1';
export const razorpayConfigured = () => !!(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
export const demoBillingEnabled = () => !razorpayConfigured() && process.env.BILLING_DEMO !== 'false';
const auth = () => 'Basic ' + Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');

async function rzp(path: string, body?: unknown) {
  const res = await fetch(`${RZP}${path}`, { method: body ? 'POST' : 'GET', headers: { Authorization: auth(), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(502, `Razorpay: ${json?.error?.description ?? res.status}`);
  return json;
}

export async function recordEvent(orgId: string, type: string, extra: { plan?: string; amount?: number; currency?: string; providerRef?: string } = {}) {
  await runAsOrg(orgId, () => prisma.billingEvent.create({ data: { orgId, type, ...extra } }));
}

export async function startCheckout(org: Organization, planId: PlanId) {
  const plan = PLANS[planId];
  if (!plan || planId === 'TRIAL') throw new HttpError(400, 'Choose a paid plan');
  if (!razorpayConfigured()) {
    if (!demoBillingEnabled()) throw new HttpError(503, 'Billing is not configured');
    return { mode: 'demo' as const };
  }
  const rzpPlanId = process.env[plan.razorpayEnv!];
  if (!rzpPlanId) throw new HttpError(503, `Set ${plan.razorpayEnv} in .env to the Razorpay plan id`);
  const sub = await rzp('/subscriptions', { plan_id: rzpPlanId, total_count: 120, customer_notify: 1, notes: { orgId: org.id, plan: planId } });
  await runSystem(() => prisma.organization.update({ where: { id: org.id }, data: { billingProvider: 'razorpay', billingSubscriptionId: sub.id } }));
  return { mode: 'razorpay' as const, url: sub.short_url as string, subscriptionId: sub.id as string };
}

export async function activatePlan(orgId: string, planId: PlanId, periodEnd: Date, provider: string, ref?: string, amount?: number) {
  await runSystem(() => prisma.organization.update({ where: { id: orgId }, data: { plan: planId, status: 'ACTIVE', currentPeriodEnd: periodEnd, billingProvider: provider, ...(ref ? { billingSubscriptionId: ref } : {}) } }));
  await recordEvent(orgId, 'subscription.activated', { plan: planId, amount, providerRef: ref });
}

export async function demoActivate(org: Organization, planId: PlanId) {
  if (!demoBillingEnabled()) throw new HttpError(400, 'Demo billing is disabled');
  const end = new Date(); end.setMonth(end.getMonth() + 1);
  await activatePlan(org.id, planId, end, 'demo', `demo_${crypto.randomBytes(6).toString('hex')}`, PLANS[planId].priceMonthly * 100);
}

export async function cancelSubscription(org: Organization) {
  if (org.billingProvider === 'razorpay' && org.billingSubscriptionId && razorpayConfigured()) {
    await rzp(`/subscriptions/${org.billingSubscriptionId}/cancel`, { cancel_at_cycle_end: 1 });
  }
  await runSystem(() => prisma.organization.update({ where: { id: org.id }, data: { status: 'CANCELLED' } }));
  await recordEvent(org.id, 'subscription.cancelled', { plan: org.plan });
}

export function verifyRazorpaySignature(raw: string, signature: string | undefined) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  return expected.length === signature.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

/** Razorpay webhook → org subscription state. */
export async function handleRazorpayEvent(body: any) {
  const sub = body?.payload?.subscription?.entity;
  const payment = body?.payload?.payment?.entity;
  const rupees = typeof payment?.amount === 'number' ? payment.amount / 100 : undefined; // Razorpay amounts are in paise
  const orgId = sub?.notes?.orgId;
  if (!orgId) return { ignored: true };
  const plan = (sub.notes.plan ?? 'STARTER') as PlanId;
  const periodEnd = sub.current_end ? new Date(sub.current_end * 1000) : new Date(Date.now() + 30 * 86400_000);
  switch (body.event) {
    case 'subscription.activated':
    case 'subscription.charged':
    case 'subscription.resumed':
      await activatePlan(orgId, plan, periodEnd, 'razorpay', sub.id, rupees);
      if (body.event === 'subscription.charged') await recordEvent(orgId, 'payment.captured', { plan, amount: rupees, currency: payment?.currency, providerRef: payment?.id });
      break;
    case 'subscription.pending':
    case 'subscription.halted':
      await runSystem(() => prisma.organization.update({ where: { id: orgId }, data: { status: 'PAST_DUE' } }));
      await recordEvent(orgId, body.event, { plan });
      break;
    case 'subscription.cancelled':
    case 'subscription.completed':
      await runSystem(() => prisma.organization.update({ where: { id: orgId }, data: { status: 'CANCELLED', currentPeriodEnd: periodEnd } }));
      await recordEvent(orgId, body.event, { plan });
      break;
  }
  return { ok: true };
}
