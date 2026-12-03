import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { authenticate, leadScope } from '../lib/auth.js';
import { tagsToArray } from '../lib/http.js';

export default async function analyticsRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  app.get('/analytics/dashboard', async (req) => {
    const { days } = z.object({ days: z.coerce.number().min(1).max(365).default(30) }).parse(req.query);
    const scope = leadScope(req.me);
    const since = new Date(Date.now() - days * 86400_000);
    const prevSince = new Date(since.getTime() - days * 86400_000);

    const [stages, leads, users, activities, prevNew, prevWon, overdueTasks] = await Promise.all([
      prisma.stage.findMany({ orderBy: { order: 'asc' } }),
      prisma.lead.findMany({ where: scope, select: { id: true, stageId: true, source: true, value: true, score: true, ownerId: true, createdAt: true, convertedAt: true, lastActivityAt: true, firstResponseAt: true, slaDueAt: true, slaBreachedAt: true } }),
      prisma.user.findMany({ where: { active: true }, select: { id: true, name: true, role: true } }),
      prisma.activity.findMany({ where: { createdAt: { gte: since }, lead: scope, type: { in: ['CALL', 'EMAIL', 'MEETING', 'NOTE', 'WHATSAPP', 'SMS'] } }, select: { type: true, userId: true, createdAt: true } }),
      prisma.lead.count({ where: { ...scope, createdAt: { gte: prevSince, lt: since } } }),
      prisma.lead.count({ where: { ...scope, convertedAt: { gte: prevSince, lt: since } } }),
      prisma.task.count({ where: { status: 'OPEN', dueAt: { lt: new Date(new Date().setHours(0, 0, 0, 0)) }, ...(req.me.role === 'AGENT' ? { assigneeId: req.me.id } : {}) } }),
    ]);

    const stageType = Object.fromEntries(stages.map((s) => [s.id, s.type]));
    const newLeads = leads.filter((l) => l.createdAt >= since);
    const won = leads.filter((l) => l.convertedAt && l.convertedAt >= since);
    const open = leads.filter((l) => stageType[l.stageId] === 'OPEN');
    const closed = leads.filter((l) => stageType[l.stageId] !== 'OPEN');
    const wonAll = leads.filter((l) => stageType[l.stageId] === 'WON');
    const stale = open.filter((l) => !l.lastActivityAt || l.lastActivityAt < new Date(Date.now() - 7 * 86400_000)).length;

    // First-response SLA
    const mins = (l: { createdAt: Date; firstResponseAt: Date | null }) => (l.firstResponseAt!.getTime() - l.createdAt.getTime()) / 60_000;
    const responded = newLeads.filter((l) => l.firstResponseAt);
    const avgResponse = (arr: typeof responded) => (arr.length ? Math.round(arr.reduce((a, l) => a + mins(l), 0) / arr.length) : null);
    const tracked = newLeads.filter((l) => l.slaDueAt);
    const met = tracked.filter((l) => l.firstResponseAt && l.firstResponseAt <= l.slaDueAt!).length;
    const breached = tracked.filter((l) => l.slaBreachedAt).length;
    const sla = {
      avgFirstResponseMin: avgResponse(responded),
      compliance: met + breached ? Math.round((met / (met + breached)) * 100) : null,
      met, breached,
      pending: open.filter((l) => !l.firstResponseAt && l.slaDueAt && !l.slaBreachedAt).length,
      overdue: open.filter((l) => !l.firstResponseAt && l.slaBreachedAt).length,
    };

    const pct = (a: number, b: number) => (b === 0 ? (a > 0 ? 100 : 0) : Math.round(((a - b) / b) * 100));

    // Leads created per day
    const byDay: Record<string, { date: string; created: number; won: number }> = {};
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
      byDay[d] = { date: d, created: 0, won: 0 };
    }
    newLeads.forEach((l) => { const d = l.createdAt.toISOString().slice(0, 10); if (byDay[d]) byDay[d].created++; });
    won.forEach((l) => { const d = l.convertedAt!.toISOString().slice(0, 10); if (byDay[d]) byDay[d].won++; });

    const sources: Record<string, { source: string; leads: number; won: number }> = {};
    leads.forEach((l) => {
      sources[l.source] ??= { source: l.source, leads: 0, won: 0 };
      sources[l.source].leads++;
      if (stageType[l.stageId] === 'WON') sources[l.source].won++;
    });

    const funnel = stages.map((s) => {
      const inStage = leads.filter((l) => l.stageId === s.id);
      return { id: s.id, name: s.name, color: s.color, type: s.type, count: inStage.length, value: inStage.reduce((a, l) => a + l.value, 0) };
    });

    const team = users.map((u) => {
      const owned = leads.filter((l) => l.ownerId === u.id);
      const acts = activities.filter((a) => a.userId === u.id);
      const w = owned.filter((l) => stageType[l.stageId] === 'WON');
      const c = owned.filter((l) => stageType[l.stageId] !== 'OPEN');
      return {
        id: u.id, name: u.name, role: u.role,
        leads: owned.length, won: w.length, revenue: w.reduce((a, l) => a + l.value, 0),
        winRate: c.length ? Math.round((w.length / c.length) * 100) : 0,
        avgResponseMin: avgResponse(responded.filter((l) => l.ownerId === u.id)),
        calls: acts.filter((a) => a.type === 'CALL').length,
        emails: acts.filter((a) => a.type === 'EMAIL').length,
        meetings: acts.filter((a) => a.type === 'MEETING').length,
      };
    }).filter((t) => t.leads > 0 || t.calls + t.emails + t.meetings > 0).sort((a, b) => b.revenue - a.revenue || b.won - a.won);

    const scoreBands = [
      { band: 'Cold (0-29)', count: leads.filter((l) => l.score < 30).length },
      { band: 'Warm (30-59)', count: leads.filter((l) => l.score >= 30 && l.score < 60).length },
      { band: 'Hot (60+)', count: leads.filter((l) => l.score >= 60).length },
    ];

    const activityMix = ['CALL', 'EMAIL', 'MEETING', 'NOTE', 'WHATSAPP', 'SMS'].map((t) => ({ type: t, count: activities.filter((a) => a.type === t).length }));

    return {
      kpis: {
        totalLeads: leads.length,
        newLeads: newLeads.length, newLeadsChange: pct(newLeads.length, prevNew),
        won: won.length, wonChange: pct(won.length, prevWon),
        conversionRate: closed.length ? Math.round((wonAll.length / closed.length) * 100) : 0,
        pipelineValue: open.reduce((a, l) => a + l.value, 0),
        wonValue: wonAll.reduce((a, l) => a + l.value, 0),
        staleLeads: stale,
        overdueTasks,
        activities: activities.length,
      },
      trend: Object.values(byDay),
      sources: Object.values(sources).sort((a, b) => b.leads - a.leads),
      funnel, team, scoreBands, activityMix, sla,
    };
  });

  app.get('/search', async (req) => {
    const { q } = z.object({ q: z.string().default('') }).parse(req.query);
    const term = q.trim();
    if (term.length < 2) return { leads: [] };
    const leads = await prisma.lead.findMany({
      where: { AND: [leadScope(req.me), { OR: [{ firstName: { contains: term } }, { lastName: { contains: term } }, { email: { contains: term.toLowerCase() } }, { phone: { contains: term } }, { company: { contains: term } }] }] },
      include: { stage: true }, take: 8, orderBy: { updatedAt: 'desc' },
    });
    return { leads: leads.map((l) => ({ ...l, tags: tagsToArray(l.tags) })) };
  });
}
