// "Sign in with Google / Microsoft" for mailboxes. Tokens are used for IMAP + SMTP via XOAUTH2,
// so one sync engine serves Gmail, Microsoft 365 and any IMAP server.
import { publicUrl } from './email.js';
import { sign, verifySig } from '../lib/crypto.js';

export type OAuthProvider = 'google' | 'microsoft';

const CFG = {
  google: {
    id: () => process.env.GOOGLE_CLIENT_ID, secret: () => process.env.GOOGLE_CLIENT_SECRET,
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile https://mail.google.com/',
    extra: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
    imap: { imapHost: 'imap.gmail.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.gmail.com', smtpPort: 465, smtpSecure: true },
  },
  microsoft: {
    id: () => process.env.MICROSOFT_CLIENT_ID, secret: () => process.env.MICROSOFT_CLIENT_SECRET,
    authUrl: `https://login.microsoftonline.com/${process.env.MICROSOFT_TENANT || 'common'}/oauth2/v2.0/authorize`,
    tokenUrl: `https://login.microsoftonline.com/${process.env.MICROSOFT_TENANT || 'common'}/oauth2/v2.0/token`,
    scope: 'openid email profile offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send',
    extra: { prompt: 'select_account' },
    imap: { imapHost: 'outlook.office365.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.office365.com', smtpPort: 587, smtpSecure: false },
  },
} as const;

export const oauthConfigured = (p: OAuthProvider) => !!(CFG[p].id() && CFG[p].secret());
export const oauthServerSettings = (p: OAuthProvider) => CFG[p].imap;
const redirectUri = (p: OAuthProvider) => `${publicUrl()}/api/public/oauth/${p}/callback`;

/** State carries who is connecting; it's HMAC-signed and expires after 15 minutes. */
export function authorizeUrl(p: OAuthProvider, state: { userId: string; orgId: string; shared?: boolean }) {
  const payload = Buffer.from(JSON.stringify({ ...state, t: Date.now() })).toString('base64url');
  const params = new URLSearchParams({
    client_id: CFG[p].id()!, redirect_uri: redirectUri(p), response_type: 'code', scope: CFG[p].scope,
    state: `${payload}.${sign(payload)}`, ...CFG[p].extra,
  });
  return `${CFG[p].authUrl}?${params}`;
}

export function readState(raw: string): { userId: string; orgId: string; shared?: boolean } | null {
  const [payload, sig] = (raw || '').split('.');
  if (!payload || !verifySig(payload, sig)) return null;
  const s = JSON.parse(Buffer.from(payload, 'base64url').toString());
  return Date.now() - s.t < 15 * 60_000 ? s : null;
}

interface TokenSet { access_token: string; refresh_token?: string; expires_in: number; id_token?: string }

async function tokenRequest(p: OAuthProvider, body: Record<string, string>): Promise<TokenSet> {
  const res = await fetch(CFG[p].tokenUrl, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: CFG[p].id()!, client_secret: CFG[p].secret()!, ...body }),
  });
  const json = (await res.json()) as any;
  if (!res.ok) throw new Error(json.error_description || json.error || `Token request failed (${res.status})`);
  return json;
}

export async function exchangeCode(p: OAuthProvider, code: string) {
  const t = await tokenRequest(p, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(p) });
  const claims = t.id_token ? JSON.parse(Buffer.from(t.id_token.split('.')[1], 'base64url').toString()) : {};
  const email = String(claims.email || claims.preferred_username || '').toLowerCase();
  if (!email) throw new Error('The provider did not return an email address');
  return { email, name: String(claims.name || ''), accessToken: t.access_token, refreshToken: t.refresh_token ?? '', expiresAt: new Date(Date.now() + (t.expires_in - 60) * 1000) };
}

export async function refreshAccessToken(p: OAuthProvider, refreshToken: string) {
  const t = await tokenRequest(p, { grant_type: 'refresh_token', refresh_token: refreshToken, ...(p === 'microsoft' ? { scope: CFG[p].scope } : {}) });
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: new Date(Date.now() + (t.expires_in - 60) * 1000) };
}
