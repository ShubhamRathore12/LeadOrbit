// Two-way email sync. Every connected mailbox (IMAP password, Google or Microsoft OAuth) is polled:
//  - INBOX  → emails from leads land on their timeline (unknown senders can become new leads)
//  - Sent   → emails reps send from Gmail/Outlook directly also land on the timeline and stop SLA clocks
// Sending goes out through the rep's own SMTP, so replies come back to their real inbox and thread correctly.
import { assertPublicHost } from '../lib/security.js';
import dns from 'node:dns/promises';
import crypto from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import nodemailer, { type Transporter } from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import type { Mailbox } from '@prisma/client';
import { handleBounce } from './delivery.js';
import { prisma } from '../lib/prisma.js';
import { runAsOrg, runSystem } from '../lib/tenant.js';
import { decrypt, encrypt } from '../lib/crypto.js';
import { orgAccess } from '../lib/plans.js';
import { logActivity } from './activity.js';
import { createLead } from './leads.js';
import { notify } from './notify.js';
import { recomputeScore } from './scoring.js';
import { refreshAccessToken, type OAuthProvider } from './oauth.js';

// ---------------------------------------------------------------------------
// Server presets & auto-detection
// ---------------------------------------------------------------------------
interface ServerSettings { imapHost: string; imapPort: number; imapSecure: boolean; smtpHost: string; smtpPort: number; smtpSecure: boolean }
const P = (imapHost: string, smtpHost: string, smtpPort = 465): ServerSettings => ({ imapHost, imapPort: 993, imapSecure: true, smtpHost, smtpPort, smtpSecure: smtpPort === 465 });
export const PRESETS: Record<string, ServerSettings & { label: string; help?: string }> = {
  google: { ...P('imap.gmail.com', 'smtp.gmail.com'), label: 'Google Workspace / Gmail', help: 'Turn on 2-Step Verification, then create an App Password at myaccount.google.com/apppasswords and paste it here.' },
  microsoft: { ...P('outlook.office365.com', 'smtp.office365.com', 587), label: 'Microsoft 365 / Outlook', help: 'Use "Sign in with Microsoft" if your admin allows it; password sign-in needs IMAP and SMTP AUTH enabled for the mailbox.' },
  zoho: { ...P('imap.zoho.com', 'smtp.zoho.com'), label: 'Zoho Mail', help: 'Enable IMAP in Zoho Mail settings. With 2FA on, use an app-specific password.' },
  zohoIn: { ...P('imap.zoho.in', 'smtp.zoho.in'), label: 'Zoho Mail (India)', help: 'Enable IMAP in Zoho Mail settings. With 2FA on, use an app-specific password.' },
  yahoo: { ...P('imap.mail.yahoo.com', 'smtp.mail.yahoo.com'), label: 'Yahoo Mail', help: 'Generate an app password in Yahoo Account Security.' },
  icloud: { ...P('imap.mail.me.com', 'smtp.mail.me.com', 587), label: 'iCloud Mail', help: 'Use an app-specific password from appleid.apple.com.' },
  titan: { ...P('imap.titan.email', 'smtp.titan.email'), label: 'Titan Mail' },
  hostinger: { ...P('imap.hostinger.com', 'smtp.hostinger.com'), label: 'Hostinger Mail' },
  rediff: { ...P('imap.rediffmailpro.com', 'smtp.rediffmailpro.com'), label: 'Rediffmail Pro' },
};
const DOMAIN_PRESET: Record<string, string> = {
  'gmail.com': 'google', 'googlemail.com': 'google', 'outlook.com': 'microsoft', 'hotmail.com': 'microsoft', 'live.com': 'microsoft', 'msn.com': 'microsoft',
  'yahoo.com': 'yahoo', 'yahoo.co.in': 'yahoo', 'icloud.com': 'icloud', 'me.com': 'icloud', 'zoho.com': 'zoho', 'zohomail.in': 'zohoIn', 'zohomail.com': 'zoho',
};

/** Figures out IMAP/SMTP servers from the address: known domains first, then the domain's MX records. */
export async function detectSettings(email: string) {
  const domain = email.split('@')[1]?.toLowerCase().trim();
  if (!domain) throw new Error('Enter a valid email address');
  let preset = DOMAIN_PRESET[domain];
  if (!preset) {
    try {
      const mx = (await Promise.race([dns.resolveMx(domain), new Promise<never>((_, r) => setTimeout(() => r(new Error('timeout')), 4000))])).map((m) => m.exchange.toLowerCase()).join(' ');
      preset = /google|googlemail/.test(mx) ? 'google' : /outlook\.com|office365/.test(mx) ? 'microsoft' : /zoho\.in/.test(mx) ? 'zohoIn' : /zoho/.test(mx) ? 'zoho'
        : /titan/.test(mx) ? 'titan' : /hostinger/.test(mx) ? 'hostinger' : /yahoo/.test(mx) ? 'yahoo' : /rediff/.test(mx) ? 'rediff' : '';
    } catch { /* no MX / offline */ }
  }
  if (preset) { const { label, help, ...s } = PRESETS[preset]; return { preset, label, help: help ?? '', ...s }; }
  return { preset: 'custom', label: 'Your mail server', help: 'Check your email host’s documentation for IMAP/SMTP settings.', ...P(`imap.${domain}`, `smtp.${domain}`) };
}

// ---------------------------------------------------------------------------
// Auth & connections
// ---------------------------------------------------------------------------
type Auth = { user: string; pass?: string; accessToken?: string };
const tls = () => ({ rejectUnauthorized: process.env.MAIL_ALLOW_SELF_SIGNED !== 'true' });

async function authFor(mb: Mailbox): Promise<Auth> {
  if (mb.provider === 'imap') return { user: mb.username || mb.email, pass: decrypt(mb.secret) };
  if (mb.accessToken && mb.tokenExpiresAt && mb.tokenExpiresAt.getTime() > Date.now() + 60_000) return { user: mb.email, accessToken: decrypt(mb.accessToken) };
  const t = await refreshAccessToken(mb.provider as OAuthProvider, decrypt(mb.secret));
  await prisma.mailbox.update({ where: { id: mb.id }, data: { accessToken: encrypt(t.accessToken), tokenExpiresAt: t.expiresAt, ...(t.refreshToken ? { secret: encrypt(t.refreshToken) } : {}) } });
  return { user: mb.email, accessToken: t.accessToken };
}

const imapClient = (s: ServerSettings, a: Auth) => new ImapFlow({
  host: s.imapHost, port: s.imapPort, secure: s.imapSecure, tls: tls(), logger: false, emitLogs: false,
  auth: a.accessToken ? { user: a.user, accessToken: a.accessToken } : { user: a.user, pass: a.pass! },
  connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 120_000,
});
const smtpTransport = (s: ServerSettings, a: Auth, pool = false) => nodemailer.createTransport({
  host: s.smtpHost, port: s.smtpPort, secure: s.smtpSecure, tls: tls(), pool, maxConnections: 2, connectionTimeout: 20_000,
  auth: a.accessToken ? { type: 'OAuth2', user: a.user, accessToken: a.accessToken } : { user: a.user, pass: a.pass },
} as any);

/** Turns cryptic server errors into something a sales rep can act on. */
export function friendlyMailError(e: unknown, host = '') {
  const m = String((e as any)?.responseText || (e as any)?.response || (e as Error)?.message || e);
  if (/AUTHENTICATIONFAILED|Invalid credentials|authentication failed|535|Username and Password not accepted|LOGIN failed/i.test(m))
    return /gmail|google/.test(host) ? 'Login failed. Gmail needs an App Password (not your normal password) — or use “Sign in with Google”.' : 'Login failed — check the email/username and password (many providers require an app password).';
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return `Can't find the server ${host}. Check the server name.`;
  if (/ECONNREFUSED|ETIMEDOUT|timeout/i.test(m)) return `Couldn't connect to ${host}. Check the port and SSL settings, or a firewall.`;
  if (/certificate|self.signed/i.test(m)) return 'The server’s SSL certificate is not trusted.';
  return m.slice(0, 300);
}

/**
 * Send failure with a machine-readable class, so the bulk worker knows whether to retry, pause or give up.
 *  - TRANSIENT: network blips, SMTP 4xx (greylisting, rate limits) → retry with backoff
 *  - AUTH / DAILY_LIMIT: problem with the sending account → pause the campaign, don't burn the list
 *  - PERMANENT: SMTP 5xx (bad address, rejected content) → mark that recipient failed
 */
export class MailError extends Error {
  constructor(message: string, readonly kind: 'TRANSIENT' | 'AUTH' | 'DAILY_LIMIT' | 'PERMANENT', readonly smtpCode?: number) { super(message); }
}
export function classifyMailError(e: unknown, host = ''): MailError {
  if (e instanceof MailError) return e;
  const err = e as any;
  const code = Number(err?.responseCode) || undefined;
  const text = String(err?.response || err?.message || e);
  const msg = friendlyMailError(e, host);
  if (err?.code === 'EAUTH' || code === 535 || code === 534 || /AUTHENTICATIONFAILED|Invalid credentials|authentication failed/i.test(text)) return new MailError(msg, 'AUTH', code);
  if ((code && code >= 400 && code < 500) || ['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNRESET', 'EDNS', 'ECONNREFUSED', 'EAI_AGAIN'].includes(err?.code) || /ETIMEDOUT|ECONNRESET|socket hang up|timeout/i.test(text)) return new MailError(msg, 'TRANSIENT', code);
  return new MailError(msg, 'PERMANENT', code);
}

/** Verifies IMAP login + SMTP login before a mailbox is saved. */
export async function testConnection(s: ServerSettings, a: Auth) {
  for (const host of [s.imapHost, s.smtpHost]) await assertPublicHost(host).catch((e) => { throw new Error(`Mail server: ${e.message}`); });
  const client = imapClient(s, a);
  try { await client.connect(); await client.logout(); } catch (e) { throw new Error(`Incoming mail (IMAP): ${friendlyMailError(e, s.imapHost)}`); }
  const t = smtpTransport(s, a);
  try { await t.verify(); } catch (e) { throw new Error(`Outgoing mail (SMTP): ${friendlyMailError(e, s.smtpHost)}`); } finally { t.close(); }
}

// ---------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------
const addrs = (a?: AddressObject | AddressObject[]) => (Array.isArray(a) ? a : a ? [a] : []).flatMap((x) => x.value).filter((v) => v.address).map((v) => ({ address: v.address!.toLowerCase(), name: v.name || '' }));
const AUTOMATED_FROM = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notifications?|bounce|alerts?)[@+.-]/i;

function isAutomated(p: ParsedMail, from?: string) {
  const h = p.headers;
  const auto = String(h.get('auto-submitted') ?? 'no').toLowerCase();
  const prec = String(h.get('precedence') ?? '').toLowerCase();
  return auto !== 'no' || ['bulk', 'junk', 'list', 'auto_reply'].includes(prec) || h.has('list-id') || h.has('list-unsubscribe') || (!!from && AUTOMATED_FROM.test(from));
}

/** The new part of a reply, without the quoted history (for previews). */
export function replyText(text: string) {
  const lines = (text || '').replace(/\r/g, '').split('\n');
  const out: string[] = [];
  for (const l of lines) {
    if (/^On .{5,200}wrote:\s*$/i.test(l.trim()) || /^-{2,}\s*Original Message\s*-{2,}/i.test(l.trim()) || /^From: .+/.test(l.trim()) && out.length > 2) break;
    if (l.startsWith('>')) continue;
    out.push(l);
  }
  return out.join('\n').trim();
}

const refsOf = (p: ParsedMail) => (Array.isArray(p.references) ? p.references : p.references ? String(p.references).split(/\s+/) : []).filter(Boolean);

async function importMessage(mb: Mailbox, p: ParsedMail, kind: 'inbound' | 'outbound', fallbackDate: Date, own: Set<string>, quiet: boolean) {
  const from = addrs(p.from)[0];
  if (!from) return 0;
  const messageId = p.messageId || `<${crypto.createHash('sha1').update(`${from.address}|${p.subject}|${(p.date ?? fallbackDate).toISOString()}`).digest('hex')}@leadorbit.sync>`;
  if (await prisma.activity.findFirst({ where: { externalId: messageId }, select: { id: true } })) return 0;
  if (kind === 'inbound' && (await handleBounce(p))) return 0; // non-delivery report → marks the original as bounced

  const to = addrs(p.to), cc = addrs(p.cc);
  // Who is the customer in this email?
  const people = (kind === 'inbound' ? [from] : [...to, ...cc]).filter((x) => !own.has(x.address));
  if (!people.length) return 0;
  if (kind === 'inbound' && (own.has(from.address) || isAutomated(p, from.address))) return 0;

  const refs = refsOf(p);
  const parentId = typeof p.inReplyTo === 'string' ? p.inReplyTo : refs[refs.length - 1];
  const parent = parentId ? await prisma.activity.findFirst({ where: { externalId: parentId }, select: { threadId: true, externalId: true } }) : null;
  const threadId = parent?.threadId ?? refs[0] ?? parentId ?? messageId;

  const text = (p.text ?? '').slice(0, 20_000);
  const reply = replyText(text);
  const html = typeof p.html === 'string' && p.html.length <= 200_000 ? p.html : undefined;
  const at = p.date && p.date.getTime() < Date.now() + 3600_000 ? p.date : fallbackDate;
  let imported = 0;

  for (const person of people) {
    let lead = await prisma.lead.findFirst({ where: { email: person.address } });
    if (!lead && kind === 'inbound' && mb.createLeads) {
      const [first, ...rest] = (person.name || person.address.split('@')[0].replace(/[._-]+/g, ' ')).trim().split(/\s+/);
      lead = await createLead({ firstName: first ? first[0].toUpperCase() + first.slice(1) : 'Unknown', lastName: rest.join(' '), email: person.address, source: 'Email' } as any, null,
        { activityType: 'SYSTEM', activityNote: `Created from an email to ${mb.email}` });
    }
    if (!lead) continue;
    await logActivity({
      leadId: lead.id, userId: kind === 'outbound' ? mb.userId : null, type: 'EMAIL',
      subject: p.subject || '(no subject)', body: reply || text.slice(0, 4000),
      meta: {
        direction: kind, synced: true, from: from.address, fromName: from.name, to: to.map((x) => x.address), cc: cc.map((x) => x.address),
        mailbox: mb.email, html, fullText: !html && reply !== text ? text : undefined,
        attachments: p.attachments.filter((x) => x.contentDisposition !== 'inline').map((x) => ({ filename: x.filename ?? 'attachment', size: x.size, contentType: x.contentType })),
      },
      externalId: messageId, threadId, mailboxId: mb.id, createdAt: at, silent: quiet,
    });
    await recomputeScore(lead.id);
    if (kind === 'inbound' && !quiet) await notify(lead.ownerId ?? mb.userId, { type: 'EMAIL', title: `New email from ${person.name || person.address}`, body: p.subject || '', link: `/inbox?lead=${lead.id}` });
    imported++;
  }
  return imported;
}

const FIRST_SYNC_DAYS = 14, FIRST_SYNC_MAX = 300, BATCH = 25, MAX_SOURCE = 8 * 1024 * 1024;

async function syncFolder(client: ImapFlow, mb: Mailbox, path: string, kind: 'inbound' | 'outbound', own: Set<string>) {
  const lock = await client.getMailboxLock(path, { readOnly: true });
  let imported = 0;
  try {
    const box = client.mailbox as any;
    const validity = String(box.uidValidity);
    const [prevValidity, prevUid] = kind === 'inbound' ? [mb.inboxUidValidity, mb.inboxLastUid] : [mb.sentUidValidity, mb.sentLastUid];
    const firstSync = prevValidity !== validity;
    let uids: number[] = firstSync
      ? ((await client.search({ since: new Date(Date.now() - FIRST_SYNC_DAYS * 86400_000) }, { uid: true })) || []).slice(-FIRST_SYNC_MAX)
      : ((await client.search({ uid: `${prevUid + 1}:*` }, { uid: true })) || []).filter((u) => u > prevUid);
    uids = uids.sort((a, b) => a - b);
    let maxUid = firstSync ? Math.max(0, Number(box.uidNext ?? 1) - 1) : prevUid;
    for (let i = 0; i < uids.length; i += BATCH) {
      const chunk = uids.slice(i, i + BATCH);
      const sizes = new Map<number, number>();
      for await (const m of client.fetch(chunk.join(','), { uid: true, size: true }, { uid: true })) sizes.set(m.uid, m.size ?? 0);
      for (const uid of chunk) {
        const big = (sizes.get(uid) ?? 0) > MAX_SOURCE;
        const msg = await client.fetchOne(String(uid), { uid: true, internalDate: true, source: big ? { start: 0, maxLength: 512 * 1024 } : true } as any, { uid: true });
        if (msg && msg.source) {
          try {
            const parsed = await simpleParser(msg.source, { skipImageLinks: true, skipTextToHtml: true });
            imported += await importMessage(mb, parsed, kind, (msg.internalDate as Date) ?? new Date(), own, firstSync);
          } catch (e) { console.error(`[mail] ${mb.email} uid ${uid}:`, (e as Error).message); }
        }
        maxUid = Math.max(maxUid, uid);
      }
      await prisma.mailbox.update({ where: { id: mb.id }, data: kind === 'inbound' ? { inboxUidValidity: validity, inboxLastUid: maxUid } : { sentUidValidity: validity, sentLastUid: maxUid } });
    }
    await prisma.mailbox.update({ where: { id: mb.id }, data: kind === 'inbound' ? { inboxUidValidity: validity, inboxLastUid: maxUid } : { sentUidValidity: validity, sentLastUid: maxUid } });
  } finally { lock.release(); }
  return imported;
}

async function findSentFolder(client: ImapFlow) {
  const list = await client.list();
  return list.find((f) => f.specialUse === '\\Sent')?.path ?? list.find((f) => /^(\[gmail\]\/)?(sent|sent items|sent mail|sent messages)$/i.test(f.path))?.path ?? '';
}

const running = new Set<string>();

/** Syncs one mailbox (call inside its org context). */
export async function syncMailbox(id: string) {
  if (running.has(id)) return { skipped: true, imported: 0 };
  running.add(id);
  const mb = await prisma.mailbox.findUnique({ where: { id } });
  try {
    if (!mb || mb.status === 'paused') return { skipped: true, imported: 0 };
    const own = new Set((await prisma.mailbox.findMany({ select: { email: true } })).map((m) => m.email.toLowerCase()));
    const client = imapClient(mb, await authFor(mb));
    let imported = 0;
    await client.connect();
    try {
      imported += await syncFolder(client, mb, 'INBOX', 'inbound', own);
      const sent = mb.sentFolder || (await findSentFolder(client));
      if (sent) {
        if (sent !== mb.sentFolder) await prisma.mailbox.update({ where: { id }, data: { sentFolder: sent } });
        imported += await syncFolder(client, (await prisma.mailbox.findUniqueOrThrow({ where: { id } })), sent, 'outbound', own);
      }
    } finally { await client.logout().catch(() => client.close()); }
    await prisma.mailbox.update({ where: { id }, data: { status: 'active', lastError: null, lastSyncAt: new Date() } });
    return { skipped: false, imported };
  } catch (e) {
    const msg = friendlyMailError(e, mb?.imapHost);
    if (mb) await prisma.mailbox.update({ where: { id }, data: { status: 'error', lastError: msg, lastSyncAt: new Date() } });
    throw new Error(msg);
  } finally { running.delete(id); }
}

/** Scheduler entry: every active mailbox of every active workspace. Errored ones retry every 15 min. */
export async function syncAllMailboxes() {
  const boxes = await runSystem(() => prisma.mailbox.findMany({ where: { status: { not: 'paused' } }, select: { id: true, orgId: true, status: true, lastSyncAt: true } }));
  const orgs = new Map<string, boolean>();
  for (const b of boxes) {
    if (b.status === 'error' && b.lastSyncAt && Date.now() - b.lastSyncAt.getTime() < 15 * 60_000) continue;
    if (!orgs.has(b.orgId)) { const o = await runSystem(() => prisma.organization.findUnique({ where: { id: b.orgId } })); orgs.set(b.orgId, !!o && orgAccess(o).active); }
    if (!orgs.get(b.orgId)) continue;
    await runAsOrg(b.orgId, () => syncMailbox(b.id)).catch((e) => console.warn(`[mail] sync ${b.id}: ${(e as Error).message}`));
  }
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------
const transports = new Map<string, { t: Transporter; key: string; until: number }>();

/** Picks the sending mailbox: explicit → acting user's → lead owner's → a shared team mailbox. */
export async function resolveMailbox(o: { mailboxId?: string | null; userId?: string | null; ownerId?: string | null }) {
  const usable = { status: { not: 'paused' } };
  if (o.mailboxId) return prisma.mailbox.findFirst({ where: { id: o.mailboxId, ...usable } });
  for (const userId of [o.userId, o.ownerId].filter(Boolean) as string[]) {
    const m = await prisma.mailbox.findFirst({ where: { userId, ...usable }, orderBy: { createdAt: 'asc' } });
    if (m) return m;
  }
  return prisma.mailbox.findFirst({ where: { shared: true, ...usable }, orderBy: { createdAt: 'asc' } });
}

export interface OutgoingMail { to: string; subject: string; text: string; html: string; messageId: string; inReplyTo?: string; references?: string[]; headers?: Record<string, string> }

/** Sends through the mailbox's own SMTP and files a copy in its Sent folder when the provider doesn't. */
export async function sendViaMailbox(mb: Mailbox, mail: OutgoingMail) {
  const today = new Date().toISOString().slice(0, 10);
  const used = mb.sentDay === today ? mb.sentToday : 0;
  if (used >= mb.dailyLimit) throw new MailError(`Daily sending limit reached for ${mb.email} (${mb.dailyLimit}/day). This protects your domain's reputation.`, 'DAILY_LIMIT');
  let auth: Auth;
  try { auth = await authFor(mb); } catch (e) { throw new MailError(`Couldn't refresh the sign-in for ${mb.email}: ${(e as Error).message}`, 'AUTH'); }
  const owner = await prisma.user.findUnique({ where: { id: mb.userId }, select: { name: true } });
  const from = { name: mb.displayName || owner?.name || '', address: mb.email };
  const message = { from, to: mail.to, subject: mail.subject, text: mail.text, html: mail.html, messageId: mail.messageId, inReplyTo: mail.inReplyTo, references: mail.references, headers: mail.headers };
  const raw = await new MailComposer(message as any).compile().build();

  const key = `${mb.smtpHost}:${mb.smtpPort}:${auth.user}:${auth.pass ?? auth.accessToken}`;
  let entry = transports.get(mb.id);
  if (!entry || entry.key !== key || entry.until < Date.now()) { entry?.t.close(); entry = { t: smtpTransport(mb, auth, true), key, until: Date.now() + 10 * 60_000 }; transports.set(mb.id, entry); }
  try {
    await entry.t.sendMail({ envelope: { from: mb.email, to: [mail.to] }, raw });
  } catch (e) { transports.delete(mb.id); entry.t.close(); throw classifyMailError(e, mb.smtpHost); }
  await prisma.mailbox.update({ where: { id: mb.id }, data: { sentDay: today, sentToday: used + 1 } });

  // Gmail and Microsoft 365 save SMTP sends automatically; plain IMAP servers don't.
  if (mb.provider === 'imap' && !/gmail|office365|outlook/.test(mb.smtpHost)) {
    void (async () => {
      const c = imapClient(mb, auth);
      try { await c.connect(); const sent = mb.sentFolder || (await findSentFolder(c)); if (sent) await c.append(sent, raw, ['\\Seen']); } catch (e) { console.warn('[mail] append to Sent failed:', (e as Error).message); } finally { await c.logout().catch(() => {}); }
    })();
  }
  return { from: from.address };
}

export const newMessageId = (fromEmail: string) => `<${crypto.randomUUID()}@${fromEmail.split('@')[1] || 'leadorbit.app'}>`;

/** Mailbox as safe to return to the browser (no secrets). */
export function publicMailbox(m: Mailbox & { user?: { id: string; name: string } | null }) {
  const { secret, accessToken, tokenExpiresAt, inboxUidValidity, sentUidValidity, inboxLastUid, sentLastUid, ...rest } = m;
  void secret; void accessToken; void tokenExpiresAt; void inboxUidValidity; void sentUidValidity; void inboxLastUid; void sentLastUid;
  const today = new Date().toISOString().slice(0, 10);
  return { ...rest, sentToday: m.sentDay === today ? m.sentToday : 0 };
}
