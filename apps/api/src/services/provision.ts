// Creates a ready-to-use workspace for a new company (used by signup and seeding).
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma.js';
import { runAsOrg, runSystem } from '../lib/tenant.js';
import { HttpError } from '../lib/http.js';

export async function uniqueSlug(name: string) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'workspace';
  return runSystem(async () => {
    let slug = base;
    for (let i = 2; await prisma.organization.findUnique({ where: { slug } }); i++) slug = `${base}-${i}`;
    return slug;
  });
}

export async function provisionOrg(input: { companyName: string; adminName: string; email: string; password: string; plan?: string; status?: string; trialDays?: number; id?: string }) {
  const email = input.email.toLowerCase().trim();
  if (await runSystem(() => prisma.user.findUnique({ where: { email } }))) throw new HttpError(409, 'An account with this email already exists');
  const org = await runSystem(async () => prisma.organization.create({
    data: {
      ...(input.id ? { id: input.id } : {}),
      name: input.companyName, slug: await uniqueSlug(input.companyName), billingEmail: email,
      plan: input.plan ?? 'TRIAL', status: input.status ?? 'TRIALING',
      trialEndsAt: new Date(Date.now() + (input.trialDays ?? 14) * 86400_000),
    },
  }));

  return runAsOrg(org.id, async () => {
    const admin = await prisma.user.create({ data: { name: input.adminName, email, role: 'ADMIN', passwordHash: await bcrypt.hash(input.password, 12), inRoundRobin: true } });
    const stages: [string, string, string][] = [['New', '#64748b', 'OPEN'], ['Contacted', '#0ea5e9', 'OPEN'], ['Qualified', '#6366f1', 'OPEN'], ['Proposal Sent', '#a855f7', 'OPEN'], ['Negotiation', '#f59e0b', 'OPEN'], ['Won', '#10b981', 'WON'], ['Lost', '#ef4444', 'LOST']];
    for (const [i, [name, color, type]] of stages.entries()) await prisma.stage.create({ data: { name, color, type, order: i + 1 } });
    await prisma.scoringRule.createMany({
      data: [
        { name: 'Has email', field: 'email', op: 'exists', points: 10 },
        { name: 'Has phone', field: 'phone', op: 'exists', points: 10 },
        { name: 'Company known', field: 'company', op: 'exists', points: 10 },
        { name: 'Decision maker', field: 'jobTitle', op: 'contains', value: 'director', points: 15 },
        { name: 'Founder/CXO', field: 'jobTitle', op: 'contains', value: 'founder', points: 15 },
        { name: 'Referral source', field: 'source', op: 'equals', value: 'Referral', points: 15 },
        { name: 'Had a call', field: 'activity:CALL', op: 'gte', value: '1', points: 10 },
        { name: 'Had a meeting', field: 'activity:MEETING', op: 'gte', value: '1', points: 15 },
        { name: 'Submitted a form', field: 'activity:FORM', op: 'gte', value: '1', points: 5 },
      ],
    });
    await prisma.emailTemplate.create({ data: { name: 'Welcome / first touch', subject: 'Thanks for reaching out, {{firstName}}!', body: "Hi {{firstName}},\n\nThanks for your interest. I'm {{ownerName}} and I'll be helping you. When is a good time for a quick 15-minute call this week?\n\nBest,\n{{ownerName}}" } });
    await prisma.emailTemplate.create({ data: { name: 'Proposal follow-up', subject: 'Following up on our proposal for {{company}}', body: 'Hi {{firstName}},\n\nJust checking whether you had a chance to review the proposal. Happy to walk through any questions.\n\nBest,\n{{ownerName}}' } });
    await prisma.form.create({
      data: {
        name: 'Website contact form', title: 'Talk to our team', description: "Tell us a bit about you and we'll get back within one business day.", source: 'Website',
        fields: JSON.stringify([
          { name: 'firstName', label: 'First name', type: 'text', required: true }, { name: 'lastName', label: 'Last name', type: 'text', required: false },
          { name: 'email', label: 'Work email', type: 'email', required: true }, { name: 'phone', label: 'Phone', type: 'tel', required: false },
          { name: 'company', label: 'Company', type: 'text', required: false }, { name: 'message', label: 'How can we help?', type: 'textarea', required: false },
        ]),
      },
    });
    await prisma.setting.createMany({ data: [
      { key: 'apiKey', value: 'lo_' + crypto.randomBytes(24).toString('hex') },
      { key: 'companyName', value: input.companyName },
      { key: 'waVerifyToken', value: 'lo_verify_' + crypto.randomBytes(8).toString('hex') },
      { key: 'exotelInboundToken', value: crypto.randomBytes(12).toString('hex') },
    ] });
    return { org, admin };
  });
}
