// First-response SLA: every new lead gets a deadline; the first outbound call/email/WhatsApp/meeting
// by a rep stops the clock. Breaches notify owner + managers and can auto-reassign.
import { prisma } from '../lib/prisma.js';
import { runAsOrg, runSystem } from '../lib/tenant.js';
import { getAllSettings } from './settings.js';
import { notify } from './notify.js';
import { logActivity } from './activity.js';
import { assignLead, nextRoundRobinUser } from './assignment.js';
import { hasFeature } from '../lib/plans.js';
import { currentOrgId } from '../lib/tenant.js';

export const RESPONSE_TYPES = ['CALL', 'EMAIL', 'MEETING', 'WHATSAPP', 'SMS'];

/** Adds minutes counting only business hours when enabled. */
export function addBusinessMinutes(from: Date, minutes: number, s: Record<string, string>): Date {
  if (s.slaBusinessHours !== 'true') return new Date(from.getTime() + minutes * 60_000);
  const startH = Number(s.slaDayStart) || 9, endH = Number(s.slaDayEnd) || 19;
  const days = new Set((s.slaWorkDays || '1,2,3,4,5').split(',').map(Number));
  const d = new Date(from);
  let left = minutes;
  for (let guard = 0; left > 0 && guard < 400; guard++) {
    const open = new Date(d); open.setHours(startH, 0, 0, 0);
    const close = new Date(d); close.setHours(endH, 0, 0, 0);
    if (!days.has(d.getDay()) || d >= close) { d.setDate(d.getDate() + 1); d.setHours(startH, 0, 0, 0); continue; }
    if (d < open) d.setTime(open.getTime());
    const avail = (close.getTime() - d.getTime()) / 60_000;
    if (left <= avail) { d.setTime(d.getTime() + left * 60_000); left = 0; }
    else { left -= avail; d.setDate(d.getDate() + 1); d.setHours(startH, 0, 0, 0); }
  }
  return d;
}

export async function startSla(leadId: string) {
  const orgId = currentOrgId();
  const org = orgId ? await prisma.organization.findUnique({ where: { id: orgId } }) : null;
  if (!org || !hasFeature(org, 'sla')) return;
  const s = await getAllSettings();
  if (s.slaEnabled !== 'true') return;
  const minutes = Math.max(1, Number(s.slaFirstResponseMinutes) || 30);
  await prisma.lead.update({ where: { id: leadId }, data: { slaDueAt: addBusinessMinutes(new Date(), minutes, s) } });
}

/** Called for every activity: the first human outbound touch marks the response. */
export async function markResponse(leadId: string, type: string, userId: string | null | undefined, meta: Record<string, unknown> = {}, at = new Date()) {
  if (!userId || !RESPONSE_TYPES.includes(type) || meta.direction === 'inbound' || meta.campaignId) return; // bulk sends aren't a personal response
  await prisma.lead.updateMany({ where: { id: leadId, firstResponseAt: null, createdAt: { lte: at } }, data: { firstResponseAt: at } });
}

/** Runs every minute across all orgs. */
export async function slaSweep() {
  const now = new Date();
  const candidates = await runSystem(() => prisma.lead.findMany({
    where: { firstResponseAt: null, slaBreachedAt: null, slaDueAt: { not: null }, stage: { type: 'OPEN' } },
    select: { id: true, orgId: true, slaDueAt: true, slaWarned: true, createdAt: true, ownerId: true, firstName: true, lastName: true },
    take: 1000,
  }));
  for (const l of candidates) {
    await runAsOrg(l.orgId, async () => {
      const name = `${l.firstName} ${l.lastName}`.trim();
      const due = l.slaDueAt!;
      const windowMs = Math.max(60_000, due.getTime() - l.createdAt.getTime());
      if (due <= now) {
        await prisma.lead.update({ where: { id: l.id }, data: { slaBreachedAt: now } });
        await logActivity({ leadId: l.id, type: 'SYSTEM', subject: 'First-response SLA breached', meta: { dueAt: due } });
        const managers = await prisma.user.findMany({ where: { active: true, role: { in: ['ADMIN', 'MANAGER'] } }, select: { id: true } });
        const recipients = new Set([l.ownerId, ...managers.map((m) => m.id)].filter(Boolean) as string[]);
        for (const uid of recipients) await notify(uid, { type: 'SLA_BREACH', title: `SLA breached: ${name}`, body: 'No response within the first-response window', link: `/leads/${l.id}` });
        const s = await getAllSettings();
        const org = await runSystem(() => prisma.organization.findUnique({ where: { id: l.orgId } }));
        if (s.slaEscalation === 'reassign' && org && hasFeature(org, 'slaEscalation')) {
          let next: string | null = null;
          for (let i = 0; i < 5 && (!next || next === l.ownerId); i++) next = await nextRoundRobinUser();
          if (next && next !== l.ownerId) await assignLead(l.id, next, null, 'SLA escalation');
        }
      } else if (!l.slaWarned && due.getTime() - now.getTime() <= Math.min(5 * 60_000, windowMs * 0.25)) {
        await prisma.lead.update({ where: { id: l.id }, data: { slaWarned: true } });
        await notify(l.ownerId, { type: 'SLA_WARNING', title: `Respond soon: ${name}`, body: `First-response SLA due at ${due.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`, link: `/leads/${l.id}` });
      }
    });
  }
}

/** Derives firstResponseAt for leads that existed before SLA tracking. */
export async function backfillFirstResponse() {
  const leads = await prisma.lead.findMany({ where: { firstResponseAt: null }, select: { id: true } });
  let n = 0;
  for (const l of leads) {
    const a = await prisma.activity.findFirst({ where: { leadId: l.id, type: { in: RESPONSE_TYPES }, NOT: { userId: null } }, orderBy: { createdAt: 'asc' } });
    if (a && !a.meta.includes('"inbound"')) { await prisma.lead.update({ where: { id: l.id }, data: { firstResponseAt: a.createdAt } }); n++; }
  }
  return n;
}

/**
 * Gives leads that existed before SLA tracking a deadline (createdAt + window) and silently records
 * historical breaches, so reports are meaningful and the sweep doesn't flood people with old alerts.
 */
export async function backfillSlaDue() {
  const s = await getAllSettings();
  const minutes = Math.max(1, Number(s.slaFirstResponseMinutes) || 30);
  const now = Date.now();
  const leads = await prisma.lead.findMany({ where: { slaDueAt: null }, select: { id: true, createdAt: true, firstResponseAt: true, stage: { select: { type: true } } } });
  for (const l of leads) {
    const due = addBusinessMinutes(l.createdAt, minutes, s);
    const breached = l.firstResponseAt ? l.firstResponseAt > due : due.getTime() < now;
    await prisma.lead.update({
      where: { id: l.id },
      data: { slaDueAt: due, slaWarned: due.getTime() < now, slaBreachedAt: breached && (l.firstResponseAt || l.stage.type === 'OPEN') ? due : null },
    });
  }
  return leads.length;
}
