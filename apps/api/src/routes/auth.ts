import type { FastifyInstance } from 'fastify';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { authenticate, isPlatformAdmin } from '../lib/auth.js';
import { RATE } from '../lib/security.js';

const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);
import { HttpError } from '../lib/http.js';
import { orgAccess, planOf, PLANS } from '../lib/plans.js';
import { provisionOrg } from '../services/provision.js';
import { usage } from '../services/usage.js';

export default async function authRoutes(app: FastifyInstance) {
  // Rate limited per IP+email (brute force / credential stuffing). Unknown emails still pay the bcrypt cost so
  // response time doesn't reveal which addresses have accounts.
  app.post('/auth/login', { config: { rateLimit: { ...RATE.login, hook: 'preHandler', keyGenerator: (req: any) => `${req.ip}|${String(req.body?.email ?? '').toLowerCase()}` } } }, async (req) => {
    const { email, password } = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200) }).parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.active || !ok) throw new HttpError(401, 'Invalid email or password');
    const token = app.jwt.sign({ sub: user.id }, { expiresIn: '7d' });
    return { token, user: { id: user.id, name: user.name, email: user.email, role: user.role } };
  });

  // Self-serve signup: creates a new company workspace with a 14-day trial
  app.post('/auth/signup', { config: { rateLimit: RATE.signup } }, async (req, reply) => {
    const b = z.object({ companyName: z.string().min(2).max(80), name: z.string().min(1).max(80), email: z.string().email().max(254), password: z.string().min(8).max(128) }).parse(req.body);
    if (isPlatformAdmin(b.email)) throw new HttpError(400, 'This email address is reserved'); // can't self-claim super-admin
    const { admin } = await provisionOrg({ companyName: b.companyName, adminName: b.name, email: b.email, password: b.password });
    reply.code(201);
    return { token: app.jwt.sign({ sub: admin.id }, { expiresIn: '7d' }), user: { id: admin.id, name: admin.name, email: admin.email, role: admin.role } };
  });

  app.get('/auth/me', { preHandler: authenticate }, async (req) => {
    const plan = planOf(req.org);
    return {
      ...req.me,
      org: {
        id: req.org.id, name: req.org.name, slug: req.org.slug, plan: req.org.plan, planName: plan.name, status: req.org.status,
        trialEndsAt: req.org.trialEndsAt, currentPeriodEnd: req.org.currentPeriodEnd, access: orgAccess(req.org),
        features: orgAccess(req.org).active ? plan.features : [], limits: { users: plan.users, leads: plan.leads }, usage: await usage(),
      },
      plans: Object.values(PLANS),
    };
  });

  app.post('/auth/change-password', { preHandler: authenticate, config: { rateLimit: RATE.password } }, async (req) => {
    const { current, next } = z.object({ current: z.string().max(200), next: z.string().min(8).max(128) }).parse(req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.me.id } });
    if (!(await bcrypt.compare(current, user.passwordHash))) throw new HttpError(400, 'Current password is incorrect');
    // Revokes every other session; this one gets a fresh token
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(next, 12), passwordChangedAt: new Date(Date.now() - 2000) } });
    return { ok: true, token: app.jwt.sign({ sub: user.id }, { expiresIn: '7d' }) };
  });
}
