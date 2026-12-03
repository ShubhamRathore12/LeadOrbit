// Operator console for the SaaS owner: every tenant, plan, status, usage and MRR.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { authenticate } from '../lib/auth.js';
import { forbidden } from '../lib/http.js';
import { runSystem } from '../lib/tenant.js';
import { orgAccess, PLANS, type PlanId } from '../lib/plans.js';
import { recordEvent } from '../services/billing.js';

export default async function platformAdminRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);
  app.addHook('preHandler', async (req) => { if (!req.me.platformAdmin) throw forbidden('Platform admins only'); });

  app.get('/platform/orgs', async () => runSystem(async () => {
    const [orgs, users, leads] = await Promise.all([
      prisma.organization.findMany({ orderBy: { createdAt: 'desc' } }),
      prisma.user.groupBy({ by: ['orgId'], where: { active: true }, _count: { _all: true } }),
      prisma.lead.groupBy({ by: ['orgId'], _count: { _all: true } }),
    ]);
    const rows = orgs.map((o) => {
      const access = orgAccess(o);
      const paying = o.status === 'ACTIVE' || (o.status === 'PAST_DUE' && access.active);
      return { ...o, access, users: users.find((u) => u.orgId === o.id)?._count._all ?? 0, leads: leads.find((l) => l.orgId === o.id)?._count._all ?? 0, mrr: paying ? PLANS[o.plan as PlanId]?.priceMonthly ?? 0 : 0 };
    });
    return {
      orgs: rows,
      totals: {
        orgs: rows.length, mrr: rows.reduce((a, r) => a + r.mrr, 0), paying: rows.filter((r) => r.mrr > 0).length,
        trialing: rows.filter((r) => r.status === 'TRIALING' && r.access.active).length, churned: rows.filter((r) => !r.access.active).length,
      },
    };
  }));

  app.patch('/platform/orgs/:id', async (req) => {
    const b = z.object({ plan: z.enum(['TRIAL', 'STARTER', 'GROWTH', 'ENTERPRISE']).optional(), status: z.enum(['TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELLED', 'EXPIRED']).optional(), extendTrialDays: z.number().int().min(1).max(365).optional() }).parse(req.body);
    const id = (req.params as any).id;
    const org = await runSystem(async () => {
      const cur = await prisma.organization.findUniqueOrThrow({ where: { id } });
      return prisma.organization.update({
        where: { id },
        data: {
          ...(b.plan ? { plan: b.plan } : {}), ...(b.status ? { status: b.status } : {}),
          ...(b.extendTrialDays ? { status: 'TRIALING', trialEndsAt: new Date(Math.max(Date.now(), cur.trialEndsAt?.getTime() ?? 0) + b.extendTrialDays * 86400_000) } : {}),
          ...(b.status === 'ACTIVE' && !cur.currentPeriodEnd ? { currentPeriodEnd: new Date(Date.now() + 30 * 86400_000) } : {}),
        },
      });
    });
    await recordEvent(id, 'admin.override', { plan: org.plan });
    return org;
  });
}
