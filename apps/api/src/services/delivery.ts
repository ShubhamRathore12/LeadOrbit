/**
 * Bulk delivery pipeline (outbox pattern).
 *
 *   campaign start ──► Delivery rows (QUEUED) ──► publish ids to the queue ──► worker
 *                                                                              │ claim QUEUED→SENDING (idempotent)
 *                                                                              │ throttle per sender, send
 *        report / stats ◄── SENT · FAILED · retry (backoff) · pause (limit/auth) ◄┘
 *        later updates  ◄── bounce DSNs (IMAP sync) · open pixel · WhatsApp delivered/read webhooks
 *
 * The Delivery table is the source of truth; the queue only carries ids. Duplicate messages are harmless
 * (the claim fails), and anything that never reached the broker is re-published by the sweeper.
 */
import type { ParsedMail } from 'mailparser';
import type { Lead } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { currentOrgId, runAsOrg, runSystem } from '../lib/tenant.js';
import { queue, RETRY_TIERS } from '../lib/queue.js';
import { parseJson } from '../lib/http.js';
import { sendEmailToLead } from './email.js';
import { sendWhatsApp } from './whatsapp.js';
import { resolveMailbox } from './mailbox.js';
import { logActivity, updateActivityMeta } from './activity.js';
import { notify } from './notify.js';

export const QUEUES = { EMAIL: 'leadorbit.email', WHATSAPP: 'leadorbit.whatsapp' } as const;
const MAX_ATTEMPTS = Number(process.env.SEND_MAX_ATTEMPTS) || 3;
const PACE = {
  mailbox: Number(process.env.MAIL_BULK_DELAY_MS) || 1200, // personal inboxes: ~50/min keeps Gmail/M365 happy
  smtp: Number(process.env.SMTP_BULK_DELAY_MS) || 150,     // workspace SMTP / ESP relay
  whatsapp: Number(process.env.WA_BULK_DELAY_MS) || 100,   // Cloud API allows ~80 msg/s; stay well under
};
const PENDING = ['QUEUED', 'SENDING'];
type Job = { d: string; o: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const slots = new Map<string, number>();
/** Spaces sends from one sender `ms` apart, however many messages are in flight. */
async function throttle(key: string, ms: number) {
  const now = Date.now();
  const at = Math.max(now, slots.get(key) ?? 0);
  slots.set(key, at + ms);
  if (at > now) await sleep(at - now);
}

// ---------------------------------------------------------------------------
// Enqueue / publish
// ---------------------------------------------------------------------------
type Recipient = Pick<Lead, 'id' | 'email' | 'phone'>;

/** Creates a QUEUED delivery per recipient (once) and hands them to the queue. Call inside the org context. */
export async function enqueueCampaign(campaignId: string, channel: 'EMAIL' | 'WHATSAPP', recipients: Recipient[]) {
  const existing = new Set((await prisma.delivery.findMany({ where: { campaignId }, select: { leadId: true } })).map((d) => d.leadId));
  const fresh = recipients.filter((r) => !existing.has(r.id));
  for (let i = 0; i < fresh.length; i += 500) {
    await prisma.delivery.createMany({
      data: fresh.slice(i, i + 500).map((r) => ({ campaignId, leadId: r.id, channel, to: channel === 'EMAIL' ? r.email : r.phone })),
    });
  }
  await publishPending(campaignId);
  scheduleStats(campaignId);
  return fresh.length;
}

/** Publishes this org's not-yet-published deliveries (optionally for one campaign). Never throws. */
export async function publishPending(campaignId?: string) {
  const orgId = currentOrgId();
  for (;;) {
    const batch = await prisma.delivery.findMany({ where: { status: 'QUEUED', enqueuedAt: null, ...(campaignId ? { campaignId } : {}) }, select: { id: true, channel: true }, take: 2000, orderBy: { createdAt: 'asc' } });
    if (!batch.length) return;
    try {
      await publishJobs(batch.map((d) => ({ id: d.id, channel: d.channel, orgId: orgId! })));
    } catch (e) {
      console.warn(`[delivery] publish failed (${(e as Error).message}); the sweeper will retry`);
      return;
    }
    if (batch.length < 2000) return;
  }
}

async function publishJobs(rows: { id: string; channel: string; orgId: string }[]) {
  for (const ch of ['EMAIL', 'WHATSAPP'] as const) {
    const part = rows.filter((r) => r.channel === ch);
    if (!part.length) continue;
    await queue().publish(QUEUES[ch], part.map((r): Job => ({ d: r.id, o: r.orgId })));
    await runSystem(() => prisma.delivery.updateMany({ where: { id: { in: part.map((r) => r.id) }, enqueuedAt: null }, data: { enqueuedAt: new Date() } }));
  }
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------
export function startWorkers() {
  const q = queue();
  q.consume<Job>(QUEUES.EMAIL, (job) => processJob(job), { prefetch: Number(process.env.EMAIL_WORKER_PREFETCH) || 20 });
  q.consume<Job>(QUEUES.WHATSAPP, (job) => processJob(job), { prefetch: Number(process.env.WA_WORKER_PREFETCH) || 10 });
}

const unclaim = (id: string) => prisma.delivery.update({ where: { id }, data: { status: 'QUEUED', enqueuedAt: null, attempts: { decrement: 1 } } });

async function processJob(job: Job) {
  if (!job?.d || !job?.o) return;
  await runAsOrg(job.o, async () => {
    const d = await prisma.delivery.findUnique({ where: { id: job.d }, include: { campaign: true } });
    if (!d || d.status !== 'QUEUED') return;               // done already, or a duplicate message
    const c = d.campaign;
    if (c.status !== 'SENDING') return;                     // paused: resume re-publishes it
    const claimed = await prisma.delivery.updateMany({ where: { id: d.id, status: 'QUEUED' }, data: { status: 'SENDING', attempts: { increment: 1 } } });
    if (!claimed.count) return;                             // another worker got it
    const attempt = d.attempts + 1;

    try {
      const lead = await prisma.lead.findUnique({ where: { id: d.leadId }, include: { owner: true } });
      if (!lead) return void (await finish(d.id, 'FAILED', { error: 'Lead was deleted' }));
      const optedOut = d.channel === 'EMAIL' ? lead.emailOptOut || !!lead.emailBouncedAt || !lead.email : lead.waOptOut || !lead.phone;
      if (optedOut) return void (await finish(d.id, 'SKIPPED', { error: d.channel === 'EMAIL' ? (lead.emailBouncedAt ? 'Address bounced before' : 'Unsubscribed') : 'Opted out (STOP)' }));

      if (d.channel === 'EMAIL') {
        const tpl = c.templateId ? await prisma.emailTemplate.findUnique({ where: { id: c.templateId } }) : null;
        const subject = c.subject || tpl?.subject, body = c.body || tpl?.body;
        if (!subject || !body) return void (await finish(d.id, 'FAILED', { error: 'Email content missing (template deleted?)' }));
        const mb = await resolveMailbox({ mailboxId: c.mailboxId, userId: c.createdById, ownerId: lead.ownerId });
        await throttle(mb ? `mb:${mb.id}` : 'smtp', mb ? PACE.mailbox : PACE.smtp);
        if ((await prisma.campaign.findUnique({ where: { id: c.id }, select: { status: true } }))?.status !== 'SENDING') return void (await unclaim(d.id));

        const a = await sendEmailToLead(lead, subject, body, c.createdById, { campaignId: c.id, deliveryId: d.id }, { mailboxId: c.mailboxId, bulk: true });
        const m = parseJson<{ error?: string; errorKind?: string; simulated?: boolean }>(a.meta, {});
        if (!m.error) return void (await finish(d.id, 'SENT', { activityId: a.id, externalId: a.externalId, error: m.simulated ? 'Simulated — no mail server configured' : null }));
        if (m.errorKind === 'DAILY_LIMIT' || m.errorKind === 'AUTH') {
          await prisma.activity.delete({ where: { id: a.id } }); // not really attempted; it goes out after resume
          await unclaim(d.id);
          return void (await pauseCampaign(c.id, m.error));
        }
        if (m.errorKind === 'TRANSIENT' && attempt < MAX_ATTEMPTS) {
          await prisma.activity.delete({ where: { id: a.id } });
          return void (await retryLater(d.id, d.channel, job.o, attempt, m.error));
        }
        return void (await finish(d.id, 'FAILED', { activityId: a.id, externalId: a.externalId, error: m.error }));
      }

      // WhatsApp
      const wa = parseJson<{ name?: string; language?: string; params?: string[]; text?: string }>(c.waTemplate, {});
      await throttle('wa', PACE.whatsapp);
      if ((await prisma.campaign.findUnique({ where: { id: c.id }, select: { status: true } }))?.status !== 'SENDING') return void (await unclaim(d.id));
      const a = await sendWhatsApp(lead, wa.name ? { template: { name: wa.name, language: wa.language || 'en', params: wa.params ?? [] } } : { text: wa.text ?? '' }, c.createdById, { campaignId: c.id, deliveryId: d.id });
      const m = parseJson<{ status?: string; error?: string; httpStatus?: number; waMessageId?: string }>(a.meta, {});
      if (m.status !== 'failed') return void (await finish(d.id, 'SENT', { activityId: a.id, externalId: m.waMessageId ?? null, error: m.status === 'simulated' ? 'Simulated — WhatsApp not connected' : null }));
      const transient = m.httpStatus === 0 || m.httpStatus === 429 || (m.httpStatus ?? 0) >= 500;
      if (transient && attempt < MAX_ATTEMPTS) {
        await prisma.activity.delete({ where: { id: a.id } });
        return void (await retryLater(d.id, d.channel, job.o, attempt, m.error ?? 'Temporary error'));
      }
      await finish(d.id, 'FAILED', { activityId: a.id, error: m.error ?? 'WhatsApp send failed' });
    } catch (e) {
      // Unexpected crash: don't leave the row stuck in SENDING
      const msg = (e as Error).message;
      if (attempt < MAX_ATTEMPTS) await retryLater(d.id, d.channel, job.o, attempt, msg);
      else await finish(d.id, 'FAILED', { error: msg });
    } finally {
      scheduleStats(c.id);
    }
  });
}

async function finish(id: string, status: 'SENT' | 'FAILED' | 'SKIPPED', data: { activityId?: string; externalId?: string | null; error?: string | null }) {
  const now = new Date();
  await prisma.delivery.update({ where: { id }, data: { status, ...data, ...(status === 'SENT' ? { sentAt: now } : { failedAt: now }) } });
}

async function retryLater(id: string, channel: string, orgId: string, attempt: number, error: string) {
  const delayMs = RETRY_TIERS[Math.min(attempt - 1, RETRY_TIERS.length - 1)];
  await prisma.delivery.update({ where: { id }, data: { status: 'QUEUED', error: `Retrying (attempt ${attempt + 1}/${MAX_ATTEMPTS}): ${error}`, enqueuedAt: new Date() } });
  try { await queue().publish(QUEUES[channel as 'EMAIL' | 'WHATSAPP'], [{ d: id, o: orgId }], { delayMs }); }
  catch { await prisma.delivery.update({ where: { id }, data: { enqueuedAt: null } }); } // sweeper will publish it
}

export async function pauseCampaign(campaignId: string, reason: string) {
  const r = await prisma.campaign.updateMany({ where: { id: campaignId, status: 'SENDING' }, data: { status: 'PAUSED', pauseReason: reason } });
  if (r.count) {
    const c = await prisma.campaign.findUnique({ where: { id: campaignId } });
    await notify(c?.createdById, { type: 'CAMPAIGN', title: `Campaign paused: ${c?.name}`, body: reason.slice(0, 200), link: '/campaigns' });
  }
}

/** Resume a paused campaign or retry its failures: re-publish everything still waiting. */
export async function resumeCampaign(campaignId: string, opts: { retryFailed?: boolean } = {}) {
  if (opts.retryFailed) {
    await prisma.delivery.updateMany({ where: { campaignId, status: 'FAILED' }, data: { status: 'QUEUED', attempts: 0, error: null, failedAt: null, enqueuedAt: null } });
  }
  await prisma.delivery.updateMany({ where: { campaignId, status: 'QUEUED' }, data: { enqueuedAt: null } });
  await prisma.campaign.update({ where: { id: campaignId }, data: { status: 'SENDING', pauseReason: null } });
  await publishPending(campaignId);
  scheduleStats(campaignId);
}

// ---------------------------------------------------------------------------
// Stats (debounced recount from the Delivery table — always exact)
// ---------------------------------------------------------------------------
const statTimers = new Map<string, NodeJS.Timeout>();
export function scheduleStats(campaignId: string) {
  const orgId = currentOrgId();
  if (!orgId || statTimers.has(campaignId)) return;
  statTimers.set(campaignId, setTimeout(() => {
    statTimers.delete(campaignId);
    void runAsOrg(orgId, () => refreshStats(campaignId)).catch((e) => console.error('[delivery] stats', e));
  }, 700));
}

export async function deliveryCounts(campaignId: string) {
  const rows = await prisma.delivery.groupBy({ by: ['status'], where: { campaignId }, _count: { _all: true } });
  const by: Record<string, number> = { QUEUED: 0, SENDING: 0, SENT: 0, DELIVERED: 0, OPENED: 0, READ: 0, BOUNCED: 0, FAILED: 0, SKIPPED: 0 };
  for (const r of rows) by[r.status] = r._count._all;
  return by;
}

export async function refreshStats(campaignId: string) {
  const c = await prisma.campaign.findUnique({ where: { id: campaignId } });
  if (!c) return;
  const by = await deliveryCounts(campaignId);
  const total = Object.values(by).reduce((a, b) => a + b, 0);
  if (!total && c.sentCount + c.failedCount > 0) return; // sent before per-recipient tracking existed: keep its counters
  const accepted = by.SENT + by.DELIVERED + by.OPENED + by.READ + by.BOUNCED; // the server took it
  const delivered = c.channel === 'EMAIL' ? by.SENT + by.DELIVERED + by.OPENED : by.DELIVERED + by.READ; // email: accepted and not bounced · WhatsApp: confirmed by Meta
  const opened = c.channel === 'EMAIL' ? await prisma.delivery.count({ where: { campaignId, openedAt: { not: null } } }) : by.READ;
  const pending = by.QUEUED + by.SENDING;
  const done = total > 0 && pending === 0 && c.status === 'SENDING';
  await prisma.campaign.update({
    where: { id: campaignId },
    data: {
      sentCount: accepted, deliveredCount: delivered, openCount: opened, bouncedCount: by.BOUNCED, failedCount: by.FAILED, queuedCount: pending,
      skippedCount: Math.max(0, c.audience - total) + by.SKIPPED,
      ...(done ? { status: 'SENT', sentAt: new Date() } : {}),
    },
  });
  if (done) await notify(c.createdById, { type: 'CAMPAIGN', title: `Campaign sent: ${c.name}`, body: `${delivered} delivered · ${by.FAILED} failed${by.BOUNCED ? ` · ${by.BOUNCED} bounced` : ''}`, link: '/campaigns' });
}

// ---------------------------------------------------------------------------
// Feedback after sending: opens, WhatsApp receipts, bounces
// ---------------------------------------------------------------------------
export async function markOpened(activityId: string) {
  const d = await prisma.delivery.findFirst({ where: { activityId } });
  if (!d) return false;
  if (!d.openedAt) await prisma.delivery.update({ where: { id: d.id }, data: { openedAt: new Date(), ...(['SENT', 'DELIVERED'].includes(d.status) ? { status: 'OPENED' } : {}) } });
  scheduleStats(d.campaignId);
  return true;
}

export async function markWhatsAppStatus(wamid: string, status: string, error?: string) {
  const d = await prisma.delivery.findFirst({ where: { externalId: wamid } });
  if (!d) return;
  const now = new Date();
  if (status === 'delivered' && d.status === 'SENT') await prisma.delivery.update({ where: { id: d.id }, data: { status: 'DELIVERED', deliveredAt: now } });
  else if (status === 'read' && ['SENT', 'DELIVERED'].includes(d.status)) await prisma.delivery.update({ where: { id: d.id }, data: { status: 'READ', deliveredAt: d.deliveredAt ?? now, openedAt: now } });
  else if (status === 'failed') await prisma.delivery.update({ where: { id: d.id }, data: { status: 'FAILED', failedAt: now, error: error ?? 'Rejected by WhatsApp' } });
  scheduleStats(d.campaignId);
}

/** Recognises a non-delivery report (RFC 3464 DSN, or a classic mailer-daemon bounce). */
export function parseBounce(p: ParsedMail) {
  const ct = p.headers.get('content-type') as { value?: string; params?: Record<string, string> } | string | undefined;
  const type = typeof ct === 'string' ? ct : ct?.value ?? '';
  const reportType = typeof ct === 'object' ? ct?.params?.['report-type'] ?? '' : '';
  const from = (p.from?.value?.[0]?.address ?? '').toLowerCase();
  const isDsn = /multipart\/report/i.test(type) && /delivery-status/i.test(reportType);
  const looksLikeBounce = /mailer-daemon|postmaster/.test(from) && /undeliver|delivery (status )?(notification|failure)|returned mail|failure notice|could not be delivered|delivery has failed|not delivered/i.test(p.subject ?? '');
  if (!isDsn && !looksLikeBounce) return null;

  const blob = [p.text ?? '', ...p.attachments.filter((a) => /delivery-status|rfc822|text\/plain/i.test(a.contentType)).map((a) => a.content.toString('utf8'))].join('\n');
  const status = blob.match(/^Status:\s*([245]\.\d{1,3}\.\d{1,3})/im)?.[1];
  if (status && !status.startsWith('5')) return null; // 4.x.x = delayed, still trying — not a bounce
  const ids = [...blob.matchAll(/^Message-ID:\s*(<[^>\s]+>)/gim)].map((m) => m[1]).filter((id) => id !== p.messageId);
  const recipient = blob.match(/^(?:Final|Original)-Recipient:\s*rfc822;\s*<?([^\s>]+)>?/im)?.[1]?.toLowerCase();
  const diagnostic = blob.match(/^Diagnostic-Code:\s*(?:smtp;\s*)?(.+(?:\n[ \t].+)*)/im)?.[1]?.replace(/\s+/g, ' ').trim();
  return { isDsn, ids: [...new Set(ids)], recipient, status, reason: (diagnostic || (status ? `Status ${status}` : 'Message could not be delivered')).slice(0, 300) };
}

/** Applies a bounce to the original email (and its campaign delivery). Returns true if it matched. Call in org context. */
export async function handleBounce(p: ParsedMail) {
  const b = parseBounce(p);
  if (!b) return false;
  let originals = b.ids.length ? await prisma.activity.findMany({ where: { externalId: { in: b.ids }, type: 'EMAIL' } }) : [];
  if (!originals.length && b.recipient && b.isDsn) {
    // DSN without the original headers: match the latest email we sent to that address
    const lead = await prisma.lead.findFirst({ where: { email: b.recipient } });
    const last = lead ? await prisma.activity.findFirst({ where: { leadId: lead.id, type: 'EMAIL', createdAt: { gte: new Date(Date.now() - 7 * 86400_000) }, meta: { contains: '"direction":"outbound"' } }, orderBy: { createdAt: 'desc' } }) : null;
    originals = last ? [last] : [];
  }
  for (const a of originals) {
    if (parseJson<any>(a.meta, {}).bounced) continue;
    await updateActivityMeta(a.id, { bounced: true, bounceReason: b.reason, delivered: false });
    await prisma.lead.update({ where: { id: a.leadId }, data: { emailBouncedAt: new Date() } });
    await logActivity({ leadId: a.leadId, type: 'SYSTEM', subject: `Email bounced: “${a.subject ?? ''}”`, body: b.reason, externalId: p.messageId ?? null });
    const d = await prisma.delivery.findFirst({ where: { OR: [{ activityId: a.id }, { externalId: a.externalId ?? '__none__' }] } });
    if (d) {
      await prisma.delivery.update({ where: { id: d.id }, data: { status: 'BOUNCED', bouncedAt: new Date(), error: b.reason } });
      scheduleStats(d.campaignId);
    }
  }
  return true; // a bounce is never imported as a conversation, matched or not
}

// ---------------------------------------------------------------------------
// Sweeper: the safety net that makes the queue loss-tolerant
// ---------------------------------------------------------------------------
export async function sweepOutbox() {
  await runSystem(async () => {
    // 1. A worker died mid-send: we can't know if it went out, so report it rather than risk a double send
    const stuck = await prisma.delivery.findMany({ where: { status: 'SENDING', updatedAt: { lt: new Date(Date.now() - 15 * 60_000) } }, select: { id: true, campaignId: true, orgId: true } });
    if (stuck.length) await prisma.delivery.updateMany({ where: { id: { in: stuck.map((s) => s.id) } }, data: { status: 'FAILED', failedAt: new Date(), error: 'Interrupted while sending (worker restarted) — use “Retry failed” to send again' } });

    // 2. Stalled campaigns (broker lost its messages, or the in-process queue restarted): re-publish
    const sending = await prisma.campaign.findMany({ where: { status: 'SENDING' }, select: { id: true, orgId: true } });
    for (const c of sending) {
      const last = await prisma.delivery.aggregate({ where: { campaignId: c.id }, _max: { updatedAt: true } });
      if (last._max.updatedAt && last._max.updatedAt.getTime() < Date.now() - 30 * 60_000) {
        await prisma.delivery.updateMany({ where: { campaignId: c.id, status: 'QUEUED' }, data: { enqueuedAt: null } });
      }
    }

    // 3. Anything not yet on the broker (publish failed / broker was down)
    const unpublished = await prisma.delivery.findMany({ where: { status: 'QUEUED', enqueuedAt: null, campaign: { status: 'SENDING' } }, select: { id: true, channel: true, orgId: true }, take: 5000 });
    if (unpublished.length && queue().connected()) {
      try { await publishJobs(unpublished); } catch (e) { console.warn('[delivery] sweeper publish failed:', (e as Error).message); }
    }

    // 4. Recount campaigns that may have finished (or had stuck rows failed above)
    for (const c of [...sending, ...stuck.map((s) => ({ id: s.campaignId, orgId: s.orgId }))]) await runAsOrg(c.orgId, () => refreshStats(c.id));
  });
}

/** Campaigns sent before per-recipient tracking: what was "sent" then is "delivered" now (no bounce data). */
export async function backfillLegacyCampaigns() {
  await runSystem(async () => {
    const legacy = await prisma.campaign.findMany({ where: { deliveredCount: 0, sentCount: { gt: 0 }, deliveries: { none: {} } }, select: { id: true, sentCount: true } });
    for (const c of legacy) await prisma.campaign.update({ where: { id: c.id }, data: { deliveredCount: c.sentCount } });
  });
}

/** In-process queue loses its messages on restart: mark them unpublished so they go out again. */
export async function recoverAfterRestart() {
  if (queue().kind !== 'memory') return;
  await runSystem(() => prisma.delivery.updateMany({ where: { status: 'QUEUED', campaign: { status: 'SENDING' } }, data: { enqueuedAt: null } }));
}
