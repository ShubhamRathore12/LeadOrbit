import { prisma } from '../lib/prisma.js';
import { HttpError, parseJson, tagsToString } from '../lib/http.js';
import { normPhone } from '../lib/phone.js';
import { logActivity } from './activity.js';
import { runAutomations } from './automation.js';
import { recomputeScore } from './scoring.js';
import { assignLead, nextRoundRobinUser } from './assignment.js';
import { getSetting } from './settings.js';
import { emitLead } from './events.js';
import { startSla } from './sla.js';
import { assertWithinLimit } from './usage.js';

export const LEAD_FIELDS = ['firstName', 'lastName', 'email', 'phone', 'company', 'jobTitle', 'city', 'country', 'website', 'source', 'campaign', 'value', 'tags', 'stageId', 'ownerId'] as const;
export type LeadInput = Partial<Record<(typeof LEAD_FIELDS)[number], any>> & { custom?: Record<string, unknown> };

/** Validates and coerces custom field values against their definitions. Unknown keys are dropped. */
export async function cleanCustom(input: Record<string, unknown> | undefined, existing: Record<string, unknown> = {}) {
  if (!input || typeof input !== 'object') return undefined;
  const defs = await prisma.customField.findMany();
  const out: Record<string, unknown> = { ...existing };
  for (const d of defs) {
    if (!(d.key in input)) continue;
    let v = input[d.key];
    if (v === '' || v === null || v === undefined) { delete out[d.key]; continue; }
    if (d.type === 'number') { v = Number(v); if (Number.isNaN(v)) throw new HttpError(400, `${d.label} must be a number`); }
    if (d.type === 'checkbox') v = v === true || v === 'true' || v === 'yes' || v === '1';
    if (d.type === 'select') { const opts = parseJson<string[]>(d.options, []); if (opts.length && !opts.includes(String(v))) throw new HttpError(400, `${d.label} must be one of: ${opts.join(', ')}`); }
    out[d.key] = v;
  }
  return out;
}

function clean(input: LeadInput) {
  const data: Record<string, any> = {};
  for (const k of LEAD_FIELDS) {
    if (input[k] === undefined) continue;
    let v = input[k];
    if (typeof v === 'string') v = v.trim();
    if (k === 'value') v = Number(v) || 0;
    if (k === 'tags') v = tagsToString(v);
    if (k === 'email' && v) v = String(v).toLowerCase();
    if (v === '' && !['lastName', 'tags'].includes(k)) v = null;
    data[k] = v;
  }
  if ('phone' in data) data.phoneNorm = normPhone(data.phone);
  return data;
}

export async function findDuplicate(email?: string | null, phone?: string | null, excludeId?: string) {
  const or: any[] = [];
  if (email) or.push({ email: email.toLowerCase().trim() });
  const pn = normPhone(phone);
  if (pn) or.push({ phoneNorm: pn });
  if (!or.length) return null;
  return prisma.lead.findFirst({ where: { OR: or, ...(excludeId ? { NOT: { id: excludeId } } : {}) } });
}

export async function createLead(input: LeadInput, actorId: string | null, opts: { activityType?: string; activityNote?: string; skipAutoAssign?: boolean } = {}) {
  const data = clean(input);
  if (!data.firstName) throw new HttpError(400, 'First name is required');
  const custom = await cleanCustom(input.custom);
  if (custom) data.custom = JSON.stringify(custom);
  if (!data.stageId) {
    const first = await prisma.stage.findFirst({ orderBy: { order: 'asc' } });
    if (!first) throw new HttpError(500, 'No pipeline stages configured');
    data.stageId = first.id;
  }
  await assertWithinLimit('leads');
  const lead = await prisma.lead.create({ data: data as any });
  await startSla(lead.id);
  await logActivity({
    leadId: lead.id, userId: actorId, type: opts.activityType ?? 'SYSTEM', silent: true,
    subject: opts.activityType === 'FORM' ? 'Lead captured from form' : 'Lead created',
    body: opts.activityNote, meta: { source: lead.source },
  });
  // Round-robin first so automations (emails, tasks) know the owner; automations may still re-assign.
  if (!lead.ownerId && !opts.skipAutoAssign && (await getSetting('autoAssign')) === 'true') {
    const uid = await nextRoundRobinUser();
    if (uid) await assignLead(lead.id, uid, null, 'Round-robin auto assignment');
  }
  await runAutomations('LEAD_CREATED', lead.id);
  await recomputeScore(lead.id);
  emitLead('lead.created', lead.id);
  return prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
}

export async function updateLead(id: string, input: LeadInput, actorId: string | null) {
  const before = await prisma.lead.findUnique({ where: { id }, include: { stage: true } });
  if (!before) throw new HttpError(404, 'Lead not found');
  const data = clean(input);
  const custom = await cleanCustom(input.custom, parseJson(before.custom, {}));
  if (custom) data.custom = JSON.stringify(custom);
  const { ownerId, ...rest } = data;

  let stageChanged = false;
  if (rest.stageId && rest.stageId !== before.stageId) {
    const stage = await prisma.stage.findUnique({ where: { id: rest.stageId } });
    if (!stage) throw new HttpError(400, 'Unknown stage');
    stageChanged = true;
    rest.convertedAt = stage.type === 'WON' ? new Date() : null;
    await prisma.lead.update({ where: { id }, data: rest });
    await logActivity({ leadId: id, userId: actorId, type: 'STAGE_CHANGE', subject: `${before.stage.name} → ${stage.name}`, meta: { from: before.stageId, to: stage.id } });
  } else if (Object.keys(rest).length) {
    await prisma.lead.update({ where: { id }, data: rest });
  }
  if (ownerId !== undefined && ownerId !== before.ownerId) await assignLead(id, ownerId, actorId, 'Manual');

  if (stageChanged) await runAutomations('STAGE_CHANGED', id);
  await runAutomations('LEAD_UPDATED', id);
  await recomputeScore(id);
  if (stageChanged) emitLead('lead.stage_changed', id, { previousStage: before.stage.name });
  emitLead('lead.updated', id);
  return prisma.lead.findUniqueOrThrow({ where: { id } });
}

/** One-time backfill for rows created before phoneNorm existed. */
export async function backfillPhoneNorm() {
  const rows = await prisma.lead.findMany({ where: { phoneNorm: null, NOT: { phone: null } }, select: { id: true, phone: true } });
  for (const r of rows) await prisma.lead.update({ where: { id: r.id }, data: { phoneNorm: normPhone(r.phone) } });
  return rows.length;
}
