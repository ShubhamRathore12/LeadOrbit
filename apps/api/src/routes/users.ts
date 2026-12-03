import type { FastifyInstance } from 'fastify';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { runSystem } from '../lib/tenant.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { HttpError } from '../lib/http.js';
import { assertWithinLimit } from '../services/usage.js';

const select = { id: true, name: true, email: true, role: true, active: true, inRoundRobin: true, createdAt: true };
const role = z.enum(['ADMIN', 'MANAGER', 'AGENT']);

export default async function userRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  app.get('/users', async () => prisma.user.findMany({ select: { ...select, _count: { select: { leads: true } } }, orderBy: { createdAt: 'asc' } }));

  app.post('/users', { preHandler: requireRole('ADMIN') }, async (req) => {
    const body = z.object({ name: z.string().min(1), email: z.string().email(), password: z.string().min(8).max(128), role, inRoundRobin: z.boolean().optional() }).parse(req.body);
    await assertWithinLimit('users');
    if (await runSystem(() => prisma.user.findUnique({ where: { email: body.email.toLowerCase() } }))) throw new HttpError(409, 'A user with this email already exists');
    return prisma.user.create({
      data: { name: body.name, email: body.email.toLowerCase(), role: body.role, inRoundRobin: body.inRoundRobin ?? true, passwordHash: await bcrypt.hash(body.password, 12) },
      select,
    });
  });

  app.patch('/users/:id', { preHandler: requireRole('ADMIN') }, async (req) => {
    const { id } = req.params as { id: string };
    const body = z.object({ name: z.string().min(1).optional(), role: role.optional(), active: z.boolean().optional(), inRoundRobin: z.boolean().optional(), password: z.string().min(8).max(128).optional() }).parse(req.body);
    if (id === req.me.id && (body.active === false || (body.role && body.role !== 'ADMIN'))) throw new HttpError(400, 'You cannot deactivate or demote yourself');
    if (body.active === true) { const u = await prisma.user.findUniqueOrThrow({ where: { id } }); if (!u.active) await assertWithinLimit('users'); }
    const { password, ...rest } = body;
    return prisma.user.update({ where: { id }, data: { ...rest, ...(password ? { passwordHash: await bcrypt.hash(password, 12), passwordChangedAt: new Date() } : {}) }, select });
  });
}
