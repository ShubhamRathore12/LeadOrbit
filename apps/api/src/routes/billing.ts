import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { HttpError } from '../lib/http.js';
import { orgAccess, planOf, PLANS, type PlanId } from '../lib/plans.js';
import { cancelSubscription, demoActivate, demoBillingEnabled, handleRazorpayEvent, razorpayConfigured, startCheckout, verifyRazorpaySignature } from '../services/billing.js';
import { usage } from '../services/usage.js';

export default async function billingRoutes(app: FastifyInstance) {
  // Razorpay webhook (public, signature-verified)
  app.post('/public/billing/razorpay', async (req) => {
    if (!verifyRazorpaySignature((req as any).rawBody ?? '', req.headers['x-razorpay-signature'] as string | undefined)) throw new HttpError(401, 'Bad signature');
    return handleRazorpayEvent(req.body);
  });

  app.register(async (priv) => {
    priv.addHook('preHandler', authenticate);
    priv.addHook('preHandler', requireRole('ADMIN'));

    priv.get('/billing', async (req) => ({
      plan: req.org.plan, planName: planOf(req.org).name, status: req.org.status, access: orgAccess(req.org),
      trialEndsAt: req.org.trialEndsAt, currentPeriodEnd: req.org.currentPeriodEnd, provider: req.org.billingProvider,
      usage: await usage(), plans: Object.values(PLANS).filter((p) => p.id !== 'TRIAL'),
      mode: razorpayConfigured() ? 'razorpay' : demoBillingEnabled() ? 'demo' : 'disabled',
      history: await prisma.billingEvent.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
    }));

    priv.post('/billing/checkout', async (req) => {
      const { plan } = z.object({ plan: z.enum(['STARTER', 'GROWTH', 'ENTERPRISE']) }).parse(req.body);
      const u = await usage();
      if (u.users > PLANS[plan].users || u.leads > PLANS[plan].leads) throw new HttpError(400, `You currently have ${u.users} users and ${u.leads} leads — that exceeds the ${PLANS[plan].name} plan limits.`);
      return startCheckout(req.org, plan);
    });

    priv.post('/billing/demo-activate', async (req) => {
      const { plan } = z.object({ plan: z.enum(['STARTER', 'GROWTH', 'ENTERPRISE']) }).parse(req.body);
      await demoActivate(req.org, plan as PlanId);
      return { ok: true };
    });

    priv.post('/billing/cancel', async (req) => {
      if (req.org.status !== 'ACTIVE' && req.org.status !== 'PAST_DUE') throw new HttpError(400, 'No active subscription to cancel');
      await cancelSubscription(req.org);
      return { ok: true };
    });
  });
}
