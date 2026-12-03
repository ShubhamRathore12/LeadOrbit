// Connected mailboxes, OAuth, unsubscribe, and the unified (email + WhatsApp) inbox.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { runAsOrg, runSystem } from '../lib/tenant.js';
import { authenticate, leadScope, type AuthUser } from '../lib/auth.js';
import { HttpError, notFound, parseJson } from '../lib/http.js';
import { encrypt, verifySig } from '../lib/crypto.js';
import { logActivity } from '../services/activity.js';
import { detectSettings, publicMailbox, syncMailbox, testConnection, PRESETS } from '../services/mailbox.js';
import { authorizeUrl, exchangeCode, oauthConfigured, oauthServerSettings, readState, type OAuthProvider } from '../services/oauth.js';

const appUrl = () => (process.env.APP_URL || process.env.WEB_ORIGIN || 'http://localhost:5180').replace(/\/$/, '');
const isManager = (me: AuthUser) => me.role === 'ADMIN' || me.role === 'MANAGER';

/** Mailboxes a user may see/use: their own, shared team inboxes, and (for managers) everyone's. */
const visible = (me: AuthUser): Prisma.MailboxWhereInput => (isManager(me) ? {} : { OR: [{ userId: me.id }, { shared: true }] });

async function loadOwned(me: AuthUser, id: string) {
  const mb = await prisma.mailbox.findUnique({ where: { id } });
  if (!mb) throw notFound('Mailbox');
  if (mb.userId !== me.id && me.role !== 'ADMIN') throw new HttpError(403, 'Only the owner or an admin can change this mailbox');
  return mb;
}

const page = (title: string, msg: string, action = '') => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;background:#f8fafc;color:#0f172a"><div style="max-width:420px;text-align:center;padding:32px;background:#fff;border-radius:16px;box-shadow:0 4px 24px #0001"><h2 style="margin:0 0 8px">${title}</h2><p style="color:#475569;line-height:1.5">${msg}</p>${action}</div></body>`;
const validToken = (token: string) => { const [leadId, sig] = String(token).split('.'); return !!leadId && verifySig(`unsub:${leadId}`, sig); };

export default async function mailboxRoutes(app: FastifyInstance) {
  // ---------------- Public ----------------
  // One-click unsubscribe (GET for the link in the footer, POST for RFC 8058 List-Unsubscribe-Post)
  const unsubscribe = async (token: string) => {
    const [leadId, sig] = token.split('.');
    if (!leadId || !verifySig(`unsub:${leadId}`, sig)) return false;
    const lead = await runSystem(() => prisma.lead.findUnique({ where: { id: leadId }, select: { id: true, orgId: true, emailOptOut: true } }));
    if (!lead) return false;
    if (!lead.emailOptOut) await runAsOrg(lead.orgId, async () => {
      await prisma.lead.update({ where: { id: lead.id }, data: { emailOptOut: true } });
      await logActivity({ leadId: lead.id, type: 'SYSTEM', subject: 'Unsubscribed from marketing emails', meta: { via: 'email link' } });
    });
    return true;
  };
  // GET never changes anything: mail security scanners (Outlook Safe Links, Mimecast…) open every link in an email.
  app.get('/public/u/:token', async (req, reply) => {
    reply.type('text/html').header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    if (!validToken((req.params as any).token)) return page('Link not valid', 'This unsubscribe link is invalid or has expired.');
    return page('Unsubscribe from marketing emails?', 'You’ll stop receiving campaign emails from us. Replies to personal emails still reach the team.',
      `<form method="post"><input type="hidden" name="confirm" value="1"><button style="margin-top:8px;padding:10px 20px;border:0;border-radius:10px;background:#4f46e5;color:#fff;font-size:15px;cursor:pointer">Unsubscribe</button></form>`);
  });
  // POST: the confirm button above, or RFC 8058 one-click (List-Unsubscribe-Post) from Gmail / Outlook
  app.post('/public/u/:token', async (req, reply) => {
    const ok = await unsubscribe((req.params as any).token);
    if (!String(req.headers['content-type'] ?? '').includes('form-urlencoded') || (req.body as any)?.confirm !== '1') return { ok };
    reply.type('text/html').header('Cache-Control', 'no-store');
    return ok ? page('You’re unsubscribed', 'You won’t receive marketing emails from us any more.') : page('Link not valid', 'This unsubscribe link is invalid or has expired.');
  });

  // OAuth callback from Google / Microsoft
  app.get('/public/oauth/:provider/callback', async (req, reply) => {
    const provider = (req.params as any).provider as OAuthProvider;
    const q = req.query as Record<string, string>;
    const back = (status: string) => reply.redirect(`${appUrl()}/settings?tab=email&${status}`);
    if (!['google', 'microsoft'].includes(provider)) return back('error=Unknown%20provider');
    if (q.error) return back(`error=${encodeURIComponent(q.error_description || q.error)}`);
    const state = readState(q.state);
    if (!state) return back('error=The%20sign-in%20link%20expired.%20Please%20try%20again.');
    try {
      const t = await exchangeCode(provider, q.code);
      if (!t.refreshToken) throw new Error('No refresh token returned. Remove LeadOrbit from your account’s connected apps and try again.');
      const mb = await runAsOrg(state.orgId, async () => {
        const data = { userId: state.userId, provider, displayName: t.name, ...oauthServerSettings(provider), username: t.email, secret: encrypt(t.refreshToken), accessToken: encrypt(t.accessToken), tokenExpiresAt: t.expiresAt, status: 'active', lastError: null, shared: !!state.shared };
        const existing = await prisma.mailbox.findFirst({ where: { email: t.email } });
        return existing ? prisma.mailbox.update({ where: { id: existing.id }, data }) : prisma.mailbox.create({ data: { email: t.email, ...data } });
      });
      void runAsOrg(state.orgId, () => syncMailbox(mb.id)).catch(() => {});
      return back(`connected=${encodeURIComponent(t.email)}`);
    } catch (e) {
      return back(`error=${encodeURIComponent((e as Error).message)}`);
    }
  });

  // ---------------- Authenticated ----------------
  app.register(async (priv) => {
    priv.addHook('preHandler', authenticate);

    priv.get('/mailboxes', async (req) => {
      const rows = await prisma.mailbox.findMany({ where: visible(req.me), orderBy: { createdAt: 'asc' }, include: { user: { select: { id: true, name: true } } } });
      return {
        mailboxes: rows.map((m) => ({ ...publicMailbox(m), mine: m.userId === req.me.id })),
        oauth: { google: oauthConfigured('google'), microsoft: oauthConfigured('microsoft') },
        presets: Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, v.label])),
      };
    });

    priv.get('/mailboxes/detect', async (req) => {
      const { email } = z.object({ email: z.string().email() }).parse(req.query);
      return detectSettings(email);
    });

    const serverSchema = {
      imapHost: z.string().min(3), imapPort: z.coerce.number().int().min(1).max(65535), imapSecure: z.boolean(),
      smtpHost: z.string().min(3), smtpPort: z.coerce.number().int().min(1).max(65535), smtpSecure: z.boolean(),
    };
    priv.post('/mailboxes', async (req) => {
      const b = z.object({
        email: z.string().email(), password: z.string().min(1), username: z.string().optional(), displayName: z.string().max(80).optional(),
        shared: z.boolean().optional(), createLeads: z.boolean().optional(), ...serverSchema,
      }).parse(req.body);
      if (b.shared && !isManager(req.me)) throw new HttpError(403, 'Only managers and admins can add a shared team inbox');
      const email = b.email.toLowerCase().trim();
      if (await prisma.mailbox.findFirst({ where: { email } })) throw new HttpError(409, `${email} is already connected in this workspace`);
      const user = b.username?.trim() || email;
      try { await testConnection(b, { user, pass: b.password }); } catch (e) { throw new HttpError(400, (e as Error).message); }
      const mb = await prisma.mailbox.create({
        data: {
          userId: req.me.id, email, provider: 'imap', username: user, secret: encrypt(b.password), displayName: b.displayName ?? '',
          shared: !!b.shared, createLeads: b.createLeads ?? true,
          imapHost: b.imapHost, imapPort: b.imapPort, imapSecure: b.imapSecure, smtpHost: b.smtpHost, smtpPort: b.smtpPort, smtpSecure: b.smtpSecure,
        },
      });
      void runAsOrg(req.me.orgId, () => syncMailbox(mb.id)).catch(() => {}); // first sync in the background
      return publicMailbox(mb);
    });

    priv.patch('/mailboxes/:id', async (req) => {
      const mb = await loadOwned(req.me, (req.params as any).id);
      const b = z.object({
        displayName: z.string().max(80).optional(), shared: z.boolean().optional(), createLeads: z.boolean().optional(),
        paused: z.boolean().optional(), dailyLimit: z.number().int().min(10).max(5000).optional(), password: z.string().min(1).optional(),
      }).parse(req.body);
      if (b.shared !== undefined && !isManager(req.me)) throw new HttpError(403, 'Only managers and admins can share a mailbox');
      if (b.password) {
        if (mb.provider !== 'imap') throw new HttpError(400, 'This mailbox signs in with OAuth');
        try { await testConnection(mb, { user: mb.username || mb.email, pass: b.password }); } catch (e) { throw new HttpError(400, (e as Error).message); }
      }
      const updated = await prisma.mailbox.update({
        where: { id: mb.id },
        data: {
          displayName: b.displayName, shared: b.shared, createLeads: b.createLeads, dailyLimit: b.dailyLimit,
          ...(b.password ? { secret: encrypt(b.password), status: 'active', lastError: null } : {}),
          ...(b.paused !== undefined ? { status: b.paused ? 'paused' : 'active', lastError: null } : {}),
        },
      });
      return publicMailbox(updated);
    });

    priv.delete('/mailboxes/:id', async (req) => {
      const mb = await loadOwned(req.me, (req.params as any).id);
      await prisma.mailbox.delete({ where: { id: mb.id } }); // synced emails stay on lead timelines
      return { ok: true };
    });

    priv.post('/mailboxes/:id/sync', async (req) => {
      const mb = await prisma.mailbox.findFirst({ where: { id: (req.params as any).id, ...visible(req.me) } });
      if (!mb) throw notFound('Mailbox');
      try { return await syncMailbox(mb.id); } catch (e) { throw new HttpError(400, (e as Error).message); }
    });

    priv.get('/mailboxes/oauth/:provider/start', async (req) => {
      const provider = (req.params as any).provider as OAuthProvider;
      if (!['google', 'microsoft'].includes(provider)) throw notFound('Provider');
      if (!oauthConfigured(provider)) throw new HttpError(400, `${provider === 'google' ? 'Google' : 'Microsoft'} sign-in isn't configured on this server yet. Use the email + app password option, or ask your admin to set the OAuth keys.`);
      const shared = (req.query as any).shared === 'true' && isManager(req.me);
      return { url: authorizeUrl(provider, { userId: req.me.id, orgId: req.me.orgId, shared }) };
    });

    // -------- Unified inbox: email + WhatsApp conversations, grouped by lead --------
    const channelTypes = (c?: string) => (c === 'email' ? ['EMAIL'] : c === 'whatsapp' ? ['WHATSAPP'] : ['EMAIL', 'WHATSAPP']);

    priv.get('/inbox/conversations', async (req) => {
      const q = z.object({ channel: z.enum(['all', 'email', 'whatsapp']).default('all'), q: z.string().optional(), filter: z.enum(['all', 'unanswered', 'mine']).default('all') }).parse(req.query);
      const leadWhere: Prisma.LeadWhereInput = {
        ...leadScope(req.me), ...(q.filter === 'mine' ? { ownerId: req.me.id } : {}),
        ...(q.q ? { OR: [{ firstName: { contains: q.q } }, { lastName: { contains: q.q } }, { email: { contains: q.q.toLowerCase() } }, { phone: { contains: q.q } }, { company: { contains: q.q } }] } : {}),
      };
      const acts = await prisma.activity.findMany({
        where: { type: { in: channelTypes(q.channel) }, lead: leadWhere },
        orderBy: { createdAt: 'desc' }, take: 3000,
        select: { leadId: true, type: true, subject: true, body: true, meta: true, createdAt: true, lead: { select: { id: true, firstName: true, lastName: true, email: true, phone: true, company: true, owner: { select: { name: true } } } } },
      });
      const convs = new Map<string, any>();
      for (const a of acts) {
        const meta = parseJson<any>(a.meta, {});
        const c = convs.get(a.leadId);
        if (!c) {
          convs.set(a.leadId, {
            lead: a.lead, channels: new Set([a.type]), unanswered: meta.direction === 'inbound',
            last: { channel: a.type, subject: a.subject, body: (a.body ?? '').slice(0, 160), direction: meta.direction, status: meta.status, createdAt: a.createdAt },
            lastInboundWhatsAppAt: a.type === 'WHATSAPP' && meta.direction === 'inbound' ? a.createdAt : null,
          });
        } else {
          c.channels.add(a.type);
          if (!c.lastInboundWhatsAppAt && a.type === 'WHATSAPP' && meta.direction === 'inbound') c.lastInboundWhatsAppAt = a.createdAt;
        }
      }
      let list = [...convs.values()].map((c) => ({ ...c, channels: [...c.channels] }));
      if (q.filter === 'unanswered') list = list.filter((c) => c.unanswered);
      return { conversations: list.slice(0, 300), unanswered: [...convs.values()].filter((c) => c.unanswered).length };
    });

    priv.get('/inbox/conversations/:leadId', async (req) => {
      const { leadId } = req.params as { leadId: string };
      const lead = await prisma.lead.findFirst({ where: { id: leadId, ...leadScope(req.me) }, include: { owner: { select: { id: true, name: true } }, stage: true } });
      if (!lead) throw notFound('Conversation');
      const msgs = await prisma.activity.findMany({ where: { leadId, type: { in: ['EMAIL', 'WHATSAPP'] } }, orderBy: { createdAt: 'asc' }, take: 500, include: { user: { select: { name: true } } } });
      return { lead, messages: msgs.map((m) => ({ ...m, meta: parseJson(m.meta, {}) })) };
    });

    // Opt-out management from the lead page
    priv.patch('/leads/:id/consent', async (req) => {
      const { id } = req.params as { id: string };
      const b = z.object({ emailOptOut: z.boolean().optional(), waOptOut: z.boolean().optional() }).parse(req.body);
      const lead = await prisma.lead.findFirst({ where: { id, ...leadScope(req.me) } });
      if (!lead) throw notFound('Lead');
      const updated = await prisma.lead.update({ where: { id }, data: b });
      const changes = Object.entries(b).map(([k, v]) => `${k === 'emailOptOut' ? 'Email' : 'WhatsApp'}: ${v ? 'opted out' : 'opted in'}`).join(', ');
      await logActivity({ leadId: id, userId: req.me.id, type: 'SYSTEM', subject: `Consent updated · ${changes}` });
      return { emailOptOut: updated.emailOptOut, waOptOut: updated.waOptOut };
    });
  });
}
