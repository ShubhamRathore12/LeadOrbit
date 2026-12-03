import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { authenticate, leadScope } from '../lib/auth.js';
import { forbidden, notFound } from '../lib/http.js';
import { logActivity } from '../services/activity.js';
import { emit, leadPayload } from '../services/events.js';
import { notify } from '../services/notify.js';

const taskBody = z.object({
  title: z.string().min(1),
  description: z.string().nullable().optional(),
  type: z.enum(['CALL', 'EMAIL', 'MEETING', 'FOLLOW_UP']).default('FOLLOW_UP'),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH']).default('MEDIUM'),
  dueAt: z.coerce.date(),
  leadId: z.string().nullable().optional(),
  assigneeId: z.string().optional(),
});

const include = { lead: { select: { id: true, firstName: true, lastName: true, company: true, phone: true } }, assignee: { select: { id: true, name: true } } } as const;

export default async function taskRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  app.get('/tasks', async (req) => {
    const q = z.object({ scope: z.enum(['mine', 'all']).default('mine'), status: z.enum(['OPEN', 'DONE', 'ALL']).default('OPEN'), bucket: z.enum(['overdue', 'today', 'upcoming', 'all']).default('all'), leadId: z.string().optional(), assigneeId: z.string().optional() }).parse(req.query);
    const where: Prisma.TaskWhereInput = {};
    if (q.leadId) where.leadId = q.leadId;
    else if (q.scope === 'mine' || req.me.role === 'AGENT') where.assigneeId = req.me.id;
    else if (q.assigneeId) where.assigneeId = q.assigneeId;
    if (q.status !== 'ALL') where.status = q.status;
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const end = new Date(start.getTime() + 86400_000);
    if (q.bucket === 'overdue') where.dueAt = { lt: start };
    if (q.bucket === 'today') where.dueAt = { gte: start, lt: end };
    if (q.bucket === 'upcoming') where.dueAt = { gte: end };
    return prisma.task.findMany({ where, include, orderBy: [{ status: 'asc' }, { dueAt: 'asc' }], take: 500 });
  });

  app.get('/tasks/summary', async (req) => {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const end = new Date(start.getTime() + 86400_000);
    const base = { assigneeId: req.me.id, status: 'OPEN' };
    const [overdue, today, upcoming] = await Promise.all([
      prisma.task.count({ where: { ...base, dueAt: { lt: start } } }),
      prisma.task.count({ where: { ...base, dueAt: { gte: start, lt: end } } }),
      prisma.task.count({ where: { ...base, dueAt: { gte: end } } }),
    ]);
    return { overdue, today, upcoming };
  });

  app.post('/tasks', async (req, reply) => {
    const body = taskBody.parse(req.body);
    const assigneeId = req.me.role === 'AGENT' ? req.me.id : body.assigneeId || req.me.id;
    if (body.leadId && !(await prisma.lead.findFirst({ where: { id: body.leadId, ...leadScope(req.me) }, select: { id: true } }))) throw notFound('Lead');
    if (assigneeId !== req.me.id && !(await prisma.user.findFirst({ where: { id: assigneeId, active: true }, select: { id: true } }))) throw notFound('User');
    const task = await prisma.task.create({ data: { ...body, assigneeId }, include });
    if (task.leadId) await logActivity({ leadId: task.leadId, userId: req.me.id, type: 'SYSTEM', subject: `Task scheduled: ${task.title}`, meta: { taskId: task.id, dueAt: task.dueAt } });
    if (assigneeId !== req.me.id) await notify(assigneeId, { type: 'TASK_ASSIGNED', title: `${req.me.name} assigned you a task`, body: task.title, link: task.leadId ? `/leads/${task.leadId}` : '/tasks' });
    emit('task.created', async () => ({ task, lead: task.leadId ? await leadPayload(task.leadId) : null }));
    reply.code(201);
    return task;
  });

  app.patch('/tasks/:id', async (req) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.task.findUnique({ where: { id } });
    if (!existing) throw notFound('Task');
    if (req.me.role === 'AGENT' && existing.assigneeId !== req.me.id) throw forbidden();
    const body = taskBody.partial().extend({ status: z.enum(['OPEN', 'DONE']).optional() }).parse(req.body);
    if (body.leadId && body.leadId !== existing.leadId && !(await prisma.lead.findFirst({ where: { id: body.leadId, ...leadScope(req.me) }, select: { id: true } }))) throw notFound('Lead');
    if (req.me.role === 'AGENT' && body.assigneeId && body.assigneeId !== req.me.id) throw forbidden(); // agents can't hand tasks to others
    const completing = body.status === 'DONE' && existing.status !== 'DONE';
    const task = await prisma.task.update({
      where: { id },
      data: { ...body, ...(body.status ? { completedAt: body.status === 'DONE' ? new Date() : null } : {}) },
      include,
    });
    if (completing && task.leadId) await logActivity({ leadId: task.leadId, userId: req.me.id, type: 'SYSTEM', subject: `Task completed: ${task.title}`, meta: { taskId: id } });
    if (completing) emit('task.completed', async () => ({ task, lead: task.leadId ? await leadPayload(task.leadId) : null }));
    if (body.dueAt) await prisma.task.update({ where: { id }, data: { reminded: false } });
    return task;
  });

  app.delete('/tasks/:id', async (req) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.task.findUnique({ where: { id } });
    if (!existing) throw notFound('Task');
    if (req.me.role === 'AGENT' && existing.assigneeId !== req.me.id) throw forbidden();
    await prisma.task.delete({ where: { id } });
    return { ok: true };
  });
}
