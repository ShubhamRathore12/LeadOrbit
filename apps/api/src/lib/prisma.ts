import { PrismaClient } from '@prisma/client';
import { currentOrgId } from './tenant.js';

const TENANT_MODELS = new Set([
  'User', 'Stage', 'Lead', 'Activity', 'Task', 'Automation', 'ScoringRule', 'EmailTemplate', 'Form',
  'Setting', 'CustomField', 'Webhook', 'WebhookDelivery', 'Notification', 'Campaign', 'SavedView', 'BillingEvent', 'Mailbox', 'Delivery',
]);
const WHERE_OPS = new Set(['findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany', 'count', 'aggregate', 'groupBy', 'update', 'updateMany', 'delete', 'deleteMany']);

export const basePrisma = new PrismaClient();

/** SQLite's LIKE ignores case; Postgres doesn't. Keep search behaving the same everywhere. */
const isPostgres = /^postgres(ql)?:\/\//.test(process.env.DATABASE_URL ?? '');
function insensitive(where: any): any {
  if (!where || typeof where !== 'object') return where;
  if (Array.isArray(where)) return where.map(insensitive);
  const out: any = {};
  for (const [k, v] of Object.entries(where)) {
    if (v && typeof v === 'object' && !(v instanceof Date) && typeof (v as any).contains === 'string' && !(v as any).mode) out[k] = { ...(v as any), mode: 'insensitive' };
    else out[k] = v && typeof v === 'object' && !(v instanceof Date) ? insensitive(v) : v;
  }
  return out;
}

/**
 * Tenant-isolating client. Inside an org context, every read/update/delete on a tenant model gets
 * `orgId = <current org>` added to its WHERE, and every create is stamped with it. Code cannot forget
 * to scope a query. Outside an org context (login, schedulers, inbound webhook routing) queries are unscoped.
 */
export const prisma = basePrisma.$extends({
  name: 'tenant-isolation',
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        const orgId = currentOrgId();
        if (isPostgres && (args as any)?.where) args = { ...(args as any), where: insensitive((args as any).where) };
        if (!TENANT_MODELS.has(model)) return query(args);
        if (!orgId) {
          // Safety net: never create tenant rows without an owner org
          const rows = operation === 'create' ? [(args as any).data] : operation === 'createMany' || operation === 'createManyAndReturn' ? [].concat((args as any).data) : operation === 'upsert' ? [(args as any).create] : [];
          if (rows.some((r: any) => !r?.orgId)) throw new Error(`[tenant] ${model}.${operation} without an org context`);
          return query(args);
        }
        const a: any = { ...(args ?? {}) };
        if (WHERE_OPS.has(operation)) a.where = { ...(a.where ?? {}), orgId };
        else if (operation === 'create') a.data = { ...a.data, orgId };
        else if (operation === 'createMany' || operation === 'createManyAndReturn') a.data = (Array.isArray(a.data) ? a.data : [a.data]).map((d: any) => ({ ...d, orgId }));
        else if (operation === 'upsert') { a.where = { ...a.where, orgId }; a.create = { ...a.create, orgId }; }
        return query(a);
      },
    },
  },
}) as unknown as PrismaClient;
