// Public REST API v1 — used by Zapier, Make, n8n, Pabbly and custom integrations.
// Auth: header `x-api-key: <key>` (or `Authorization: Bearer <key>`). Key lives in Integrations → API.
import { assertSafeUrl } from '../lib/security.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import crypto from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { HttpError, notFound } from '../lib/http.js';
import { normPhone } from '../lib/phone.js';
import { findOrgBySetting, getSetting } from '../services/settings.js';
import { setOrg } from '../lib/tenant.js';
import { assertFeature } from '../lib/auth.js';
import { orgAccess } from '../lib/plans.js';
import { createLead, findDuplicate, LEAD_FIELDS, updateLead } from '../services/leads.js';
import { logActivity } from '../services/activity.js';
import { recomputeScore } from '../services/scoring.js';
import { EVENTS, leadPayload, samplePayload } from '../services/events.js';

async function apiKeyAuth(req: FastifyRequest) {
  const auth = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  const key = (req.headers['x-api-key'] as string) || auth || '';
  const orgId = key.startsWith('lo_') ? await findOrgBySetting('apiKey', key) : null;
  if (!orgId) throw new HttpError(401, 'Invalid API key');
  setOrg(orgId);
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: orgId } });
  assertFeature(org, 'api');
  if (!orgAccess(org).active && req.method !== 'GET') throw new HttpError(402, 'Subscription inactive');
}

/** Accepts friendly inputs: stage by name, owner by email, full "name", custom fields flat or nested. */
async function normalizeInput(raw: Record<string, any>) {
  const data: Record<string, any> = {};
  for (const f of LEAD_FIELDS) if (raw[f] !== undefined && raw[f] !== '') data[f] = raw[f];
  if (!data.firstName && raw.name) { const [first, ...rest] = String(raw.name).trim().split(/\s+/); data.firstName = first; data.lastName = rest.join(' '); }
  if (raw.stage) {
    const st = await prisma.stage.findFirst({ where: { name: String(raw.stage) } }) ?? (await prisma.stage.findMany()).find((s) => s.name.toLowerCase() === String(raw.stage).toLowerCase());
    if (!st) throw new HttpError(400, `Unknown stage "${raw.stage}"`);
    data.stageId = st.id;
  }
  if (raw.ownerEmail) {
    const u = await prisma.user.findUnique({ where: { email: String(raw.ownerEmail).toLowerCase() } });
    if (!u) throw new HttpError(400, `No user with email ${raw.ownerEmail}`);
    data.ownerId = u.id;
  }
  const custom = { ...(raw.custom ?? {}), ...Object.fromEntries(Object.entries(raw).filter(([k]) => k.startsWith('custom.')).map(([k, v]) => [k.slice(7), v])) };
  if (Object.keys(custom).length) data.custom = custom;
  return data;
}

export default async function apiV1Routes(app: FastifyInstance) {
  app.addHook('preHandler', apiKeyAuth);

  app.get('/v1/me', async () => ({ ok: true, workspace: await getSetting('companyName') }));
  app.get('/v1/stages', async () => prisma.stage.findMany({ orderBy: { order: 'asc' }, select: { id: true, name: true, type: true } }));
  app.get('/v1/users', async () => prisma.user.findMany({ where: { active: true }, select: { id: true, name: true, email: true, role: true } }));
  app.get('/v1/custom-fields', async () => prisma.customField.findMany({ orderBy: { order: 'asc' }, select: { key: true, label: true, type: true, options: true } }));

  // Polling trigger: newest first (Zapier dedupes by id)
  app.get('/v1/leads', async (req) => {
    const q = z.object({ limit: z.coerce.number().min(1).max(100).default(25), since: z.coerce.date().optional(), updated: z.coerce.boolean().optional() }).parse(req.query);
    const field = q.updated ? 'updatedAt' : 'createdAt';
    const rows = await prisma.lead.findMany({ where: q.since ? { [field]: { gte: q.since } } : {}, orderBy: { [field]: 'desc' }, take: q.limit, select: { id: true } });
    return Promise.all(rows.map((r) => leadPayload(r.id)));
  });
  app.get('/v1/leads/search', async (req) => {
    const { email, phone } = req.query as Record<string, string>;
    const or: any[] = [];
    if (email) or.push({ email: email.toLowerCase() });
    if (normPhone(phone)) or.push({ phoneNorm: normPhone(phone) });
    if (!or.length) throw new HttpError(400, 'Provide email or phone');
    const rows = await prisma.lead.findMany({ where: { OR: or }, take: 10, select: { id: true } });
    return Promise.all(rows.map((r) => leadPayload(r.id)));
  });
  app.get('/v1/leads/:id', async (req) => (await leadPayload((req.params as any).id)) ?? Promise.reject(notFound('Lead')));

  // Create or update (upsert by email/phone)
  app.post('/v1/leads', async (req, reply) => {
    const raw = (req.body ?? {}) as Record<string, any>;
    const data = await normalizeInput(raw);
    if (!data.source) data.source = raw.source || 'API';
    const dup = await findDuplicate(data.email, data.phone);
    if (dup) {
      if (raw.onDuplicate === 'error') throw new HttpError(409, 'Lead already exists', { id: dup.id });
      await updateLead(dup.id, data, null);
      return { ...(await leadPayload(dup.id)), _action: 'updated' };
    }
    const lead = await createLead(data, null, { activityNote: raw.note });
    reply.code(201);
    return { ...(await leadPayload(lead.id)), _action: 'created' };
  });
  app.patch('/v1/leads/:id', async (req) => {
    const { id } = req.params as { id: string };
    if (!(await prisma.lead.findUnique({ where: { id } }))) throw notFound('Lead');
    await updateLead(id, await normalizeInput((req.body ?? {}) as Record<string, any>), null);
    return leadPayload(id);
  });
  app.post('/v1/leads/:id/activities', async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!(await prisma.lead.findUnique({ where: { id } }))) throw notFound('Lead');
    const b = z.object({ type: z.enum(['NOTE', 'CALL', 'EMAIL', 'MEETING', 'WHATSAPP', 'SMS']).default('NOTE'), subject: z.string().optional(), body: z.string().optional(), meta: z.record(z.string(), z.any()).optional() }).parse(req.body);
    const a = await logActivity({ leadId: id, ...b, meta: { ...b.meta, via: 'api' } });
    await recomputeScore(id);
    reply.code(201);
    return a;
  });
  app.post('/v1/tasks', async (req, reply) => {
    const b = z.object({ title: z.string().min(1), leadId: z.string().optional(), assigneeEmail: z.string().email().optional(), dueAt: z.coerce.date().optional(), type: z.enum(['CALL', 'EMAIL', 'MEETING', 'FOLLOW_UP']).default('FOLLOW_UP'), priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).default('MEDIUM'), description: z.string().optional() }).parse(req.body);
    const lead = b.leadId ? await prisma.lead.findUnique({ where: { id: b.leadId } }) : null;
    const assignee = b.assigneeEmail ? await prisma.user.findUnique({ where: { email: b.assigneeEmail.toLowerCase() } }) : lead?.ownerId ? { id: lead.ownerId } : await prisma.user.findFirst({ where: { role: 'ADMIN', active: true } });
    if (!assignee) throw new HttpError(400, 'Could not determine assignee');
    reply.code(201);
    return prisma.task.create({ data: { title: b.title, description: b.description, type: b.type, priority: b.priority, dueAt: b.dueAt ?? new Date(Date.now() + 86400_000), leadId: lead?.id ?? null, assigneeId: assignee.id } });
  });

  // REST hooks (Zapier "instant" triggers): subscribe / unsubscribe
  app.post('/v1/hooks', async (req, reply) => {
    const b = z.object({ url: z.string().url(), event: z.enum(EVENTS), source: z.string().default('zapier') }).parse(req.body);
    await assertSafeUrl(b.url).catch((e) => { throw new HttpError(400, `Webhook URL: ${e.message}`); });
    const h = await prisma.webhook.create({ data: { name: `${b.source}: ${b.event}`, url: b.url, events: b.event, source: b.source, secret: 'whsec_' + crypto.randomBytes(20).toString('hex') } });
    reply.code(201);
    return { id: h.id, url: h.url, event: b.event, secret: h.secret };
  });
  app.delete('/v1/hooks/:id', async (req) => { await prisma.webhook.deleteMany({ where: { id: (req.params as any).id } }); return { ok: true }; });
  app.get('/v1/samples/:event', async (req) => [await samplePayload((req.params as any).event)]);
}
