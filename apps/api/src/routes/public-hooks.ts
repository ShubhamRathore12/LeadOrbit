// Unauthenticated callbacks from external providers. Each one is routed to the right tenant
// (via WhatsApp phone-number id, signed lead ids, or per-org tokens) before any data access.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { markOpened } from '../services/delivery.js';
import { prisma } from '../lib/prisma.js';
import { HttpError } from '../lib/http.js';
import { runAsOrg, runSystem, setOrg } from '../lib/tenant.js';
import { normPhone } from '../lib/phone.js';
import { handleWebhook, verifySignature, waConfig } from '../services/whatsapp.js';
import { createLead } from '../services/leads.js';
import { logActivity, updateActivityMeta } from '../services/activity.js';
import { verifyCallSig, exotelConfig, twilioConfig } from '../services/telephony.js';
import { recomputeScore } from '../services/scoring.js';
import { publicUrl } from '../services/email.js';
import { findOrgBySetting } from '../services/settings.js';
import { notify } from '../services/notify.js';

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const xml = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

/** Verifies a signed (leadId,userId) callback and pins the request to the lead's org. */
async function pinCallOrg(req: FastifyRequest) {
  const q = req.query as Record<string, string>;
  if (!q.leadId || !q.userId || !verifyCallSig(q.leadId, q.userId, q.sig)) throw new HttpError(403, 'Bad signature');
  const lead = await runSystem(() => prisma.lead.findUnique({ where: { id: q.leadId }, select: { orgId: true } }));
  if (!lead) throw new HttpError(404, 'Lead not found');
  setOrg(lead.orgId);
  return q;
}

async function logCall(q: Record<string, string>, data: { status: string; durationSec: number; recordingUrl?: string; provider: string; callSid?: string; direction?: string }) {
  const outcome = ({ completed: 'Connected', 'no-answer': 'No answer', busy: 'Busy', failed: 'Failed', canceled: 'Cancelled' } as Record<string, string>)[data.status] ?? data.status;
  await logActivity({
    leadId: q.leadId, userId: q.userId, type: 'CALL', subject: `${data.direction === 'inbound' ? 'Inbound' : 'Outbound'} call · ${outcome}`,
    meta: { direction: data.direction ?? 'outbound', outcome, durationMin: Math.round(data.durationSec / 6) / 10, recordingUrl: data.recordingUrl, provider: data.provider, callSid: data.callSid },
  });
  await recomputeScore(q.leadId);
}

export default async function publicHookRoutes(app: FastifyInstance) {
  // ---- WhatsApp Cloud API webhook ----
  app.get('/public/whatsapp/webhook', async (req, reply) => {
    const q = req.query as Record<string, string>;
    const orgId = q['hub.mode'] === 'subscribe' ? await findOrgBySetting('waVerifyToken', q['hub.verify_token']) : null;
    if (!orgId) throw new HttpError(403, 'Verification failed');
    return reply.type('text/plain').send(q['hub.challenge']);
  });
  app.post('/public/whatsapp/webhook', async (req) => {
    const body: any = req.body ?? {};
    let processed = 0;
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const orgId = await findOrgBySetting('waPhoneNumberId', change?.value?.metadata?.phone_number_id);
        if (!orgId) continue; // unknown number — ignore (Meta expects 200)
        await runAsOrg(orgId, async () => {
          const { appSecret } = await waConfig();
          if (!verifySignature((req as any).rawBody ?? '', req.headers['x-hub-signature-256'] as string | undefined, appSecret)) throw new HttpError(401, 'Bad signature');
          processed += await handleWebhook({ entry: [{ changes: [change] }] }, (data) => createLead(data, null));
        });
      }
    }
    return { ok: true, processed };
  });

  // ---- Twilio click-to-call ----
  app.post('/public/twilio/connect', async (req, reply) => {
    const q = await pinCallOrg(req);
    const { from } = await twilioConfig();
    const action = `${publicUrl()}/api/public/twilio/complete?${new URLSearchParams({ leadId: q.leadId, userId: q.userId, sig: q.sig })}`;
    reply.type('text/xml');
    return `<?xml version="1.0" encoding="UTF-8"?><Response><Say>Connecting your call.</Say><Dial callerId="${xml(from)}" record="record-from-answer-dual" action="${xml(action)}"><Number>${xml(q.to)}</Number></Dial></Response>`;
  });
  app.post('/public/twilio/complete', async (req, reply) => {
    const q = await pinCallOrg(req);
    const b = (req.body ?? {}) as Record<string, string>;
    await logCall(q, { status: b.DialCallStatus ?? 'unknown', durationSec: Number(b.DialCallDuration) || 0, recordingUrl: b.RecordingUrl ? `${b.RecordingUrl}.mp3` : undefined, provider: 'twilio', callSid: b.DialCallSid });
    reply.type('text/xml');
    return '<?xml version="1.0" encoding="UTF-8"?><Response/>';
  });

  // ---- Exotel ----
  app.post('/public/exotel/status', async (req) => {
    const q = await pinCallOrg(req);
    const b = (req.body ?? {}) as Record<string, any>;
    const leg = Array.isArray(b.Legs) ? b.Legs[1] ?? b.Legs[0] : undefined;
    await logCall(q, { status: String(b.Status ?? leg?.Status ?? 'unknown').toLowerCase(), durationSec: Number(b.ConversationDuration ?? leg?.OnCallDuration ?? b.Duration) || 0, recordingUrl: b.RecordingUrl || undefined, provider: 'exotel', callSid: b.CallSid });
    return { ok: true };
  });
  // Exotel "Passthru" applet for incoming calls: logs the call and creates the lead if unknown.
  app.get('/public/exotel/incoming/:token', async (req) => {
    const orgId = await findOrgBySetting('exotelInboundToken', (req.params as any).token);
    if (!orgId) throw new HttpError(404, 'Unknown token');
    setOrg(orgId);
    const q = req.query as Record<string, string>;
    const from = q.CallFrom || q.From;
    if (!from) return { ok: true };
    let lead = await prisma.lead.findFirst({ where: { phoneNorm: normPhone(from) } });
    if (!lead) lead = await createLead({ firstName: 'Caller', lastName: from.slice(-4), phone: from, source: 'Phone call' }, null);
    await logActivity({ leadId: lead.id, type: 'CALL', subject: 'Inbound call', meta: { direction: 'inbound', provider: 'exotel', callSid: q.CallSid, to: q.CallTo, recordingUrl: q.RecordingUrl } });
    await notify(lead.ownerId, { type: 'CALL', title: `Incoming call from ${lead.firstName} ${lead.lastName}`.trim(), body: from, link: `/leads/${lead.id}` });
    await recomputeScore(lead.id);
    return { ok: true };
  });

  // ---- Email open tracking pixel ----
  app.get('/public/t/o/:file', async (req, reply) => {
    const id = (req.params as any).file.replace(/\.gif$/, '');
    try {
      const a = await runSystem(() => prisma.activity.findUnique({ where: { id } }));
      if (a && a.type === 'EMAIL') {
        await runAsOrg(a.orgId, async () => {
          const meta = JSON.parse(a.meta);
          if (!meta.openedAt) {
            await updateActivityMeta(id, { openedAt: new Date().toISOString() });
            if (meta.campaignId && !(await markOpened(id))) await prisma.campaign.update({ where: { id: meta.campaignId }, data: { openCount: { increment: 1 } } }).catch(() => {});
          }
        });
      }
    } catch { /* never fail a pixel */ }
    reply.header('Cache-Control', 'no-store').type('image/gif');
    return GIF;
  });
}
