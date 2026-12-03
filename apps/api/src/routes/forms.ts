import type { FastifyInstance, FastifyRequest } from 'fastify';
import { RATE } from '../lib/security.js';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { authenticate, requireRole } from '../lib/auth.js';
import { HttpError, notFound, parseJson, tagsToArray, tagsToString } from '../lib/http.js';
import { createLead, findDuplicate, LEAD_FIELDS } from '../services/leads.js';
import { logActivity } from '../services/activity.js';
import { recomputeScore } from '../services/scoring.js';
import { getSetting } from '../services/settings.js';
import { emit, leadPayload } from '../services/events.js';
import { setOrg } from '../lib/tenant.js';
import { findOrgBySetting } from '../services/settings.js';
import { assertFeature } from '../lib/auth.js';
import { orgAccess } from '../lib/plans.js';

type FormField = { name: string; label: string; type: string; required: boolean };
const fieldSchema = z.object({ name: z.string(), label: z.string(), type: z.enum(['text', 'email', 'tel', 'textarea', 'number']).default('text'), required: z.boolean().default(false) });
const formBody = z.object({ name: z.string().min(1), title: z.string().min(1), description: z.string().nullable().optional(), source: z.string().default('Website'), active: z.boolean().default(true), fields: z.array(fieldSchema).min(1) });
const out = (f: any) => ({ ...f, fields: parseJson<FormField[]>(f.fields, []) });

/** Upserts a lead from an inbound payload (form or API). Existing leads are enriched, not duplicated. */
async function captureLead(payload: Record<string, any>, source: string, label: string, utm: Record<string, string>) {
  const data: Record<string, any> = {};
  const extras: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (v === undefined || v === null || v === '') continue;
    if (k.startsWith('custom.')) { (data.custom ??= {})[k.slice(7)] = v; continue; }
    if ((LEAD_FIELDS as readonly string[]).includes(k) && !['stageId', 'ownerId', 'score'].includes(k)) data[k] = v;
    else extras[k] = v;
  }
  if (!data.firstName && payload.name) {
    const [first, ...rest] = String(payload.name).trim().split(/\s+/);
    data.firstName = first; data.lastName = rest.join(' ');
    delete extras.name;
  }
  if (!data.firstName) throw new HttpError(400, 'Name is required');
  if (!data.email && !data.phone) throw new HttpError(400, 'Email or phone is required');
  data.source = data.source || source;
  if (utm.utm_campaign) data.campaign = utm.utm_campaign;
  const note = Object.entries(extras).map(([k, v]) => `${k}: ${v}`).join('\n') || undefined;

  const dup = await findDuplicate(data.email, data.phone);
  if (dup) {
    const patch: Record<string, any> = {};
    for (const k of ['company', 'jobTitle', 'city', 'country', 'website', 'phone', 'email', 'lastName']) if (!(dup as any)[k] && data[k]) patch[k] = data[k];
    if (Object.keys(patch).length) await prisma.lead.update({ where: { id: dup.id }, data: patch });
    await logActivity({ leadId: dup.id, type: 'FORM', subject: `Re-submitted ${label}`, body: note, meta: { utm, repeat: true } });
    await recomputeScore(dup.id);
    return { leadId: dup.id, duplicate: true };
  }
  const lead = await createLead(data, null, { activityType: 'FORM', activityNote: note });
  if (Object.keys(utm).length) await prisma.lead.update({ where: { id: lead.id }, data: { tags: tagsToString([...tagsToArray(lead.tags), ...(utm.utm_source ? [utm.utm_source] : [])]) } });
  return { leadId: lead.id, duplicate: false };
}

function utmFrom(req: FastifyRequest) {
  const q = { ...(req.query as Record<string, string>), ...((req.body as any)?._utm ?? {}) };
  return Object.fromEntries(Object.entries(q).filter(([k]) => k.startsWith('utm_'))) as Record<string, string>;
}

export { captureLead };
export default async function formRoutes(app: FastifyInstance) {
  // ---------- Public (no auth) ----------
  app.get('/public/forms/:id', async (req) => {
    const form = await prisma.form.findUnique({ where: { id: (req.params as any).id } });
    if (!form || !form.active) throw notFound('Form');
    setOrg(form.orgId);
    const settings = { companyName: await getSetting('companyName') };
    const { id, title, description, fields } = out(form);
    return { id, title, description, fields, companyName: settings.companyName };
  });

  app.post('/public/forms/:id/submit', { config: { rateLimit: RATE.publicForm } }, async (req) => {
    const form = await prisma.form.findUnique({ where: { id: (req.params as any).id } });
    if (!form || !form.active) throw notFound('Form');
    setOrg(form.orgId);
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: form.orgId } });
    if (!orgAccess(org).active) throw new HttpError(402, 'This form is temporarily unavailable');
    const fields = parseJson<FormField[]>(form.fields, []);
    const body = (req.body ?? {}) as Record<string, any>;
    if (body._hp) return { ok: true }; // honeypot: silently drop bots
    for (const f of fields) if (f.required && !String(body[f.name] ?? '').trim()) throw new HttpError(400, `${f.label} is required`);
    const payload = Object.fromEntries(fields.map((f) => [f.name, body[f.name]]));
    const res = await captureLead(payload, form.source, `form "${form.name}"`, utmFrom(req));
    await prisma.form.update({ where: { id: form.id }, data: { submissions: { increment: 1 } } });
    emit('form.submitted', async () => ({ form: { id: form.id, name: form.name }, submission: payload, duplicate: res.duplicate, lead: await leadPayload(res.leadId) }));
    return { ok: true, ...res };
  });

  // Lead capture API for websites, landing pages, ad platforms (x-api-key header)
  app.post('/public/leads', { config: { rateLimit: RATE.publicApi } }, async (req) => {
    const orgId = await findOrgBySetting('apiKey', String(req.headers['x-api-key'] ?? ''));
    if (!orgId) throw new HttpError(401, 'Invalid API key');
    setOrg(orgId);
    assertFeature(await prisma.organization.findUniqueOrThrow({ where: { id: orgId } }), 'api');
    const body = (req.body ?? {}) as Record<string, any>;
    const res = await captureLead(body, body.source || 'API', 'via API', utmFrom(req));
    return { ok: true, ...res };
  });

  // ---------- Authenticated management ----------
  app.register(async (priv) => {
    priv.addHook('preHandler', authenticate);
    priv.get('/forms', async () => (await prisma.form.findMany({ orderBy: { createdAt: 'desc' } })).map(out));
    priv.post('/forms', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req) => {
      const b = formBody.parse(req.body);
      return out(await prisma.form.create({ data: { ...b, fields: JSON.stringify(b.fields) } }));
    });
    priv.patch('/forms/:id', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req) => {
      const b = formBody.partial().parse(req.body);
      return out(await prisma.form.update({ where: { id: (req.params as any).id }, data: { ...b, ...(b.fields ? { fields: JSON.stringify(b.fields) } : {}) } as any }));
    });
    priv.delete('/forms/:id', { preHandler: requireRole('ADMIN', 'MANAGER') }, async (req) => { await prisma.form.delete({ where: { id: (req.params as any).id } }); return { ok: true }; });
  });
}
