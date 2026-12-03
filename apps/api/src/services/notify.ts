import { prisma } from '../lib/prisma.js';

export async function notify(userId: string | null | undefined, n: { type: string; title: string; body?: string; link?: string }) {
  if (!userId) return;
  try { await prisma.notification.create({ data: { userId, ...n } }); } catch (e) { console.error('[notify]', e); }
}
