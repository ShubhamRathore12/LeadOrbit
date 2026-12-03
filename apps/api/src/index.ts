import 'dotenv/config';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import formbody from '@fastify/formbody';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { assertSecureConfig, corsDelegator, globalRateLimit, jwtSecret } from './lib/security.js';
import { ZodError } from 'zod';
import { HttpError } from './lib/http.js';
import { prisma } from './lib/prisma.js';
import { runAsOrg, runRequestContext, runSystem } from './lib/tenant.js';
import billingRoutes from './routes/billing.js';
import platformAdminRoutes from './routes/platform-admin.js';
import { backfillFirstResponse, backfillSlaDue, slaSweep } from './services/sla.js';
import { setSetting, getSetting } from './services/settings.js';
import crypto from 'node:crypto';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import leadRoutes from './routes/leads.js';
import taskRoutes from './routes/tasks.js';
import configRoutes from './routes/config.js';
import formRoutes from './routes/forms.js';
import analyticsRoutes from './routes/analytics.js';
import platformRoutes from './routes/platform.js';
import integrationRoutes from './routes/integrations.js';
import campaignRoutes from './routes/campaigns.js';
import publicHookRoutes from './routes/public-hooks.js';
import apiV1Routes from './routes/apiv1.js';
import mailboxRoutes from './routes/mailboxes.js';
import { syncAllMailboxes } from './services/mailbox.js';
import { startQueue } from './lib/queue.js';
import { backfillLegacyCampaigns, recoverAfterRestart, startWorkers, sweepOutbox } from './services/delivery.js';
import { backfillPhoneNorm } from './services/leads.js';
import { notify } from './services/notify.js';

assertSecureConfig();
const app = Fastify({
  logger: { level: process.env.LOG_LEVEL || 'info', redact: ['req.headers.authorization', 'req.headers["x-api-key"]', 'req.headers.cookie'] },
  bodyLimit: 10 * 1024 * 1024,
  trustProxy: process.env.TRUST_PROXY === 'true', // behind nginx / a load balancer: use X-Forwarded-For for rate limits
});

// Every request gets its own tenant context; auth / org routing fills in the orgId.
app.addHook('onRequest', (_req, _reply, done) => runRequestContext(done));

// Keep the raw body so provider webhooks (Meta) can be signature-verified
app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
  (req as any).rawBody = body;
  if (!body) return done(null, {});
  try { done(null, JSON.parse(body as string)); } catch { done(new HttpError(400, 'Invalid JSON body'), undefined); }
});
await app.register(formbody); // Twilio posts application/x-www-form-urlencoded
await app.register(helmet, {
  crossOriginResourcePolicy: { policy: 'cross-origin' }, // the open-tracking pixel is loaded by webmail clients
  crossOriginEmbedderPolicy: false,
  contentSecurityPolicy: { directives: { upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null } },
  hsts: process.env.NODE_ENV === 'production' ? { maxAge: 31536000, includeSubDomains: true } : false,
});
await app.register(cors, { delegator: corsDelegator } as any);
await app.register(rateLimit, globalRateLimit);
await app.register(jwt, { secret: jwtSecret(), sign: { algorithm: 'HS256' }, verify: { algorithms: ['HS256'] } });

app.setErrorHandler((err: any, _req, reply) => {
  if (err instanceof ZodError) {
    const first = err.issues[0];
    return reply.code(400).send({ error: `${first.path.join('.') || 'input'}: ${first.message}`, issues: err.issues });
  }
  if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: err.message, details: err.details });
  if (err.code === 'P2025') return reply.code(404).send({ error: 'Record not found' });
  if (err.code === 'P2002') return reply.code(409).send({ error: 'Duplicate value' });
  const status = err.statusCode ?? 500;
  if (status >= 500) app.log.error(err);
  return reply.code(status).send({ error: status >= 500 ? 'Internal server error' : err.message });
});

app.get('/api/health', async () => ({ ok: true, time: new Date().toISOString() }));

await app.register(async (api) => {
  for (const r of [authRoutes, userRoutes, leadRoutes, taskRoutes, configRoutes, formRoutes, analyticsRoutes, platformRoutes, integrationRoutes, campaignRoutes, publicHookRoutes, apiV1Routes, billingRoutes, platformAdminRoutes, mailboxRoutes]) await api.register(r);
}, { prefix: '/api' });

// ---- Background jobs ----
// One-time per-org upkeep (backfills for orgs created before newer features)
await runSystem(async () => {
  for (const org of await prisma.organization.findMany({ select: { id: true } })) {
    await runAsOrg(org.id, async () => {
      const n = await backfillPhoneNorm();
      if (n) app.log.info(`Backfilled phoneNorm for ${n} leads in ${org.id}`);
      if (!(await getSetting('slaBackfilled'))) { await backfillFirstResponse(); await setSetting('slaBackfilled', 'true'); }
      if (!(await getSetting('slaDueBackfilled'))) { const n = await backfillSlaDue(); await setSetting('slaDueBackfilled', 'true'); if (n) app.log.info(`Backfilled SLA deadlines for ${n} leads in ${org.id}`); }
      for (const [k, gen] of [['exotelInboundToken', () => crypto.randomBytes(12).toString('hex')], ['waVerifyToken', () => 'lo_verify_' + crypto.randomBytes(8).toString('hex')]] as const) {
        if (!(await getSetting(k))) await setSetting(k, gen());
      }
    });
  }
});

async function taskReminders() {
  const soon = new Date(Date.now() + 15 * 60_000);
  const due = await runSystem(() => prisma.task.findMany({ where: { status: 'OPEN', reminded: false, dueAt: { lte: soon } }, include: { lead: { select: { firstName: true, lastName: true } } }, take: 500 }));
  for (const t of due) {
    await runAsOrg(t.orgId, async () => {
      const overdue = t.dueAt < new Date();
      // Don't spam for tasks that were already long overdue when this feature shipped
      if (!overdue || Date.now() - t.dueAt.getTime() < 60 * 60_000) {
        await notify(t.assigneeId, { type: 'TASK_DUE', title: `${overdue ? 'Overdue' : 'Due soon'}: ${t.title}`, body: t.lead ? `${t.lead.firstName} ${t.lead.lastName}`.trim() : undefined, link: t.leadId ? `/leads/${t.leadId}` : '/tasks' });
      }
      await prisma.task.update({ where: { id: t.id }, data: { reminded: true } });
    });
  }
}
const every = (ms: number, fn: () => Promise<void>, name: string) => { const run = () => fn().catch((e) => app.log.error({ err: e }, `${name} failed`)); setInterval(run, ms); void run(); };
every(60_000, taskReminders, 'task reminders');
every(60_000, slaSweep, 'SLA sweep');
every(Number(process.env.MAIL_SYNC_INTERVAL_MS) || 90_000, syncAllMailboxes, 'mailbox sync');

// Bulk sending: message queue (RabbitMQ when RABBITMQ_URL is set) + delivery workers + outbox sweeper.
// Set RUN_WORKER=false on API nodes when you run dedicated workers with `npm run worker`.
const q = await startQueue((m) => app.log.info(`[queue] ${m}`));
await recoverAfterRestart();
await backfillLegacyCampaigns();
if (process.env.RUN_WORKER !== 'false') startWorkers();
every(30_000, sweepOutbox, 'outbox sweep');
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => { void q.close().finally(() => process.exit(0)); });

const port = Number(process.env.PORT || 4000);
await app.listen({ port, host: '0.0.0.0' });
