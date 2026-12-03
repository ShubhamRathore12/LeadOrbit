import { prisma } from '../lib/prisma.js';
import { getSetting, setSetting } from './settings.js';
import { logActivity } from './activity.js';
import { emitLead } from './events.js';
import { notify } from './notify.js';

/** Picks the next user in the round-robin pool. */
export async function nextRoundRobinUser(): Promise<string | null> {
  const pool = await prisma.user.findMany({ where: { active: true, inRoundRobin: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  if (!pool.length) return null;
  const cursor = Number(await getSetting('rrCursor')) || 0;
  const user = pool[cursor % pool.length];
  await setSetting('rrCursor', String((cursor + 1) % pool.length));
  return user.id;
}

export async function assignLead(leadId: string, ownerId: string | null, actorId: string | null, reason: string) {
  const lead = await prisma.lead.findUnique({ where: { id: leadId } });
  if (!lead || lead.ownerId === ownerId) return;
  await prisma.lead.update({ where: { id: leadId }, data: { ownerId } });
  const owner = ownerId ? await prisma.user.findUnique({ where: { id: ownerId } }) : null;
  await logActivity({ leadId, userId: actorId, type: 'OWNER_CHANGE', subject: owner ? `Assigned to ${owner.name}` : 'Unassigned', meta: { from: lead.ownerId, to: ownerId, reason } });
  if (ownerId && ownerId !== actorId) {
    await notify(ownerId, { type: 'LEAD_ASSIGNED', title: `New lead assigned: ${lead.firstName} ${lead.lastName}`.trim(), body: `${lead.source}${lead.company ? ` · ${lead.company}` : ''} — ${reason}`, link: `/leads/${leadId}` });
  }
  emitLead('lead.assigned', leadId, { previousOwnerId: lead.ownerId, reason });
}
