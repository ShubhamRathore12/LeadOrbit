// Integration settings (WhatsApp, Twilio), outbound webhooks, WhatsApp inbox
import { assertSafeUrl } from '../lib/security.js';
import type { FastifyInstance } from 'fastify';
import crypto from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { authenticate, leadScope, requireFeature, requireRole } from '../lib/auth.js';
import { HttpError, notFound, parseJson } from '../lib/http.js';
import { getSetting, setSetting } from '../services/settings.js';
import { EVENTS, retryDelivery, samplePayload, sendToWebhook } from '../services/events.js';
import { listTemplates, waConfig } from '../services/whatsapp.js';
import { exotelConfig, twilioConfig } from '../services/telephony.js';
import { publicUrl } from '../services/email.js';

const mask = (v: string) => (v ? `${'•'.repeat(8)}${v.slice(-4)}` : '');

export default async function integrationRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  app.get('/integrations', { preHandler: requireRole('ADMIN') }, async () => {
    const wa = await waConfig();
    const tw = await twilioConfig();
    const ex = await exotelConfig();
    const base = publicUrl();
    return {
      publicUrl: base,
      smtp: { configured: !!process.env.SMTP_HOST, host: process.env.SMTP_HOST ?? '' },
      whatsapp: {
        configured: wa.configured, phoneNumberId: wa.phoneNumberId, businessAccountId: wa.businessAccountId, countryCode: wa.countryCode,
        accessToken: mask(wa.accessToken), appSecret: mask(wa.appSecret), verifyToken: wa.verifyToken,
        webhookUrl: `${base}/api/public/whatsapp/webhook`,
      },
      twilio: { configured: tw.configured, sid: tw.sid, from: tw.from, token: mask(tw.token) },
      exotel: { configured: ex.configured, sid: ex.sid, apiKey: ex.apiKey, apiToken: mask(ex.apiToken), callerId: ex.callerId, subdomain: ex.subdomain, inboundUrl: `${base}/api/public/exotel/incoming/${ex.inboundToken}` },
      telephonyProvider: await getSetting('telephonyProvider'),
      apiKey: await getSetting('apiKey'),
      events: EVENTS,
    };
  });

  app.patch('/integrations', { preHandler: requireRole('ADMIN') }, async (req) => {
    const b = z.object({
      waPhoneNumberId: z.string().optional(), waAccessToken: z.string().optional(), waBusinessAccountId: z.string().optional(),
      waAppSecret: z.string().optional(), waVerifyToken: z.string().optional(), waCountryCode: z.string().regex(/^\d{1,4}$/).optional(),
      twilioSid: z.string().optional(), twilioToken: z.string().optional(), twilioFrom: z.string().optional(),
      exotelSid: z.string().optional(), exotelApiKey: z.string().optional(), exotelApiToken: z.string().optional(), exotelCallerId: z.string().optional(),
      exotelSubdomain: z.enum(['api.exotel.com', 'api.in.exotel.com']).optional(), telephonyProvider: z.enum(['', 'twilio', 'exotel']).optional(),
    }).parse(req.body);
    for (const [k, v] of Object.entries(b)) if (v !== undefined && !v.startsWith('••')) await setSetting(k, v.trim());
    if (!(await getSetting('waVerifyToken'))) await setSetting('waVerifyToken', 'lo_verify_' + crypto.randomBytes(8).toString('hex'));
    return { ok: true };
  });

  app.get('/whatsapp/templates', async () => {
    try { return await listTemplates(); } catch (e) { throw new HttpError(400, (e as Error).message); }
  });

  // WhatsApp inbox: conversations = leads with WhatsApp activity
  app.get('/whatsapp/conversations', async (req) => {
    const { q } = req.query as { q?: string };
    const acts = await prisma.activity.findMany({
      where: { type: 'WHATSAPP', lead: { ...leadScope(req.me), ...(q ? { OR: [{ firstName: { contains: q } }, { lastName: { contains: q } }, { phone: { contains: q } }] } : {}) } },
      orderBy: { createdAt: 'desc' }, take: 2000,
      include: { lead: { select: { id: true, firstName: true, lastName: true, phone: true, company: true, owner: { select: { name: true } } } } },
    });
    const seen = new Map<string, any>();
    for (const a of acts) {
      const meta = parseJson<any>(a.meta, {});
      const c = seen.get(a.leadId);
      if (!c) seen.set(a.leadId, { lead: a.lead, last: { body: a.body, direction: meta.direction, status: meta.status, createdAt: a.createdAt }, unanswered: meta.direction === 'inbound', lastInboundAt: meta.direction === 'inbound' ? a.createdAt : null });
      else if (!c.lastInboundAt && meta.direction === 'inbound') c.lastInboundAt = a.createdAt;
    }
    return [...seen.values()].slice(0, 200);
  });
  app.get('/whatsapp/conversations/:leadId', async (req) => {
    const { leadId } = req.params as { leadId: string };
    const lead = await prisma.lead.findFirst({ where: { id: leadId, ...leadScope(req.me) }, include: { owner: { select: { name: true } }, stage: true } });
    if (!lead) throw notFound('Conversation');
    const msgs = await prisma.activity.findMany({ where: { leadId, type: 'WHATSAPP' }, orderBy: { createdAt: 'asc' }, take: 500, include: { user: { select: { name: true } } } });
    return { lead, messages: msgs.map((m) => ({ ...m, meta: parseJson(m.meta, {}) })) };
  });

  // ---------- Outbound webhooks ----------
  const hookBody = z.object({ name: z.string().min(1), url: z.string().url(), events: z.array(z.string()).min(1), active: z.boolean().default(true), source: z.string().default('manual') });
  const out = (h: any) => ({ ...h, events: h.events.split(',') });
  app.register(async (admin) => {
    admin.addHook('preHandler', requireRole('ADMIN'));
    admin.addHook('preHandler', requireFeature('webhooks'));
    admin.get('/webhooks', async () => {
      const hooks = await prisma.webhook.findMany({ orderBy: { createdAt: 'desc' }, include: { _count: { select: { deliveries: true } } } });
      const stats = await prisma.webhookDelivery.groupBy({ by: ['webhookId', 'success'], _count: { _all: true } });
      return hooks.map((h) => ({ ...out(h), ok: stats.find((s) => s.webhookId === h.id && s.success)?._count._all ?? 0, failed: stats.find((s) => s.webhookId === h.id && !s.success)?._count._all ?? 0 }));
    });
    admin.post('/webhooks', async (req) => {
      const b = hookBody.parse(req.body);
      await assertSafeUrl(b.url).catch((e) => { throw new HttpError(400, `Webhook URL: ${e.message}`); });
      return out(await prisma.webhook.create({ data: { ...b, events: b.events.join(','), secret: 'whsec_' + crypto.randomBytes(20).toString('hex') } }));
    });
    admin.patch('/webhooks/:id', async (req) => {
      const b = hookBody.partial().parse(req.body);
      if (b.url) await assertSafeUrl(b.url).catch((e) => { throw new HttpError(400, `Webhook URL: ${e.message}`); });
      return out(await prisma.webhook.update({ where: { id: (req.params as any).id }, data: { ...b, ...(b.events ? { events: b.events.join(',') } : {}) } as any }));
    });
    admin.delete('/webhooks/:id', async (req) => { await prisma.webhook.delete({ where: { id: (req.params as any).id } }); return { ok: true }; });
    admin.get('/webhooks/:id/deliveries', async (req) => prisma.webhookDelivery.findMany({ where: { webhookId: (req.params as any).id }, orderBy: { createdAt: 'desc' }, take: 50 }));
    admin.post('/webhooks/:id/test', async (req) => {
      const hook = await prisma.webhook.findUnique({ where: { id: (req.params as any).id } });
      if (!hook) throw notFound('Webhook');
      const event = hook.events.split(',')[0] === '*' ? 'lead.created' : hook.events.split(',')[0];
      const d = await sendToWebhook(hook.id, event, { test: true, ...(await samplePayload(event) as object) });
      return retryDelivery(d.id);
    });
    admin.post('/webhook-deliveries/:id/retry', async (req) => retryDelivery((req.params as any).id));
  });
}
