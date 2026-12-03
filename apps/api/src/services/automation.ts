import { prisma } from '../lib/prisma.js';
import { safeFetch } from '../lib/security.js';
import { parseJson, tagsToArray, tagsToString } from '../lib/http.js';
import { assignLead, nextRoundRobinUser } from './assignment.js';
import { logActivity } from './activity.js';
import { sendEmailToLead } from './email.js';
import type { Lead } from '@prisma/client';
import { leadField } from '../lib/fields.js';
import { hasFeature } from '../lib/plans.js';
import { orgHas } from './usage.js';
import { sendWhatsApp } from './whatsapp.js';
import { leadPayload, sign } from './events.js';

export type Trigger = 'LEAD_CREATED' | 'STAGE_CHANGED' | 'LEAD_UPDATED';
export type Condition = { field: string; op: string; value: string };
export type Action = { type: string; params: Record<string, any> };

export function matches(cond: Condition, lead: Lead): boolean {
  if (cond.field === 'tags') {
    const tags = tagsToArray(lead.tags).map((t) => t.toLowerCase());
    const v = cond.value.toLowerCase();
    return cond.op === 'not_contains' ? !tags.includes(v) : tags.includes(v);
  }
  const val = leadField(lead, cond.field);
  const a = val.toLowerCase();
  const b = (cond.value ?? '').toLowerCase();
  switch (cond.op) {
    case 'equals': return a === b;
    case 'not_equals': return a !== b;
    case 'contains': return a.includes(b);
    case 'not_contains': return !a.includes(b);
    case 'gte': return Number(val) >= Number(cond.value);
    case 'lte': return Number(val) <= Number(cond.value);
    case 'is_empty': return a.trim() === '';
    case 'not_empty': return a.trim() !== '';
    default: return false;
  }
}

async function runAction(action: Action, leadId: string, automationName: string) {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, include: { owner: true } });
  if (!lead) return;
  const p = action.params ?? {};
  switch (action.type) {
    case 'ASSIGN_ROUND_ROBIN': {
      const uid = await nextRoundRobinUser();
      if (uid) await assignLead(leadId, uid, null, `Automation: ${automationName}`);
      break;
    }
    case 'ASSIGN_USER':
      if (p.userId) await assignLead(leadId, p.userId, null, `Automation: ${automationName}`);
      break;
    case 'ADD_TAG':
      if (p.tag) await prisma.lead.update({ where: { id: leadId }, data: { tags: tagsToString([...tagsToArray(lead.tags), p.tag]) } });
      break;
    case 'REMOVE_TAG':
      if (p.tag) await prisma.lead.update({ where: { id: leadId }, data: { tags: tagsToString(tagsToArray(lead.tags).filter((t) => t.toLowerCase() !== String(p.tag).toLowerCase())) } });
      break;
    case 'CHANGE_STAGE':
      if (p.stageId && p.stageId !== lead.stageId) {
        const stage = await prisma.stage.findUnique({ where: { id: p.stageId } });
        if (stage) {
          await prisma.lead.update({ where: { id: leadId }, data: { stageId: stage.id, convertedAt: stage.type === 'WON' ? new Date() : lead.convertedAt } });
          await logActivity({ leadId, type: 'STAGE_CHANGE', subject: `Stage changed to ${stage.name}`, meta: { from: lead.stageId, to: stage.id, by: automationName } });
        }
      }
      break;
    case 'CREATE_TASK': {
      const fresh = await prisma.lead.findUnique({ where: { id: leadId } });
      const assigneeId = fresh?.ownerId ?? (await prisma.user.findFirst({ where: { role: 'ADMIN', active: true } }))?.id;
      if (!assigneeId) break;
      await prisma.task.create({
        data: {
          title: p.title || `Follow up with ${lead.firstName}`,
          type: p.taskType || 'FOLLOW_UP',
          priority: p.priority || 'MEDIUM',
          dueAt: new Date(Date.now() + (Number(p.dueInHours) || 24) * 3600_000),
          leadId, assigneeId,
        },
      });
      break;
    }
    case 'SEND_WHATSAPP': {
      if (!lead.phone) break;
      { const org = await prisma.organization.findUnique({ where: { id: lead.orgId } }); if (!org || !hasFeature(org, 'whatsapp')) throw new Error('WhatsApp is not included in your plan'); }
      if (p.templateName) await sendWhatsApp(lead, { template: { name: p.templateName, language: p.language || 'en', params: String(p.params || '').split('|').map((x: string) => x.trim()).filter(Boolean) } }, null);
      else if (p.text) await sendWhatsApp(lead, { text: p.text }, null);
      break;
    }
    case 'WEBHOOK': {
      if (!p.url) break;
      const body = JSON.stringify({ event: 'automation', automation: automationName, data: await leadPayload(leadId) });
      const res = await safeFetch(p.url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(p.secret ? { 'X-LeadOrbit-Signature': sign(p.secret, body) } : {}) }, body });
      if (!res.ok) throw new Error(`Webhook ${p.url} responded ${res.status}`);
      break;
    }
    case 'SEND_EMAIL': {
      if (!p.templateId || !lead.email) break;
      const tpl = await prisma.emailTemplate.findUnique({ where: { id: p.templateId } });
      if (tpl) await sendEmailToLead(lead, tpl.subject, tpl.body, null);
      break;
    }
  }
}

export async function runAutomations(trigger: Trigger, leadId: string) {
  if (!(await orgHas('automations'))) return; // plan lapsed or excludes automations
  const automations = await prisma.automation.findMany({ where: { active: true, trigger }, orderBy: { createdAt: 'asc' } });
  for (const a of automations) {
    const lead = await prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead) return;
    const conditions = parseJson<Condition[]>(a.conditions, []);
    if (!conditions.every((c) => matches(c, lead))) continue;
    const actions = parseJson<Action[]>(a.actions, []);
    try {
      for (const act of actions) await runAction(act, leadId, a.name);
      await prisma.automation.update({ where: { id: a.id }, data: { runCount: { increment: 1 }, lastRunAt: new Date() } });
      await logActivity({ leadId, type: 'SYSTEM', subject: `Automation ran: ${a.name}`, meta: { automationId: a.id } });
    } catch (e) {
      await logActivity({ leadId, type: 'SYSTEM', subject: `Automation failed: ${a.name}`, body: (e as Error).message, meta: { automationId: a.id } });
    }
  }
}
