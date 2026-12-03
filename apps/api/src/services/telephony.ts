// Cloud telephony: Twilio (global) or Exotel (India). Click-to-call rings the rep first, then bridges
// the lead; duration, outcome and recording are logged on the lead timeline via provider callbacks.
import { sign, verifySig } from '../lib/crypto.js';
import crypto from 'node:crypto';
import type { Lead, User } from '@prisma/client';
import { getSetting } from './settings.js';
import { publicUrl } from './email.js';
import { toIntl } from '../lib/phone.js';

export async function twilioConfig() {
  const [sid, token, from] = await Promise.all(['twilioSid', 'twilioToken', 'twilioFrom'].map(getSetting));
  return { sid, token, from, configured: !!(sid && token && from) };
}
export async function exotelConfig() {
  const [sid, apiKey, apiToken, callerId, subdomain, inboundToken] = await Promise.all(['exotelSid', 'exotelApiKey', 'exotelApiToken', 'exotelCallerId', 'exotelSubdomain', 'exotelInboundToken'].map(getSetting));
  return { sid, apiKey, apiToken, callerId, subdomain: subdomain || 'api.exotel.com', inboundToken, configured: !!(sid && apiKey && apiToken && callerId) };
}
export async function activeProvider(): Promise<'twilio' | 'exotel' | null> {
  const p = await getSetting('telephonyProvider');
  if (p === 'exotel' && (await exotelConfig()).configured) return 'exotel';
  if (p === 'twilio' && (await twilioConfig()).configured) return 'twilio';
  if (!p) { if ((await exotelConfig()).configured) return 'exotel'; if ((await twilioConfig()).configured) return 'twilio'; }
  return null;
}

export const callSig = (leadId: string, userId: string) => sign(`call:${leadId}:${userId}`);
export const verifyCallSig = (leadId: string, userId: string, sig: string) => verifySig(`call:${leadId}:${userId}`, sig);

export async function clickToCall(lead: Lead, user: User) {
  const provider = await activeProvider();
  if (!provider) return { mode: 'manual' as const };
  if (!user.phone) throw new Error('Add your phone number in Settings → General to use click-to-call');
  if (!lead.phone) throw new Error('Lead has no phone number');
  const cc = (await getSetting('waCountryCode')) || '91';
  const sig = callSig(lead.id, user.id);
  const agent = '+' + toIntl(user.phone, cc), customer = '+' + toIntl(lead.phone, cc);

  if (provider === 'exotel') {
    const cfg = await exotelConfig();
    const form = new URLSearchParams({
      From: agent, To: customer, CallerId: cfg.callerId, Record: 'true', CallType: 'trans',
      StatusCallback: `${publicUrl()}/api/public/exotel/status?${new URLSearchParams({ leadId: lead.id, userId: user.id, sig })}`,
      'StatusCallbackEvents[0]': 'terminal', StatusCallbackContentType: 'application/json',
    });
    const res = await fetch(`https://${cfg.subdomain}/v1/Accounts/${cfg.sid}/Calls/connect.json`, {
      method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(`${cfg.apiKey}:${cfg.apiToken}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: form,
    });
    const json: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.RestException?.Message ?? `Exotel error ${res.status}`);
    return { mode: 'exotel' as const, callSid: json?.Call?.Sid };
  }

  const cfg = await twilioConfig();
  const q = new URLSearchParams({ leadId: lead.id, userId: user.id, sig, to: customer });
  const form = new URLSearchParams({ To: agent, From: cfg.from, Url: `${publicUrl()}/api/public/twilio/connect?${q}` });
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${cfg.sid}/Calls.json`, {
    method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(`${cfg.sid}:${cfg.token}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: form,
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.message ?? `Twilio error ${res.status}`);
  return { mode: 'twilio' as const, callSid: json.sid };
}
