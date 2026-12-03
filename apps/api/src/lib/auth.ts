import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Organization } from '@prisma/client';
import { prisma } from './prisma.js';
import { forbidden, HttpError } from './http.js';
import { setOrg } from './tenant.js';
import { cheapestPlanWith, FEATURE_LABEL, hasFeature, orgAccess, type Feature } from './plans.js';

export type Role = 'ADMIN' | 'MANAGER' | 'AGENT';
export interface AuthUser { id: string; role: Role; name: string; email: string; orgId: string; platformAdmin: boolean }

declare module '@fastify/jwt' {
  interface FastifyJWT { payload: { sub: string }; user: { sub: string } }
}
declare module 'fastify' {
  interface FastifyRequest { me: AuthUser; org: Organization }
}

// No default in production: an unset list must never make a guessable address a super-admin.
export const isPlatformAdmin = (email: string) => (process.env.PLATFORM_ADMINS ?? (process.env.NODE_ENV === 'production' ? '' : 'admin@leadorbit.io')).split(',').filter(Boolean).map((e) => e.trim().toLowerCase()).includes(email.toLowerCase());

/** Paths an org with a lapsed subscription can still write to (so they can pay / log in). */
const ALWAYS_ALLOWED = [/^\/api\/auth\//, /^\/api\/billing\//, /^\/api\/me\//, /^\/api\/notifications/, /^\/api\/platform\//];

export async function authenticate(req: FastifyRequest, _reply: FastifyReply) {
  try { await req.jwtVerify(); } catch { throw new HttpError(401, 'Not authenticated'); }
  // Looked up before the org is known (unscoped), then the request is pinned to the user's org
  const user = await prisma.user.findUnique({ where: { id: req.user.sub } });
  if (!user || !user.active) throw new HttpError(401, 'Account disabled or missing');
  // Password changed / reset since this token was issued → it's revoked
  const iat = (req.user as { iat?: number }).iat;
  if (user.passwordChangedAt && (!iat || iat * 1000 < user.passwordChangedAt.getTime() - 1000)) throw new HttpError(401, 'Session expired — please sign in again');
  const org = await prisma.organization.findUnique({ where: { id: user.orgId } });
  if (!org) throw new HttpError(401, 'Organization not found');
  setOrg(org.id);
  req.org = org;
  req.me = { id: user.id, role: user.role as Role, name: user.name, email: user.email, orgId: org.id, platformAdmin: isPlatformAdmin(user.email) };
  const access = orgAccess(org);
  if (!access.active && req.method !== 'GET' && !ALWAYS_ALLOWED.some((r) => r.test(req.url))) {
    throw new HttpError(402, `${access.reason}. Your workspace is read-only until you choose a plan.`, { code: 'SUBSCRIPTION_INACTIVE' });
  }
}

export function requireRole(...roles: Role[]) {
  return async (req: FastifyRequest) => { if (!roles.includes(req.me.role)) throw forbidden(); };
}

export function assertFeature(org: Organization, f: Feature) {
  if (!hasFeature(org, f)) {
    const p = cheapestPlanWith(f);
    throw new HttpError(402, `${FEATURE_LABEL[f]} is available on the ${p.name} plan and above.`, { code: 'UPGRADE_REQUIRED', feature: f, plan: p.id });
  }
}
export function requireFeature(f: Feature) {
  return async (req: FastifyRequest) => assertFeature(req.org, f);
}

/** Agents only see their own leads; managers/admins see everything (within their org). */
export function leadScope(me: AuthUser) {
  return me.role === 'AGENT' ? { ownerId: me.id } : {};
}
