// Bulk Email / WhatsApp campaigns to a filtered audience (or a hand-picked list of leads)
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Campaign, Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { authenticate, leadScope, requireFeature, requireRole, assertFeature, type AuthUser } from '../lib/auth.js';
import { csvCell, HttpError, notFound, parseJson } from '../lib/http.js';
import { buildWhere, listQuery } from './leads.js';
import { deliveryCounts, enqueueCampaign, refreshStats, resumeCampaign, QUEUES } from '../services/delivery.js';
import { queue } from '../lib/queue.js';

const filterSchema = z.object({
  stageId: z.string().optional(), source: z.string().optional(), ownerId: z.string().optional(), tag: z.string().optional(),
  minScore: z.coerce.number().optional(), maxScore: z.coerce.number().optional(), q: z.string().optional(), sla: z.string().optional(),
  ids: z.array(z.string()).max(5000).optional(), // explicit selection from the leads list
});
type Filters = z.infer<typeof filterSchema>;

/** Everyone the campaign *could* reach, and the reachable subset (contactable + not opted out). */
function audienceWhere(me: AuthUser, channel: string, filters: Filters, reachableOnly = true): Prisma.LeadWhereInput {
  const { ids, ...rest } = filters;
  const base = ids?.length ? { AND: [leadScope(me), { id: { in: ids } }] } : buildWhere(me, listQuery.parse(rest));
  const contact = channel === 'EMAIL' ? { NOT: { email: null } } : { NOT: { phone: null } };
  const consent = channel === 'EMAIL' ? { emailOptOut: false, emailBouncedAt: null } : { waOptOut: false };
  return { AND: [base, contact, ...(reachableOnly ? [consent] : [])] };
}

/** Builds the recipient list and hands it to the delivery queue (see services/delivery.ts). */
async function start(c: Campaign, me: AuthUser) {
  const filters = parseJson<Filters>(c.filters, {});
  const [leads, total] = await Promise.all([
    prisma.lead.findMany({ where: audienceWhere(me, c.channel, filters), select: { id: true, email: true, phone: true }, orderBy: { createdAt: 'asc' } }),
    prisma.lead.count({ where: audienceWhere(me, c.channel, filters, false) }),
  ]);
  let recipients = leads;
  // Campaigns paused before the delivery queue existed: don't re-send to leads they already reached
  if (c.sentCount + c.failedCount > 0 && !(await prisma.delivery.count({ where: { campaignId: c.id } }))) {
    const done = new Set((await prisma.activity.findMany({ where: { type: c.channel === 'EMAIL' ? 'EMAIL' : 'WHATSAPP', meta: { contains: `"campaignId":"${c.id}"` } }, select: { leadId: true } })).map((a) => a.leadId));
    recipients = leads.filter((l) => !done.has(l.id));
  }
  await prisma.campaign.update({ where: { id: c.id }, data: { status: recipients.length ? 'SENDING' : 'SENT', audience: total, skippedCount: total - leads.length, pauseReason: null, ...(recipients.length ? {} : { sentAt: new Date() }) } });
  if (recipients.length) await enqueueCampaign(c.id, c.channel as 'EMAIL' | 'WHATSAPP', recipients);
}

export default async function campaignRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);
  const managers = { preHandler: [requireRole('ADMIN', 'MANAGER'), requireFeature('campaigns')] };

  const content = {
    channel: z.enum(['EMAIL', 'WHATSAPP']), templateId: z.string().nullish(), subject: z.string().max(300).nullish(), body: z.string().max(50_000).nullish(),
    mailboxId: z.string().nullish(),
    waTemplate: z.object({ name: z.string().optional(), language: z.string().optional(), params: z.array(z.string()).optional(), text: z.string().optional() }).nullish(),
  };
  const body = z.object({ name: z.string().min(1), filters: filterSchema.default({}), ...content });
  type Body = z.infer<typeof body>;

  async function validate(me: AuthUser, b: Pick<Body, 'channel' | 'templateId' | 'subject' | 'body' | 'waTemplate' | 'mailboxId'>) {
    if (b.channel === 'EMAIL' && !b.templateId && !(b.subject && b.body)) throw new HttpError(400, 'Choose an email template or write a subject and message');
    if (b.channel === 'WHATSAPP' && !b.waTemplate?.name && !b.waTemplate?.text) throw new HttpError(400, 'Choose a WhatsApp template or write a message');
    if (b.mailboxId) {
      const mb = await prisma.mailbox.findUnique({ where: { id: b.mailboxId } });
      if (!mb || (mb.userId !== me.id && !mb.shared && me.role !== 'ADMIN')) throw new HttpError(403, 'You can only send from your own or a shared mailbox');
      if (mb.status === 'paused') throw new HttpError(400, `${mb.email} is paused`);
    }
  }
  const create = (me: AuthUser, b: Body) => prisma.campaign.create({
    data: {
      name: b.name, channel: b.channel, templateId: b.templateId ?? null, subject: b.subject ?? null, body: b.body ?? null, mailboxId: b.mailboxId ?? null,
      waTemplate: b.waTemplate ? JSON.stringify(b.waTemplate) : null, filters: JSON.stringify(b.filters), createdById: me.id,
    },
  });
  const out = (c: any) => ({ ...c, filters: parseJson(c.filters, {}), waTemplate: parseJson(c.waTemplate, null) });

  app.get('/campaigns', managers, async () => (await prisma.campaign.findMany({ orderBy: { createdAt: 'desc' } })).map(out));

  // Live audience size (any role — agents use it for bulk sends to their own leads)
  app.post('/campaigns/audience', async (req) => {
    const { channel, filters } = z.object({ channel: z.enum(['EMAIL', 'WHATSAPP']), filters: filterSchema }).parse(req.body);
    const [reachable, total] = await Promise.all([prisma.lead.count({ where: audienceWhere(req.me, channel, filters) }), prisma.lead.count({ where: audienceWhere(req.me, channel, filters, false) })]);
    return { count: reachable, total, optedOut: total - reachable };
  });

  app.post('/campaigns', managers, async (req) => {
    const b = body.parse(req.body);
    await validate(req.me, b);
    return out(await create(req.me, b));
  });

  // Bulk message straight from the leads list: create + send in one step
  app.post('/campaigns/quick', async (req) => {
    assertFeature(req.org, 'campaigns');
    if (req.body && (req.body as any).channel === 'WHATSAPP') assertFeature(req.org, 'whatsapp');
    const b = z.object({ ids: z.array(z.string()).min(1).max(1000), name: z.string().max(120).optional(), ...content }).parse(req.body);
    await validate(req.me, b);
    const name = b.name || `${b.channel === 'EMAIL' ? 'Email' : 'WhatsApp'} to ${b.ids.length} selected lead${b.ids.length === 1 ? '' : 's'}`;
    const c = await create(req.me, { ...b, name, filters: { ids: b.ids } });
    await start(c, req.me);
    return out(await prisma.campaign.findUniqueOrThrow({ where: { id: c.id } }));
  });

  app.post('/campaigns/:id/send', managers, async (req) => {
    const c = await prisma.campaign.findUnique({ where: { id: (req.params as any).id } });
    if (!c) throw notFound('Campaign');
    if (!['DRAFT', 'PAUSED'].includes(c.status)) throw new HttpError(400, 'This campaign was already sent');
    if (c.channel === 'WHATSAPP') assertFeature(req.org, 'whatsapp');
    if (c.status === 'PAUSED' && (await prisma.delivery.count({ where: { campaignId: c.id } }))) await resumeCampaign(c.id);
    else await start(c, req.me);
    return { ok: true };
  });
  app.post('/campaigns/:id/pause', managers, async (req) => {
    const c = await prisma.campaign.findUnique({ where: { id: (req.params as any).id } });
    if (!c) throw notFound('Campaign');
    if (c.status !== 'SENDING') throw new HttpError(400, 'Only a sending campaign can be paused');
    await prisma.campaign.update({ where: { id: c.id }, data: { status: 'PAUSED', pauseReason: `Paused by ${req.me.name}` } });
    return { ok: true };
  });
  app.post('/campaigns/:id/retry-failed', managers, async (req) => {
    const c = await prisma.campaign.findUnique({ where: { id: (req.params as any).id } });
    if (!c) throw notFound('Campaign');
    if (c.status === 'SENDING') throw new HttpError(400, 'Wait for the campaign to finish, or pause it first');
    const n = await prisma.delivery.count({ where: { campaignId: c.id, status: 'FAILED' } });
    if (!n) throw new HttpError(400, 'Nothing to retry — no failed messages');
    await resumeCampaign(c.id, { retryFailed: true });
    return { ok: true, retrying: n };
  });

  // ---- Delivery report: per-recipient status, rates, export ----
  async function reportCampaign(req: any) {
    const c = await prisma.campaign.findUnique({ where: { id: req.params.id } });
    if (!c || (c.createdById !== req.me.id && !['ADMIN', 'MANAGER'].includes(req.me.role))) throw notFound('Campaign');
    return c;
  }
  const STATUS_GROUPS: Record<string, string[]> = {
    pending: ['QUEUED', 'SENDING'], delivered: ['SENT', 'DELIVERED', 'OPENED', 'READ'], opened: ['OPENED', 'READ'],
    bounced: ['BOUNCED'], failed: ['FAILED'], skipped: ['SKIPPED'],
  };
  app.get('/campaigns/:id/report', async (req) => {
    const c = await reportCampaign(req);
    const qy = z.object({ status: z.string().optional(), q: z.string().optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    await refreshStats(c.id);
    const fresh = await prisma.campaign.findUniqueOrThrow({ where: { id: c.id } });
    const where: Prisma.DeliveryWhereInput = {
      campaignId: c.id,
      ...(qy.status && STATUS_GROUPS[qy.status] ? { status: { in: STATUS_GROUPS[qy.status] } } : {}),
      ...(qy.q ? { to: { contains: qy.q } } : {}),
    };
    const [total, rows, counts] = await Promise.all([
      prisma.delivery.count({ where }),
      prisma.delivery.findMany({ where, orderBy: [{ updatedAt: 'desc' }], skip: (qy.page - 1) * qy.pageSize, take: qy.pageSize }),
      deliveryCounts(c.id),
    ]);
    const leads = await prisma.lead.findMany({ where: { id: { in: rows.map((r) => r.leadId) } }, select: { id: true, firstName: true, lastName: true, company: true } });
    const byId = new Map(leads.map((l) => [l.id, l]));
    return {
      campaign: out(fresh), counts, total,
      items: rows.map((r) => ({ ...r, lead: byId.get(r.leadId) ?? null })),
    };
  });
  app.get('/campaigns/:id/report.csv', async (req, reply) => {
    const c = await reportCampaign(req);
    const rows = await prisma.delivery.findMany({ where: { campaignId: c.id }, orderBy: { createdAt: 'asc' } });
    const leads = new Map((await prisma.lead.findMany({ where: { id: { in: rows.map((r) => r.leadId) } }, select: { id: true, firstName: true, lastName: true } })).map((l) => [l.id, l]));
    const cell = csvCell;
    const lines = [['Name', 'To', 'Status', 'Attempts', 'Sent at', 'Delivered at', 'Opened at', 'Bounced at', 'Failed at', 'Error'].join(',')];
    for (const r of rows) {
      const l = leads.get(r.leadId);
      lines.push([l ? `${l.firstName} ${l.lastName}`.trim() : '', r.to, r.status, r.attempts, r.sentAt, r.deliveredAt, r.openedAt, r.bouncedAt, r.failedAt, r.error].map(cell).join(','));
    }
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${c.name.replace(/[^\w.-]+/g, '_').slice(0, 60)}-delivery-report.csv"`);
    return lines.join('\n');
  });

  // Queue health for the Campaigns page
  app.get('/campaigns/queue', managers, async () => {
    const q = queue();
    return { driver: q.kind, connected: q.connected(), queues: await q.stats([QUEUES.EMAIL, QUEUES.WHATSAPP]).catch(() => []) };
  });
  app.delete('/campaigns/:id', managers, async (req) => { await prisma.campaign.delete({ where: { id: (req.params as any).id } }); return { ok: true }; });
}
