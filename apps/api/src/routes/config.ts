// Pipeline stages, scoring rules, email templates, automations, settings
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import crypto from 'node:crypto';
import { prisma } from '../lib/prisma.js';
import { authenticate, requireFeature, requireRole } from '../lib/auth.js';
import { HttpError, parseJson } from '../lib/http.js';
import { recomputeAllScores } from '../services/scoring.js';
import { getAllSettings, setSetting } from '../services/settings.js';

const adminish = requireRole('ADMIN', 'MANAGER');

export default async function configRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  // ---------- Stages ----------
  const stageBody = z.object({ name: z.string().min(1), color: z.string().default('#6366f1'), type: z.enum(['OPEN', 'WON', 'LOST']).default('OPEN') });
  app.get('/stages', async () => {
    const stages = await prisma.stage.findMany({ orderBy: { order: 'asc' }, include: { _count: { select: { leads: true } } } });
    return stages;
  });
  app.post('/stages', { preHandler: adminish }, async (req) => {
    const body = stageBody.parse(req.body);
    const max = await prisma.stage.aggregate({ _max: { order: true } });
    return prisma.stage.create({ data: { ...body, order: (max._max.order ?? 0) + 1 } });
  });
  app.patch('/stages/:id', { preHandler: adminish }, async (req) => prisma.stage.update({ where: { id: (req.params as any).id }, data: stageBody.partial().parse(req.body) }));
  app.put('/stages/reorder', { preHandler: adminish }, async (req) => {
    const { ids } = z.object({ ids: z.array(z.string()) }).parse(req.body);
    await prisma.$transaction(ids.map((id, i) => prisma.stage.update({ where: { id }, data: { order: i + 1 } })));
    return { ok: true };
  });
  app.delete('/stages/:id', { preHandler: adminish }, async (req) => {
    const { id } = req.params as { id: string };
    const count = await prisma.lead.count({ where: { stageId: id } });
    if (count) throw new HttpError(400, `Move the ${count} lead(s) in this stage before deleting it`);
    if ((await prisma.stage.count()) <= 1) throw new HttpError(400, 'At least one stage is required');
    await prisma.stage.delete({ where: { id } });
    return { ok: true };
  });

  // ---------- Scoring rules ----------
  const ruleBody = z.object({ name: z.string().min(1), field: z.string().min(1), op: z.enum(['exists', 'equals', 'contains', 'gte']), value: z.string().default(''), points: z.coerce.number().int(), active: z.boolean().default(true) });
  app.get('/scoring-rules', async () => prisma.scoringRule.findMany({ orderBy: { points: 'desc' } }));
  app.post('/scoring-rules', { preHandler: adminish }, async (req) => prisma.scoringRule.create({ data: ruleBody.parse(req.body) }));
  app.patch('/scoring-rules/:id', { preHandler: adminish }, async (req) => prisma.scoringRule.update({ where: { id: (req.params as any).id }, data: ruleBody.partial().parse(req.body) }));
  app.delete('/scoring-rules/:id', { preHandler: adminish }, async (req) => { await prisma.scoringRule.delete({ where: { id: (req.params as any).id } }); return { ok: true }; });
  app.post('/scoring-rules/recompute', { preHandler: adminish }, async () => ({ updated: await recomputeAllScores() }));

  // ---------- Email templates ----------
  const tplBody = z.object({ name: z.string().min(1), subject: z.string().min(1), body: z.string().min(1) });
  app.get('/templates', async () => prisma.emailTemplate.findMany({ orderBy: { createdAt: 'desc' } }));
  app.post('/templates', { preHandler: adminish }, async (req) => prisma.emailTemplate.create({ data: tplBody.parse(req.body) }));
  app.patch('/templates/:id', { preHandler: adminish }, async (req) => prisma.emailTemplate.update({ where: { id: (req.params as any).id }, data: tplBody.partial().parse(req.body) }));
  app.delete('/templates/:id', { preHandler: adminish }, async (req) => { await prisma.emailTemplate.delete({ where: { id: (req.params as any).id } }); return { ok: true }; });

  // ---------- Automations ----------
  const autoBody = z.object({
    name: z.string().min(1),
    active: z.boolean().default(true),
    trigger: z.enum(['LEAD_CREATED', 'STAGE_CHANGED', 'LEAD_UPDATED']),
    conditions: z.array(z.object({ field: z.string(), op: z.string(), value: z.string().default('') })).default([]),
    actions: z.array(z.object({ type: z.string(), params: z.record(z.string(), z.any()).default({}) })).min(1, 'Add at least one action'),
  });
  const outAuto = (a: any) => ({ ...a, conditions: parseJson(a.conditions, []), actions: parseJson(a.actions, []) });
  const inAuto = (b: Partial<z.infer<typeof autoBody>>) => ({ ...b, ...(b.conditions ? { conditions: JSON.stringify(b.conditions) } : {}), ...(b.actions ? { actions: JSON.stringify(b.actions) } : {}) }) as any;
  app.get('/automations', async () => (await prisma.automation.findMany({ orderBy: { createdAt: 'desc' } })).map(outAuto));
  app.post('/automations', { preHandler: [adminish, requireFeature('automations')] }, async (req) => outAuto(await prisma.automation.create({ data: inAuto(autoBody.parse(req.body)) })));
  app.patch('/automations/:id', { preHandler: [adminish, requireFeature('automations')] }, async (req) => outAuto(await prisma.automation.update({ where: { id: (req.params as any).id }, data: inAuto(autoBody.partial().parse(req.body)) })));
  app.delete('/automations/:id', { preHandler: adminish }, async (req) => { await prisma.automation.delete({ where: { id: (req.params as any).id } }); return { ok: true }; });

  // ---------- Settings ----------
  app.get('/settings', async (req) => {
    const s = await getAllSettings();
    if (req.me.role !== 'ADMIN') delete (s as any).apiKey;
    delete (s as any).rrCursor;
    return s;
  });
  app.patch('/settings', { preHandler: requireRole('ADMIN') }, async (req) => {
    const bool = z.enum(['true', 'false']).optional();
    const body = z.object({
      companyName: z.string().optional(), autoAssign: bool, currency: z.string().optional(),
      slaEnabled: bool, slaFirstResponseMinutes: z.string().regex(/^\d+$/).optional(), slaEscalation: z.enum(['notify', 'reassign']).optional(),
      slaBusinessHours: bool, slaDayStart: z.string().regex(/^\d{1,2}$/).optional(), slaDayEnd: z.string().regex(/^\d{1,2}$/).optional(), slaWorkDays: z.string().regex(/^[0-6](,[0-6])*$/).optional(),
    }).parse(req.body);
    if (body.companyName) await prisma.organization.update({ where: { id: req.org.id }, data: { name: body.companyName } });
    for (const [k, v] of Object.entries(body)) if (v !== undefined) await setSetting(k, v);
    return getAllSettings();
  });
  app.post('/settings/rotate-api-key', { preHandler: requireRole('ADMIN') }, async () => {
    const key = 'lo_' + crypto.randomBytes(24).toString('hex');
    await setSetting('apiKey', key);
    return { apiKey: key };
  });
}
