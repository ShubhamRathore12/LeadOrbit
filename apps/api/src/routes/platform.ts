// Custom fields, saved views, notifications, own profile
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { authenticate, requireFeature, requireRole } from '../lib/auth.js';
import { forbidden, HttpError, parseJson } from '../lib/http.js';

const adminish = requireRole('ADMIN', 'MANAGER');
const RESERVED = new Set(['firstname', 'lastname', 'email', 'phone', 'company', 'jobtitle', 'city', 'country', 'website', 'source', 'campaign', 'value', 'tags', 'stage', 'owner', 'score']);

export default async function platformRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  // ---------- Custom fields ----------
  const cfBody = z.object({
    label: z.string().min(1), type: z.enum(['text', 'textarea', 'number', 'date', 'select', 'checkbox']).default('text'),
    options: z.array(z.string()).default([]), required: z.boolean().default(false), showInList: z.boolean().default(false),
  });
  const outCf = (f: any) => ({ ...f, options: parseJson<string[]>(f.options, []) });
  app.get('/custom-fields', async () => (await prisma.customField.findMany({ orderBy: [{ order: 'asc' }, { label: 'asc' }] })).map(outCf));
  app.post('/custom-fields', { preHandler: [adminish, requireFeature('customFields')] }, async (req) => {
    const b = cfBody.extend({ key: z.string().optional() }).parse(req.body);
    const key = (b.key || b.label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    if (!key || RESERVED.has(key.replace(/_/g, ''))) throw new HttpError(400, 'Choose a different field name');
    if (await prisma.customField.findUnique({ where: { key } })) throw new HttpError(409, `A field with key "${key}" already exists`);
    const max = await prisma.customField.aggregate({ _max: { order: true } });
    return outCf(await prisma.customField.create({ data: { ...b, key, options: JSON.stringify(b.options), order: (max._max.order ?? 0) + 1 } }));
  });
  app.patch('/custom-fields/:id', { preHandler: adminish }, async (req) => {
    const b = cfBody.partial().parse(req.body);
    return outCf(await prisma.customField.update({ where: { id: (req.params as any).id }, data: { ...b, ...(b.options ? { options: JSON.stringify(b.options) } : {}) } as any }));
  });
  app.delete('/custom-fields/:id', { preHandler: adminish }, async (req) => { await prisma.customField.delete({ where: { id: (req.params as any).id } }); return { ok: true }; });

  // ---------- Saved views (smart lists) ----------
  app.get('/views', async (req) => (await prisma.savedView.findMany({ where: { OR: [{ userId: req.me.id }, { shared: true }] }, orderBy: { name: 'asc' } })).map((v) => ({ ...v, filters: parseJson(v.filters, {}), mine: v.userId === req.me.id })));
  app.post('/views', async (req) => {
    const b = z.object({ name: z.string().min(1), filters: z.record(z.string(), z.any()), shared: z.boolean().default(false) }).parse(req.body);
    if (b.shared && req.me.role === 'AGENT') b.shared = false;
    const v = await prisma.savedView.create({ data: { name: b.name, shared: b.shared, filters: JSON.stringify(b.filters), userId: req.me.id } });
    return { ...v, filters: b.filters, mine: true };
  });
  app.delete('/views/:id', async (req) => {
    const v = await prisma.savedView.findUnique({ where: { id: (req.params as any).id } });
    if (!v) return { ok: true };
    if (v.userId !== req.me.id && req.me.role !== 'ADMIN') throw forbidden();
    await prisma.savedView.delete({ where: { id: v.id } });
    return { ok: true };
  });

  // ---------- Notifications ----------
  app.get('/notifications', async (req) => {
    const [items, unread] = await Promise.all([
      prisma.notification.findMany({ where: { userId: req.me.id }, orderBy: { createdAt: 'desc' }, take: 40 }),
      prisma.notification.count({ where: { userId: req.me.id, read: false } }),
    ]);
    return { items, unread };
  });
  app.post('/notifications/read-all', async (req) => { await prisma.notification.updateMany({ where: { userId: req.me.id, read: false }, data: { read: true } }); return { ok: true }; });
  app.post('/notifications/:id/read', async (req) => { await prisma.notification.updateMany({ where: { id: (req.params as any).id, userId: req.me.id }, data: { read: true } }); return { ok: true }; });

  // ---------- Own profile ----------
  app.get('/me/profile', async (req) => prisma.user.findUniqueOrThrow({ where: { id: req.me.id }, select: { id: true, name: true, email: true, role: true, phone: true } }));
  app.patch('/me/profile', async (req) => {
    const b = z.object({ name: z.string().min(1).optional(), phone: z.string().nullable().optional() }).parse(req.body);
    return prisma.user.update({ where: { id: req.me.id }, data: b, select: { id: true, name: true, email: true, role: true, phone: true } });
  });
}
