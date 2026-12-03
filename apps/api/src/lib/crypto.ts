// AES-256-GCM for secrets at rest (mailbox passwords, OAuth tokens).
// Key: ENCRYPTION_KEY (any string; hashed to 32 bytes). Falls back to JWT_SECRET so dev works out of the box.
import crypto from 'node:crypto';

const key = () => crypto.createHash('sha256').update(process.env.ENCRYPTION_KEY || process.env.JWT_SECRET || 'leadorbit-dev-key').digest();

export function encrypt(plain: string): string {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

export function decrypt(token: string): string {
  if (!token) return '';
  const [v, iv, tag, data] = token.split(':');
  if (v !== 'v1') throw new Error('Unknown secret format');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

/** Short HMAC signature for public links (unsubscribe, OAuth state). */
export const sign = (value: string) => crypto.createHmac('sha256', key()).update(value).digest('base64url').slice(0, 22);
export const verifySig = (value: string, sig: string) => { const a = Buffer.from(sign(value)), b = Buffer.from(sig || ''); return a.length === b.length && crypto.timingSafeEqual(a, b); };
