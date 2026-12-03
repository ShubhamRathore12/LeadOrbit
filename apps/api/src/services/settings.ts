import { prisma } from '../lib/prisma.js';
import { currentOrgId, runSystem } from '../lib/tenant.js';

export const DEFAULT_SETTINGS: Record<string, string> = {
  companyName: 'LeadOrbit',
  autoAssign: 'true',
  currency: 'INR',
  rrCursor: '0',
  slaEnabled: 'true',
  slaFirstResponseMinutes: '30',
  slaEscalation: 'notify', // notify | reassign
  slaBusinessHours: 'false',
  slaDayStart: '9',
  slaDayEnd: '19',
  slaWorkDays: '1,2,3,4,5,6', // Mon–Sat (0 = Sunday)
  telephonyProvider: '', // '' | twilio | exotel
};

function org() {
  const id = currentOrgId();
  if (!id) throw new Error('Settings accessed without an org context');
  return id;
}

export async function getSetting(key: string): Promise<string> {
  const row = await prisma.setting.findFirst({ where: { key } });
  return row?.value ?? DEFAULT_SETTINGS[key] ?? '';
}
export async function setSetting(key: string, value: string) {
  const orgId = org();
  await prisma.setting.upsert({ where: { orgId_key: { orgId, key } }, update: { value }, create: { orgId, key, value } });
}
export async function getAllSettings() {
  const rows = await prisma.setting.findMany();
  return { ...DEFAULT_SETTINGS, ...Object.fromEntries(rows.map((r) => [r.key, r.value])) } as Record<string, string>;
}

/** Cross-org lookup: which org owns this setting value (API key, WhatsApp number, verify token…). */
export function findOrgBySetting(key: string, value: string): Promise<string | null> {
  if (!value) return Promise.resolve(null);
  return runSystem(async () => (await prisma.setting.findFirst({ where: { key, value } }))?.orgId ?? null);
}
