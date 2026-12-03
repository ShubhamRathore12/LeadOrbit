// Security configuration in one place: secrets, CORS policy, rate limits, outbound-network (SSRF) guard.
import dns from 'node:dns/promises';
import net from 'node:net';
import crypto from 'node:crypto';
import type { FastifyRequest } from 'fastify';

export const isProd = process.env.NODE_ENV === 'production';
const DEV_JWT = 'dev-secret-change-me';

/** Refuses to boot a production server with secrets anyone can read from GitHub. */
export function assertSecureConfig(log: (m: string) => void = console.warn) {
  const problems: string[] = [];
  const jwt = process.env.JWT_SECRET ?? '';
  if (jwt.length < 32 || jwt === DEV_JWT || /change-?me|example|secret123|placeholder/i.test(jwt)) problems.push('JWT_SECRET must be set to a random string of at least 32 characters (e.g. `openssl rand -hex 32`)');
  if (process.env.ENCRYPTION_KEY && process.env.ENCRYPTION_KEY.length < 32) problems.push('ENCRYPTION_KEY must be at least 32 characters');
  if (isProd && !process.env.RAZORPAY_KEY_ID && process.env.BILLING_DEMO !== 'false') problems.push('Set RAZORPAY_* keys, or BILLING_DEMO="false" — otherwise anyone can activate paid plans without paying');
  if (!process.env.APP_URL && !process.env.WEB_ORIGIN) problems.push('APP_URL must be set (the web app origin, used for CORS and links)');
  if (!problems.length) return;
  if (isProd) {
    for (const p of problems) console.error(`[security] ${p}`);
    console.error('[security] refusing to start in production with insecure configuration');
    process.exit(1);
  }
  log(`[security] dev mode: ${problems.length} setting(s) would block a production start — ${problems[0]}`);
}

export const jwtSecret = () => process.env.JWT_SECRET || DEV_JWT;

// ---------------------------------------------------------------------------
// CORS: the logged-in app only from our own web origin(s); public endpoints (embedded forms, lead capture,
// tracking, unsubscribe, provider webhooks) from anywhere, without credentials.
// ---------------------------------------------------------------------------
const allowedOrigins = () => new Set(
  [process.env.APP_URL, process.env.WEB_ORIGIN, ...(process.env.CORS_ORIGINS ?? '').split(','), ...(isProd ? [] : ['http://localhost:5180', 'http://127.0.0.1:5180'])]
    .map((o) => o?.trim().replace(/\/$/, '')).filter(Boolean) as string[],
);
export function corsDelegator(req: FastifyRequest, cb: (err: Error | null, opts: Record<string, unknown>) => void) {
  const url = req.url ?? '';
  if (url.startsWith('/api/public/') || url === '/api/health') return cb(null, { origin: '*', credentials: false });
  const origin = String(req.headers.origin ?? '').replace(/\/$/, '');
  cb(null, { origin: origin && allowedOrigins().has(origin) ? origin : false, credentials: true, maxAge: 600 });
}

// ---------------------------------------------------------------------------
// Rate limits (per client IP; set TRUST_PROXY=true behind a load balancer so the real IP is used)
// ---------------------------------------------------------------------------
/**
 * Global limit: per signed-in session (so a whole office behind one NAT IP isn't throttled together), per IP otherwise.
 * Signed provider callbacks (WhatsApp, Razorpay, Twilio, Exotel) and open-tracking pixels are exempt: they arrive in
 * bursts from a few provider IPs (e.g. Gmail's image proxy) and are verified or harmless.
 */
/** `sub` of an HS256 JWT whose signature checks out (expiry not needed for picking a rate-limit bucket). */
function signedJwtSubject(header: string): string | null {
  const m = header.match(/^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/);
  if (!m) return null;
  const expected = crypto.createHmac('sha256', jwtSecret()).update(`${m[1]}.${m[2]}`).digest();
  const given = Buffer.from(m[3], 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try { return String(JSON.parse(Buffer.from(m[2], 'base64url').toString()).sub ?? '') || null; } catch { return null; }
}

const EXEMPT =/^\/api\/(health$|public\/(t\/|whatsapp\/webhook|billing\/|twilio\/|exotel\/))/;
export const globalRateLimit = {
  timeWindow: '1 minute',
  max: (_req: FastifyRequest, key: string) => (key.startsWith('s:') ? Number(process.env.RATE_LIMIT_PER_USER_MIN) || 1200 : Number(process.env.RATE_LIMIT_PER_IP_MIN) || 300),
  keyGenerator: (req: FastifyRequest) => {
    const user = signedJwtSubject(String(req.headers.authorization ?? ''));
    return user ? `s:${user}` : `ip:${req.ip}`; // forged/random tokens fall back to the IP bucket
  },
  allowList: (req: FastifyRequest) => EXEMPT.test(req.url.split('?')[0]),
};

export const RATE = {
  login: { max: 10, timeWindow: '1 minute' },          // brute-force / credential stuffing
  signup: { max: 5, timeWindow: '1 hour' },            // workspace spam
  password: { max: 10, timeWindow: '15 minutes' },
  publicForm: { max: 30, timeWindow: '1 minute' },     // form spam per IP
  publicApi: { max: 300, timeWindow: '1 minute' },
};

// ---------------------------------------------------------------------------
// SSRF guard for anything the server connects to on a user's behalf (webhooks, IMAP/SMTP hosts)
// ---------------------------------------------------------------------------
const allowPrivate = () => process.env.ALLOW_PRIVATE_NETWORK === 'true' || (!isProd && process.env.ALLOW_PRIVATE_NETWORK !== 'false');

export function isPrivateIp(ip: string) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || a >= 224 || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const v6 = ip.toLowerCase();
  // IPv4-mapped / NAT64 addresses, in dotted (::ffff:127.0.0.1) or hex (::ffff:7f00:1, as URL() normalises them) form
  const mapped = v6.match(/^(?:::ffff:|64:ff9b::)(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/);
  if (mapped) {
    if (mapped[1]) return isPrivateIp(mapped[1]);
    const hi = parseInt(mapped[2], 16), lo = parseInt(mapped[3], 16);
    return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  if (v6.startsWith('::ffff:') || v6.startsWith('64:ff9b:')) return true; // any other mapped form: refuse
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80') || v6.startsWith('ff');
}

/** Throws if host resolves to a loopback / private / link-local / metadata address (unless allowed for dev). */
export async function assertPublicHost(host: string) {
  if (allowPrivate()) return;
  const h = host.replace(/^\[|\]$/g, '');
  if (/^localhost$|\.localhost$|\.internal$|\.local$/i.test(h)) throw new Error(`${host} is a private address`);
  const ips = net.isIP(h) ? [h] : (await dns.lookup(h, { all: true }).catch(() => { throw new Error(`Can't resolve ${host}`); })).map((a) => a.address);
  if (!ips.length || ips.some(isPrivateIp)) throw new Error(`${host} points to a private network address, which isn't allowed`);
}

/** Validates a user-supplied webhook URL (scheme + destination). */
export async function assertSafeUrl(raw: string) {
  let u: URL;
  try { u = new URL(raw); } catch { throw new Error('Invalid URL'); }
  if (!['https:', 'http:'].includes(u.protocol)) throw new Error('Only http(s) URLs are allowed');
  if (isProd && u.protocol !== 'https:') throw new Error('Webhook URLs must use https');
  if (u.username || u.password) throw new Error('Put credentials in a header or secret, not in the URL');
  await assertPublicHost(u.hostname);
  return u;
}

/** fetch() to a user-supplied URL: SSRF-checked, no redirects (a redirect could point inside), with a timeout. */
export async function safeFetch(url: string, init: RequestInit & { timeoutMs?: number } = {}) {
  await assertSafeUrl(url);
  const { timeoutMs = 10_000, ...rest } = init;
  return fetch(url, { ...rest, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
}
