import { prisma } from '../lib/prisma.js';
import type { Lead } from '@prisma/client';
import { leadField } from '../lib/fields.js';

type Rule = { field: string; op: string; value: string; points: number };

export function evaluateRule(rule: Rule, lead: Lead, activityCounts: Record<string, number>): boolean {
  if (rule.field.startsWith('activity:')) {
    const count = activityCounts[rule.field.slice(9)] ?? 0;
    return count >= (Number(rule.value) || 1);
  }
  const val = leadField(lead, rule.field);
  switch (rule.op) {
    case 'exists': return val.trim() !== '';
    case 'equals': return val.toLowerCase() === rule.value.toLowerCase();
    case 'contains': return val.toLowerCase().includes(rule.value.toLowerCase());
    case 'gte': return Number(val) >= Number(rule.value);
    default: return false;
  }
}

export async function recomputeScore(leadId: string): Promise<number> {
  const [lead, rules, grouped] = await Promise.all([
    prisma.lead.findUnique({ where: { id: leadId } }),
    prisma.scoringRule.findMany({ where: { active: true } }),
    prisma.activity.groupBy({ by: ['type'], where: { leadId }, _count: { _all: true } }),
  ]);
  if (!lead) return 0;
  const counts = Object.fromEntries(grouped.map((g) => [g.type, g._count._all]));
  const score = Math.max(0, Math.min(100, rules.reduce((sum, r) => sum + (evaluateRule(r, lead, counts) ? r.points : 0), 0)));
  if (score !== lead.score) await prisma.lead.update({ where: { id: leadId }, data: { score } });
  return score;
}

export async function recomputeAllScores() {
  const leads = await prisma.lead.findMany({ select: { id: true } });
  for (const l of leads) await recomputeScore(l.id);
  return leads.length;
}
