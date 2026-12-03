import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { assertFeature, authenticate, leadScope, requireRole, type AuthUser } from '../lib/auth.js';
import { forbidden, HttpError, notFound, parseJson, tagsToArray, tagsToString, toCsv } from '../lib/http.js';
import { createLead, findDuplicate, LEAD_FIELDS, updateLead } from '../services/leads.js';
import { logActivity } from '../services/activity.js';
import { recomputeScore } from '../services/scoring.js';
import { sendEmailToLead } from '../services/email.js';
import { assignLead } from '../services/assignment.js';
import { emit, leadPayload } from '../services/events.js';
import { sendWhatsApp } from '../services/whatsapp.js';
import { activeProvider, clickToCall } from '../services/telephony.js';

export const listQuery = z.object({
  q: z.string().optional(),
  stageId: z.string().optional(),
  source: z.string().optional(),
  ownerId: z.string().optional(),
  tag: z.string().optional(),
  minScore: z.coerce.number().optional(),
  maxScore: z.coerce.number().optional(),
  sla: z.enum(['pending', 'breached', 'met']).optional(),
  sort: z.enum(['createdAt', 'updatedAt', 'score', 'value', 'firstName', 'lastActivityAt']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().min(1).default(1),
  pageSize: z.coerce.number().min(1).max(500).default(25),
});

export function buildWhere(me: AuthUser, q: z.infer<typeof listQuery>): Prisma.LeadWhereInput {
  const and: Prisma.LeadWhereInput[] = [leadScope(me)];
  if (q.q) {
    const term = q.q.trim();
    and.push({ OR: [{ firstName: { contains: term } }, { lastName: { contains: term } }, { email: { contains: term.toLowerCase() } }, { phone: { contains: term } }, { company: { contains: term } }] });
  }
  if (q.stageId) and.push({ stageId: q.stageId });
  if (q.source) and.push({ source: q.source });
  if (q.ownerId) and.push(q.ownerId === 'unassigned' ? { ownerId: null } : { ownerId: q.ownerId });
  if (q.tag) and.push({ tags: { contains: q.tag } });
  if (q.minScore !== undefined) and.push({ score: { gte: q.minScore } });
  if (q.maxScore !== undefined) and.push({ score: { lte: q.maxScore } });
  if (q.sla === 'pending') and.push({ firstResponseAt: null, slaBreachedAt: null, NOT: { slaDueAt: null } });
  if (q.sla === 'breached') and.push({ firstResponseAt: null, NOT: { slaBreachedAt: null } });
  if (q.sla === 'met') and.push({ NOT: { firstResponseAt: null }, slaBreachedAt: null });
  return { AND: and };
}

const include = { stage: true, owner: { select: { id: true, name: true, email: true } } } as const;
const serialize = <T extends { tags: string; custom: string }>(l: T) => ({ ...l, tags: tagsToArray(l.tags), custom: parseJson<Record<string, unknown>>(l.custom, {}) });

async function loadLead(me: AuthUser, id: string) {
  const lead = await prisma.lead.findUnique({ where: { id }, include });
  if (!lead) throw notFound('Lead');
  if (me.role === 'AGENT' && lead.ownerId !== me.id) throw forbidden('This lead is assigned to someone else');
  return lead;
}

const leadBody = z.object({ ...Object.fromEntries(LEAD_FIELDS.map((f) => [f, f === 'value' ? z.coerce.number().optional() : f === 'tags' ? z.union([z.array(z.string()), z.string()]).optional() : z.string().nullable().optional()])), custom: z.record(z.string(), z.any()).optional() }).passthrough();

export default async function leadRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  app.get('/leads', async (req) => {
    const q = listQuery.parse(req.query);
    const where = buildWhere(req.me, q);
    const [total, items] = await Promise.all([
      prisma.lead.count({ where }),
      prisma.lead.findMany({ where, include, orderBy: { [q.sort]: q.order }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    ]);
    return { total, page: q.page, pageSize: q.pageSize, items: items.map(serialize) };
  });

  app.get('/leads/facets', async (req) => {
    const scope = leadScope(req.me);
    const [sources, tagRows] = await Promise.all([
      prisma.lead.groupBy({ by: ['source'], where: scope, _count: { _all: true }, orderBy: { source: 'asc' } }),
      prisma.lead.findMany({ where: { ...scope, NOT: { tags: '' } }, select: { tags: true } }),
    ]);
    const tags = new Set<string>();
    tagRows.forEach((r) => tagsToArray(r.tags).forEach((t) => tags.add(t)));
    return { sources: sources.map((s) => s.source), tags: [...tags].sort() };
  });

  app.get('/leads/export', async (req, reply) => {
    const q = listQuery.parse({ ...(req.query as object), page: 1, pageSize: 500 });
    const items = await prisma.lead.findMany({ where: buildWhere(req.me, q), include, orderBy: { [q.sort]: q.order } });
    const defs = await prisma.customField.findMany({ orderBy: { order: 'asc' } });
    const rows = items.map((l) => {
      const c = parseJson<Record<string, unknown>>(l.custom, {});
      return { ...l, stage: l.stage.name, owner: l.owner?.name ?? '', ...Object.fromEntries(defs.map((d) => [`custom.${d.key}`, c[d.key]])) };
    });
    const cols = ['firstName', 'lastName', 'email', 'phone', 'company', 'jobTitle', 'city', 'country', 'website', 'source', 'campaign', 'value', 'score', 'tags', 'stage', 'owner', 'createdAt', ...defs.map((d) => `custom.${d.key}`)];
    reply.header('Content-Type', 'text/csv').header('Content-Disposition', 'attachment; filename="leads.csv"');
    return toCsv(rows, cols);
  });

  app.get('/leads/check-duplicate', async (req) => {
    const { email, phone, excludeId } = req.query as Record<string, string>;
    const dup = await findDuplicate(email, phone, excludeId);
    return { duplicate: dup ? { id: dup.id, name: `${dup.firstName} ${dup.lastName}`.trim(), email: dup.email, phone: dup.phone } : null };
  });

  app.post('/leads', async (req, reply) => {
    const body = leadBody.parse(req.body) as Record<string, any>;
    const dup = await findDuplicate(body.email, body.phone);
    if (dup && !body.allowDuplicate) throw new HttpError(409, 'A lead with this email or phone already exists', { duplicateId: dup.id });
    if (req.me.role === 'AGENT') body.ownerId = req.me.id;
    const lead = await createLead(body, req.me.id);
    reply.code(201);
    return serialize(await loadLead(req.me, lead.id));
  });

  app.post('/leads/import', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req) => {
    const { rows, onDuplicate } = z.object({ rows: z.array(z.record(z.string(), z.any())).max(5000), onDuplicate: z.enum(['skip', 'update']).default('skip') }).parse(req.body);
    const stages = await prisma.stage.findMany();
    const result = { created: 0, updated: 0, skipped: 0, errors: [] as { row: number; error: string }[] };
    for (const [i, raw] of rows.entries()) {
      try {
        const row: Record<string, any> = {};
        for (const f of LEAD_FIELDS) if (raw[f] !== undefined && raw[f] !== '') row[f] = raw[f];
        const custom = Object.fromEntries(Object.entries(raw).filter(([k, v]) => k.startsWith('custom.') && v !== '').map(([k, v]) => [k.slice(7), v]));
        if (Object.keys(custom).length) row.custom = custom;
        if (raw.ownerEmail) row.ownerId = (await prisma.user.findUnique({ where: { email: String(raw.ownerEmail).toLowerCase() } }))?.id;
        if (raw.stage) row.stageId = stages.find((s) => s.name.toLowerCase() === String(raw.stage).toLowerCase())?.id;
        if (!row.source) row.source = 'Import';
        const dup = await findDuplicate(row.email, row.phone);
        if (dup) {
          if (onDuplicate === 'skip') { result.skipped++; continue; }
          await updateLead(dup.id, row, req.me.id);
          result.updated++;
        } else {
          await createLead(row, req.me.id);
          result.created++;
        }
      } catch (e) {
        result.errors.push({ row: i + 2, error: (e as Error).message });
      }
    }
    return result;
  });

  app.post('/leads/bulk', async (req) => {
    const { ids, action, value } = z.object({ ids: z.array(z.string()).min(1).max(1000), action: z.enum(['assign', 'stage', 'addTag', 'delete']), value: z.string().nullable().optional() }).parse(req.body);
    const leads = await prisma.lead.findMany({ where: { id: { in: ids }, ...leadScope(req.me) }, select: { id: true, tags: true } });
    if (action === 'delete' || action === 'assign') {
      if (req.me.role === 'AGENT') throw forbidden();
    }
    for (const l of leads) {
      if (action === 'assign') await assignLead(l.id, value || null, req.me.id, 'Bulk assignment');
      if (action === 'stage' && value) await updateLead(l.id, { stageId: value }, req.me.id);
      if (action === 'addTag' && value) { await prisma.lead.update({ where: { id: l.id }, data: { tags: tagsToString([...tagsToArray(l.tags), value]) } }); await recomputeScore(l.id); }
    }
    if (action === 'delete') await prisma.lead.deleteMany({ where: { id: { in: leads.map((l) => l.id) } } });
    return { affected: leads.length };
  });

  app.get('/leads/:id', async (req) => {
    const lead = await loadLead(req.me, (req.params as any).id);
    return serialize(lead);
  });

  app.patch('/leads/:id', async (req) => {
    const { id } = req.params as { id: string };
    await loadLead(req.me, id);
    const body = leadBody.parse(req.body) as Record<string, any>;
    if (req.me.role === 'AGENT') delete body.ownerId;
    if (body.email || body.phone) {
      const dup = await findDuplicate(body.email, body.phone, id);
      if (dup) throw new HttpError(409, 'Another lead already uses this email or phone', { duplicateId: dup.id });
    }
    await updateLead(id, body, req.me.id);
    return serialize(await loadLead(req.me, id));
  });

  app.delete('/leads/:id', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req) => {
    const { id } = req.params as { id: string };
    const payload = await leadPayload(id);
    await prisma.lead.delete({ where: { id } });
    if (payload) emit('lead.deleted', payload);
    return { ok: true };
  });

  app.get('/leads/:id/activities', async (req) => {
    const { id } = req.params as { id: string };
    await loadLead(req.me, id);
    const items = await prisma.activity.findMany({ where: { leadId: id }, include: { user: { select: { id: true, name: true } } }, orderBy: { createdAt: 'desc' }, take: 300 });
    return items.map((a) => ({ ...a, meta: parseJson(a.meta, {}) }));
  });

  app.post('/leads/:id/activities', async (req, reply) => {
    const { id } = req.params as { id: string };
    await loadLead(req.me, id);
    const body = z.object({
      type: z.enum(['NOTE', 'CALL', 'EMAIL', 'MEETING', 'WHATSAPP', 'SMS']),
      subject: z.string().optional(), body: z.string().optional(),
      meta: z.record(z.string(), z.any()).optional(),
    }).parse(req.body);
    const act = await logActivity({ leadId: id, userId: req.me.id, ...body });
    await recomputeScore(id);
    reply.code(201);
    return act;
  });

  app.post('/leads/:id/email', async (req) => {
    const { id } = req.params as { id: string };
    await loadLead(req.me, id);
    const body = z.object({ templateId: z.string().optional(), subject: z.string().optional(), body: z.string().optional(), mailboxId: z.string().nullish(), replyToActivityId: z.string().nullish() }).parse(req.body);
    let { subject, body: text } = body;
    if (body.templateId) {
      const tpl = await prisma.emailTemplate.findUnique({ where: { id: body.templateId } });
      if (!tpl) throw notFound('Template');
      subject = subject || tpl.subject; text = text || tpl.body;
    }
    if (body.replyToActivityId && !subject) subject = 'Re:';
    if (!subject || !text) throw new HttpError(400, 'Subject and body are required');
    if (body.mailboxId) {
      const mb = await prisma.mailbox.findUnique({ where: { id: body.mailboxId } });
      if (!mb || (mb.userId !== req.me.id && !mb.shared && req.me.role !== 'ADMIN')) throw new HttpError(403, 'You can only send from your own or a shared mailbox');
    }
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id }, include: { owner: true } });
    try {
      const act = await sendEmailToLead(lead, subject, text, req.me.id, {}, { mailboxId: body.mailboxId, replyToActivityId: body.replyToActivityId });
      await recomputeScore(id);
      return { ...act, meta: parseJson(act.meta, {}) };
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  });

  app.post('/leads/:id/whatsapp', async (req) => {
    const { id } = req.params as { id: string };
    await loadLead(req.me, id);
    assertFeature(req.org, 'whatsapp');
    const body = z.object({ text: z.string().min(1).optional(), template: z.object({ name: z.string().min(1), language: z.string().default('en'), params: z.array(z.string()).default([]) }).optional() }).parse(req.body);
    if (!body.text && !body.template) throw new HttpError(400, 'Message text or template is required');
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id }, include: { owner: true } });
    try {
      const act = await sendWhatsApp(lead, body.template ? { template: body.template } : { text: body.text! }, req.me.id);
      await recomputeScore(id);
      return { ...act, meta: parseJson(act.meta, {}) };
    } catch (e) { throw new HttpError(400, (e as Error).message); }
  });

  app.post('/leads/:id/call', async (req) => {
    const { id } = req.params as { id: string };
    const lead = await loadLead(req.me, id);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.me.id } });
    if (await activeProvider()) assertFeature(req.org, 'telephony');
    try { return await clickToCall(lead, user); } catch (e) { throw new HttpError(400, (e as Error).message); }
  });
}
