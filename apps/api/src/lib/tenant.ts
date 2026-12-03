// Request-scoped tenant context. Every Prisma query on a tenant model is automatically
// filtered by (and stamped with) the current orgId — see lib/prisma.ts.
import { AsyncLocalStorage } from 'node:async_hooks';

interface TenantStore { orgId: string | null }
const als = new AsyncLocalStorage<TenantStore>();

export const currentOrgId = () => als.getStore()?.orgId ?? null;

/** Starts a fresh context for a request (orgId filled in later by auth / org resolution). */
export function runRequestContext(fn: () => void) { als.run({ orgId: null }, fn); }

/** Sets the org for the rest of the current request. */
export function setOrg(orgId: string) {
  const store = als.getStore();
  if (!store) throw new Error('No tenant context — setOrg called outside a request');
  if (store.orgId && store.orgId !== orgId) throw new Error('Tenant switch inside a request is not allowed');
  store.orgId = orgId;
}

/** Runs fn scoped to an org (used by background jobs and per-org webhook processing). */
// NB: Prisma queries are lazy (they execute on .then), so we must await *inside* the context.
export function runAsOrg<T>(orgId: string, fn: () => Promise<T>): Promise<T> { return als.run({ orgId }, async () => await fn()); }

/** Runs fn with NO tenant scoping. Only for cross-org lookups (login, routing inbound webhooks, schedulers). */
export function runSystem<T>(fn: () => Promise<T>): Promise<T> { return als.run({ orgId: null }, async () => await fn()); }
