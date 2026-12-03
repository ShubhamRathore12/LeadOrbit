// WhatsApp Business Platform (Meta Cloud API) integration.
// Configure in Integrations → WhatsApp. Without credentials, messages are logged as simulated.
import crypto from 'node:crypto';
import type { Lead } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { markWhatsAppStatus } from './delivery.js';
import { normPhone, toIntl } from '../lib/phone.js';
import { getSetting } from './settings.js';
import { logActivity } from './activity.js';
import { renderTemplate } from './email.js';
import { emit, leadPayload } from './events.js';
import { notify } from './notify.js';

const GRAPH = 'https://graph.facebook.com/v21.0';

export async function waConfig() {
  const [phoneNumberId, accessToken, verifyToken, appSecret, countryCode, businessAccountId] = await Promise.all(
    ['waPhoneNumberId', 'waAccessToken', 'waVerifyToken', 'waAppSecret', 'waCountryCode', 'waBusinessAccountId'].map(getSetting),
  );
  return { phoneNumberId, accessToken, verifyToken, appSecret, countryCode: countryCode || '91', businessAccountId, configured: !!(phoneNumberId && accessToken) };
}

export type WaMessage = { text: string } | { template: { name: string; language: string; params?: string[] } };

export async function sendWhatsApp(lead: Lead & { owner?: { name: string } | null }, msg: WaMessage, userId: string | null, extraMeta: Record<string, unknown> = {}) {
  if (!lead.phone) throw new Error('Lead has no phone number');
  const cfg = await waConfig();
  const to = toIntl(lead.phone, cfg.countryCode);
  const ctx = { ...lead, ownerName: lead.owner?.name ?? '' };
  let payload: Record<string, unknown>;
  let preview: string;
  if ('text' in msg) {
    preview = renderTemplate(msg.text, ctx);
    payload = { messaging_product: 'whatsapp', to, type: 'text', text: { body: preview, preview_url: true } };
  } else {
    const params = (msg.template.params ?? []).map((p) => renderTemplate(p, ctx));
    preview = `[Template: ${msg.template.name}]${params.length ? ' ' + params.join(' | ') : ''}`;
    payload = {
      messaging_product: 'whatsapp', to, type: 'template',
      template: { name: msg.template.name, language: { code: msg.template.language || 'en' }, ...(params.length ? { components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] } : {}) },
    };
  }
  const meta: Record<string, unknown> = { direction: 'outbound', to, ...extraMeta };
  if (!cfg.configured) {
    meta.status = 'simulated';
  } else {
    try {
      const res = await fetch(`${GRAPH}/${cfg.phoneNumberId}/messages`, {
        method: 'POST', headers: { Authorization: `Bearer ${cfg.accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: AbortSignal.timeout(15_000),
      });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok) { meta.status = 'failed'; meta.error = json?.error?.message ?? `HTTP ${res.status}`; meta.httpStatus = res.status; }
      else { meta.status = 'sent'; meta.waMessageId = json?.messages?.[0]?.id; }
    } catch (e) { meta.status = 'failed'; meta.error = (e as Error).message; meta.httpStatus = 0; }
  }
  const act = await logActivity({ leadId: lead.id, userId, type: 'WHATSAPP', subject: 'WhatsApp sent', body: preview, meta, externalId: (meta.waMessageId as string) ?? null });
  return act;
}

export function verifySignature(rawBody: string, header: string | undefined, appSecret: string) {
  // Without the app secret anyone could post fake inbound messages / receipts. Allowed only for local testing.
  if (!appSecret) return process.env.NODE_ENV !== 'production';
  if (!header) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return header.length === expected.length && crypto.timingSafeEqual(Buffer.from(header), Buffer.from(expected));
}

function messageText(m: any): string {
  switch (m.type) {
    case 'text': return m.text?.body ?? '';
    case 'button': return m.button?.text ?? '';
    case 'interactive': return m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? '[interactive]';
    case 'location': return `📍 ${m.location?.latitude},${m.location?.longitude}`;
    default: return `[${m.type}${m[m.type]?.caption ? `: ${m[m.type].caption}` : ''}]`;
  }
}

/** Handles the Meta webhook payload: inbound messages create/match leads; statuses update delivery state. */
export async function handleWebhook(body: any, createLead: (data: any) => Promise<{ id: string }>) {
  let processed = 0;
  for (const entry of body?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      const v = change?.value ?? {};
      const names: Record<string, string> = Object.fromEntries((v.contacts ?? []).map((c: any) => [c.wa_id, c.profile?.name]));
      for (const m of v.messages ?? []) {
        const norm = normPhone(m.from);
        let lead = norm ? await prisma.lead.findFirst({ where: { phoneNorm: norm }, orderBy: { createdAt: 'asc' } }) : null;
        if (!lead) {
          const [firstName, ...rest] = (names[m.from] || 'WhatsApp contact').split(/\s+/);
          const created = await createLead({ firstName, lastName: rest.join(' '), phone: `+${m.from}`, source: 'WhatsApp' });
          lead = await prisma.lead.findUniqueOrThrow({ where: { id: created.id } });
        }
        if (m.id && (await prisma.activity.findFirst({ where: { externalId: m.id }, select: { id: true } }))) { processed++; continue; } // Meta retries webhooks
        const text = messageText(m);
        const act = await logActivity({ leadId: lead.id, type: 'WHATSAPP', subject: 'WhatsApp received', body: text, meta: { direction: 'inbound', from: m.from, waMessageId: m.id, msgType: m.type }, externalId: m.id ?? null });
        // Opt-out / opt-in keywords (WhatsApp Business policy)
        const kw = text.trim().toUpperCase();
        if (['STOP', 'UNSUBSCRIBE', 'STOP ALL', 'OPT OUT'].includes(kw) && !lead.waOptOut) {
          await prisma.lead.update({ where: { id: lead.id }, data: { waOptOut: true } });
          await logActivity({ leadId: lead.id, type: 'SYSTEM', subject: 'Opted out of WhatsApp marketing (replied STOP)' });
        } else if (['START', 'SUBSCRIBE', 'OPT IN'].includes(kw) && lead.waOptOut) {
          await prisma.lead.update({ where: { id: lead.id }, data: { waOptOut: false } });
          await logActivity({ leadId: lead.id, type: 'SYSTEM', subject: 'Opted back in to WhatsApp (replied START)' });
        }
        await notify(lead.ownerId, { type: 'WHATSAPP', title: `WhatsApp from ${lead.firstName} ${lead.lastName}`.trim(), body: text.slice(0, 140), link: `/inbox?lead=${lead.id}` });
        emit('whatsapp.received', async () => ({ activity: { ...act, meta: JSON.parse(act.meta) }, lead: await leadPayload(lead!.id) }));
        processed++;
      }
      for (const st of v.statuses ?? []) {
        const act = (await prisma.activity.findFirst({ where: { externalId: st.id } })) ?? (await prisma.activity.findFirst({ where: { type: 'WHATSAPP', meta: { contains: st.id } } }));
        if (act) {
          const meta = JSON.parse(act.meta);
          const rank = ['sent', 'delivered', 'read'];
          if (st.status === 'failed' || rank.indexOf(st.status) > rank.indexOf(meta.status)) {
            meta.status = st.status;
            if (st.errors?.[0]) meta.error = st.errors[0].title;
            await prisma.activity.update({ where: { id: act.id }, data: { meta: JSON.stringify(meta) } });
          }
          await markWhatsAppStatus(st.id, st.status, st.errors?.[0]?.title);
        }
        processed++;
      }
    }
  }
  return processed;
}

/** Lists approved message templates from Meta (requires Business Account ID). */
export async function listTemplates() {
  const cfg = await waConfig();
  if (!cfg.configured || !cfg.businessAccountId) return [];
  const res = await fetch(`${GRAPH}/${cfg.businessAccountId}/message_templates?limit=100&status=APPROVED`, { headers: { Authorization: `Bearer ${cfg.accessToken}` } });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error?.message ?? `HTTP ${res.status}`);
  return (json.data ?? []).map((t: any) => ({ name: t.name, language: t.language, category: t.category, body: t.components?.find((c: any) => c.type === 'BODY')?.text ?? '' }));
}
