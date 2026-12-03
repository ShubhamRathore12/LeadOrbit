import { prisma } from '../lib/prisma.js';
import { currentOrgId, runSystem } from '../lib/tenant.js';
import { HttpError } from '../lib/http.js';
import { hasFeature, planOf, type Feature } from '../lib/plans.js';

export async function usage() {
  const [users, leads] = await Promise.all([prisma.user.count({ where: { active: true } }), prisma.lead.count()]);
  return { users, leads };
}

/** Throws 402 when the org's plan limit would be exceeded. */
export async function assertWithinLimit(kind: 'users' | 'leads') {
  const orgId = currentOrgId();
  if (!orgId) return;
  const org = await runSystem(() => prisma.organization.findUnique({ where: { id: orgId } }));
  if (!org) return;
  const plan = planOf(org);
  const count = kind === 'users' ? await prisma.user.count({ where: { active: true } }) : await prisma.lead.count();
  if (count >= plan[kind]) throw new HttpError(402, `Your ${plan.name} plan includes ${plan[kind].toLocaleString()} ${kind}. Upgrade to add more.`, { code: 'LIMIT_REACHED', kind });
}

/** Whether the org in the current tenant context may use a feature right now (plan + subscription state). */
export async function orgHas(f: Feature) {
  const id = currentOrgId();
  if (!id) return false;
  const org = await prisma.organization.findUnique({ where: { id } });
  return !!org && hasFeature(org, f);
}
