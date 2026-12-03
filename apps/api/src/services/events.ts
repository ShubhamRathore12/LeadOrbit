import crypto from 'node:crypto';
import { safeFetch } from '../lib/security.js';
import { prisma } from '../lib/prisma.js';
import { orgHas } from './usage.js';
import { parseJson, tagsToArray } from '../lib/http.js';

export const EVENTS = [
  'lead.created', 'lead.updated', 'lead.stage_changed', 'lead.assigned', 'lead.deleted',
  'activity.created', 'task.created', 'task.completed', 'form.submitted', 'whatsapp.received',
] as const;
export type EventName = (typeof EVENTS)[number];

const appUrl = () => process.env.APP_URL || 'http://localhost:5180';

export async function leadPayload(id: string) {
  const l = await prisma.lead.findUnique({ where: { id }, include: { stage: true, owner: { select: { id: true, name: true, email: true } } } });
  if (!l) return null;
  return {
    id: l.id, firstName: l.firstName, lastName: l.lastName, fullName: `${l.firstName} ${l.lastName}`.trim(),
    email: l.email, phone: l.phone, company: l.company, jobTitle: l.jobTitle, city: l.city, country: l.country, website: l.website,
    source: l.source, campaign: l.campaign, value: l.value, score: l.score, tags: tagsToArray(l.tags), custom: parseJson(l.custom, {}),
    stage: l.stage.name, stageId: l.stageId, owner: l.owner, createdAt: l.createdAt, updatedAt: l.updatedAt, url: `${appUrl()}/leads/${l.id}`,
  };
}

export function sign(secret: string, body: string) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
}

async function attempt(deliveryId: string) {
  const d = await prisma.webhookDelivery.findUnique({ where: { id: deliveryId }, include: { webhook: true } });
  if (!d) return;
  let statusCode: number | null = null, response = '', success = false;
  try {
    const res = await safeFetch(d.webhook.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'LeadOrbit-Webhooks/1.0', 'X-LeadOrbit-Event': d.event, 'X-LeadOrbit-Delivery': d.id, 'X-LeadOrbit-Signature': sign(d.webhook.secret, d.payload) },
      body: d.payload,
    });
    statusCode = res.status;
    response = (await res.text()).slice(0, 1000);
    success = res.ok;
    // Zapier REST hooks: 410 Gone means the Zap was turned off — unsubscribe
    if (res.status === 410) await prisma.webhook.update({ where: { id: d.webhookId }, data: { active: false } });
  } catch (e) {
    response = (e as Error).message;
  }
  const updated = await prisma.webhookDelivery.update({ where: { id: d.id }, data: { statusCode, response, success, attempts: { increment: 1 } } });
  return updated;
}

/** Delivers with up to 3 attempts (0s, 5s, 30s backoff). */
async function deliverWithRetry(deliveryId: string) {
  const delays = [0, 5_000, 30_000];
  for (const ms of delays) {
    if (ms) await new Promise((r) => setTimeout(r, ms));
    const r = await attempt(deliveryId);
    if (!r || r.success || r.statusCode === 410) return;
  }
}

export async function retryDelivery(deliveryId: string) {
  return attempt(deliveryId);
}

export async function sendToWebhook(webhookId: string, event: string, data: unknown) {
  const id = crypto.randomUUID();
  const payload = JSON.stringify({ id, event, createdAt: new Date().toISOString(), data });
  const d = await prisma.webhookDelivery.create({ data: { id, webhookId, event, payload } });
  return d;
}

async function dispatch(event: EventName, data: unknown) {
  if (!(await orgHas('webhooks'))) return;
  const hooks = await prisma.webhook.findMany({ where: { active: true } });
  for (const h of hooks) {
    const events = h.events.split(',').map((e) => e.trim());
    if (!events.includes('*') && !events.includes(event)) continue;
    const d = await sendToWebhook(h.id, event, data);
    void deliverWithRetry(d.id);
  }
}

/** Fire-and-forget event emission. Never blocks or fails the caller. */
export function emit(event: EventName, data: unknown | (() => Promise<unknown>)) {
  setImmediate(async () => {
    try {
      const resolved = typeof data === 'function' ? await (data as () => Promise<unknown>)() : data;
      if (resolved) await dispatch(event, resolved);
    } catch (e) {
      console.error('[events] dispatch failed', event, e);
    }
  });
}

export function emitLead(event: EventName, leadId: string, extra: Record<string, unknown> = {}) {
  emit(event, async () => { const lead = await leadPayload(leadId); return lead && { ...lead, ...extra }; });
}

export async function samplePayload(event: string) {
  const lead = await prisma.lead.findFirst({ orderBy: { createdAt: 'desc' } });
  const lp = lead ? await leadPayload(lead.id) : null;
  if (event.startsWith('activity') || event === 'whatsapp.received') return { activity: { id: 'act_sample', type: event === 'whatsapp.received' ? 'WHATSAPP' : 'CALL', subject: 'Sample', body: 'Sample body', createdAt: new Date() }, lead: lp };
  if (event.startsWith('task')) return { task: { id: 'task_sample', title: 'Call back', type: 'CALL', priority: 'HIGH', dueAt: new Date(), status: event === 'task.completed' ? 'DONE' : 'OPEN' }, lead: lp };
  return { ...lp, ...(event === 'lead.stage_changed' ? { previousStage: 'New' } : {}) };
}
