import { prisma } from '../lib/prisma.js';
import { emit, leadPayload } from './events.js';
import { markResponse } from './sla.js';

const ENGAGEMENT = ['NOTE', 'CALL', 'EMAIL', 'MEETING', 'WHATSAPP', 'SMS', 'FORM'];

export async function logActivity(input: {
  leadId: string; userId?: string | null; type: string; subject?: string | null; body?: string | null; meta?: Record<string, unknown>; silent?: boolean;
  externalId?: string | null; threadId?: string | null; mailboxId?: string | null; createdAt?: Date;
}) {
  const activity = await prisma.activity.create({
    data: {
      leadId: input.leadId,
      userId: input.userId ?? null,
      type: input.type,
      subject: input.subject ?? null,
      body: input.body ?? null,
      meta: JSON.stringify(input.meta ?? {}),
      externalId: input.externalId ?? null, threadId: input.threadId ?? null, mailboxId: input.mailboxId ?? null,
      ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    },
  });
  if (ENGAGEMENT.includes(input.type)) {
    // Synced messages can be older than the latest activity — only move lastActivityAt forward
    await prisma.lead.updateMany({ where: { id: input.leadId, OR: [{ lastActivityAt: null }, { lastActivityAt: { lt: activity.createdAt } }] }, data: { lastActivityAt: activity.createdAt } });
    await markResponse(input.leadId, input.type, input.userId, input.meta, activity.createdAt);
    if (!input.silent) emit('activity.created', async () => ({ activity: { ...activity, meta: input.meta ?? {} }, lead: await leadPayload(input.leadId) }));
  }
  return activity;
}

export async function updateActivityMeta(id: string, patch: Record<string, unknown>) {
  const a = await prisma.activity.findUnique({ where: { id } });
  if (!a) return null;
  const meta = { ...JSON.parse(a.meta || '{}'), ...patch };
  return prisma.activity.update({ where: { id }, data: { meta: JSON.stringify(meta) } });
}
