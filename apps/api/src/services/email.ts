import nodemailer from 'nodemailer';
import type { Lead } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { logActivity, updateActivityMeta } from './activity.js';
import { parseJson } from '../lib/http.js';
import { sign } from '../lib/crypto.js';
import { classifyMailError, MailError, newMessageId, resolveMailbox, sendViaMailbox } from './mailbox.js';

// Workspace-wide fallback SMTP (used when the sender has no connected mailbox)
const transporter = process.env.SMTP_HOST
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    })
  : null;

export const publicUrl = () => (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 4000}`).replace(/\/$/, '');

export function renderTemplate(text: string, lead: Partial<Lead> & { ownerName?: string }) {
  const custom = parseJson<Record<string, unknown>>((lead as any).custom, {});
  return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => {
    const v = key.startsWith('custom.') ? custom[key.slice(7)] : (lead as Record<string, unknown>)[key];
    return v === null || v === undefined ? '' : String(v);
  });
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export const unsubscribeUrl = (leadId: string) => `${publicUrl()}/api/public/u/${leadId}.${sign(`unsub:${leadId}`)}`;

export interface SendOptions {
  mailboxId?: string | null;        // send from this connected mailbox
  replyToActivityId?: string | null; // thread this as a reply
  bulk?: boolean;                    // campaign mail: unsubscribe link + List-Unsubscribe headers
}

export async function sendEmailToLead(lead: Lead & { owner?: { name: string } | null }, subject: string, body: string, userId: string | null, extraMeta: Record<string, unknown> = {}, opts: SendOptions = {}) {
  if (!lead.email) throw new Error('Lead has no email address');
  if (opts.bulk && lead.emailOptOut) throw new Error('Lead unsubscribed from emails');
  const ctx = { ...lead, ownerName: lead.owner?.name ?? '' };
  let s = renderTemplate(subject, ctx);
  const b = renderTemplate(body, ctx);

  // Threading
  const parent = opts.replyToActivityId ? await prisma.activity.findFirst({ where: { id: opts.replyToActivityId, leadId: lead.id } }) : null;
  if (parent) {
    const strip = (x: string) => x.replace(/^\s*(re|fwd?):\s*/i, '').trim();
    s = `Re: ${strip(s) || strip(parent.subject ?? '') || '(no subject)'}`;
  }

  const mailbox = await resolveMailbox({ mailboxId: opts.mailboxId, userId, ownerId: lead.ownerId });
  if (opts.mailboxId && !mailbox) throw new Error('That mailbox is paused or no longer connected');
  const fromEmail = mailbox?.email ?? (process.env.SMTP_FROM?.match(/<([^>]+)>/)?.[1] || process.env.SMTP_FROM || 'no-reply@leadorbit.app');
  const messageId = newMessageId(fromEmail);
  const threadId = parent ? parent.threadId ?? parent.externalId ?? messageId : messageId;
  const references = parent ? [...new Set([parent.threadId, parent.externalId].filter(Boolean) as string[])] : undefined;

  // Log first so the tracking pixel can reference the activity id
  const channel = mailbox ? 'mailbox' : transporter ? 'smtp' : 'simulated';
  const activity = await logActivity({
    leadId: lead.id, userId, type: 'EMAIL', subject: s, body: b,
    meta: { direction: 'outbound', to: lead.email, from: fromEmail, mailbox: mailbox?.email, simulated: channel === 'simulated', ...extraMeta },
    externalId: messageId, threadId, mailboxId: mailbox?.id ?? null,
  });
  if (channel === 'simulated') return (await updateActivityMeta(activity.id, { delivered: false }))!;

  const unsub = unsubscribeUrl(lead.id);
  const pixel = `<img src="${publicUrl()}/api/public/t/o/${activity.id}.gif" width="1" height="1" alt="" style="display:none">`;
  const footer = opts.bulk ? `<p style="margin-top:24px;font-size:12px;color:#94a3b8">Don't want these emails? <a href="${unsub}" style="color:#94a3b8">Unsubscribe</a></p>` : '';
  const quote = parent?.body ? `<br><div style="color:#64748b;border-left:2px solid #e2e8f0;padding-left:10px;margin-top:12px">${esc(parent.body).replace(/\n/g, '<br>')}</div>` : '';
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5">${esc(b).replace(/\n/g, '<br>')}${quote}${footer}</div>${pixel}`;
  const text = opts.bulk ? `${b}\n\n—\nUnsubscribe: ${unsub}` : b;
  const headers = opts.bulk ? { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : undefined;

  try {
    if (mailbox) await sendViaMailbox(mailbox, { to: lead.email, subject: s, text, html, messageId, inReplyTo: parent?.externalId ?? undefined, references, headers });
    else {
      const info = await transporter!.sendMail({ from: process.env.SMTP_FROM, to: lead.email, subject: s, text, html, messageId, inReplyTo: parent?.externalId ?? undefined, references, headers });
      if (info.rejected?.length) throw new MailError(`Recipient rejected: ${String(info.response ?? '').slice(0, 200)}`, 'PERMANENT');
    }
    return (await updateActivityMeta(activity.id, { delivered: true, sentAt: new Date().toISOString() }))!;
  } catch (e) {
    const err = classifyMailError(e, process.env.SMTP_HOST);
    return (await updateActivityMeta(activity.id, { delivered: false, error: err.message, errorKind: err.kind, smtpCode: err.smtpCode }))!;
  }
}
