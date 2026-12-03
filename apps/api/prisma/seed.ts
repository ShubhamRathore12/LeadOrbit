import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { prisma } from '../src/lib/prisma.js';
import { runAsOrg, runSystem } from '../src/lib/tenant.js';
import { provisionOrg } from '../src/services/provision.js';

const rand = <T>(arr: T[]) => arr[Math.floor(Math.random() * arr.length)];
const between = (a: number, b: number) => Math.floor(a + Math.random() * (b - a + 1));
const daysAgo = (d: number) => new Date(Date.now() - d * 86400_000 - between(0, 86_000) * 1000);

async function main() {
  if (await runSystem(() => prisma.organization.count())) {
    console.log('Database already seeded — run `npm run db:reset -w apps/api` to start fresh.');
    return;
  }
  const { org, admin } = await provisionOrg({ id: 'org_default', companyName: 'LeadOrbit Demo Co.', adminName: 'Aarav Admin', email: 'admin@leadorbit.io', password: 'password123', plan: 'ENTERPRISE', status: 'ACTIVE' });
  await runSystem(() => prisma.organization.update({ where: { id: org.id }, data: { currentPeriodEnd: new Date(Date.now() + 365 * 86400_000) } }));
  await runAsOrg(org.id, () => seedOrg(admin.id));
}

async function seedOrg(adminId: string) {
  const hash = await bcrypt.hash('password123', 10);
  const admin = await prisma.user.update({ where: { id: adminId }, data: { inRoundRobin: false } });
  const manager = await prisma.user.create({ data: { name: 'Meera Manager', email: 'manager@leadorbit.io', role: 'MANAGER', passwordHash: hash, inRoundRobin: false } });
  const agents = [];
  for (const [name, u] of [['Rohan Sharma', 'rohan'], ['Priya Nair', 'priya'], ['Kabir Singh', 'kabir'], ['Ananya Iyer', 'ananya']]) agents.push(await prisma.user.create({ data: { name, email: `${u}@leadorbit.io`, role: 'AGENT', passwordHash: hash } }));
  const stages = await prisma.stage.findMany({ orderBy: { order: 'asc' } });
  const welcome = (await prisma.emailTemplate.findFirst({ where: { name: 'Welcome / first touch' } }))!;
  await prisma.emailTemplate.create({ data: { name: 'Re-engage cold lead', subject: 'Still interested, {{firstName}}?', body: "Hi {{firstName}},\n\nWe spoke a while back. Is solving this still a priority for you? Reply with a good time and I'll set something up.\n\nCheers,\n{{ownerName}}" } });

  await prisma.automation.createMany({
    data: [
      { name: 'Welcome email for website leads', trigger: 'LEAD_CREATED', conditions: JSON.stringify([{ field: 'source', op: 'equals', value: 'Website' }]), actions: JSON.stringify([{ type: 'SEND_EMAIL', params: { templateId: welcome.id } }, { type: 'CREATE_TASK', params: { title: 'Call new website lead', taskType: 'CALL', priority: 'HIGH', dueInHours: 2 } }]) },
      { name: 'VIP tag for big deals', trigger: 'LEAD_UPDATED', conditions: JSON.stringify([{ field: 'value', op: 'gte', value: '500000' }, { field: 'tags', op: 'not_contains', value: 'VIP' }]), actions: JSON.stringify([{ type: 'ADD_TAG', params: { tag: 'VIP' } }]) },
      { name: 'Proposal follow-up task', trigger: 'STAGE_CHANGED', conditions: JSON.stringify([{ field: 'stageId', op: 'equals', value: stages[3].id }]), actions: JSON.stringify([{ type: 'CREATE_TASK', params: { title: 'Follow up on proposal', taskType: 'CALL', priority: 'HIGH', dueInHours: 48 } }]) },
    ],
  });

    // ---- Sample leads ----
  const first = ['Aditya', 'Neha', 'Vikram', 'Sneha', 'Arjun', 'Isha', 'Karan', 'Pooja', 'Rahul', 'Divya', 'Siddharth', 'Kavya', 'Manish', 'Riya', 'Nikhil', 'Tanvi', 'Varun', 'Aditi', 'Harsh', 'Shreya', 'Emma', 'Liam', 'Olivia', 'Noah', 'Sophia'];
  const last = ['Mehta', 'Gupta', 'Reddy', 'Kapoor', 'Joshi', 'Patel', 'Rao', 'Malhotra', 'Bose', 'Chopra', 'Verma', 'Das', 'Smith', 'Brown', 'Wilson'];
  const companies = ['Infotech Solutions', 'BrightPath Edu', 'Zenith Realty', 'NovaHealth', 'Quantum Fintech', 'GreenLeaf Foods', 'UrbanNest', 'Skyline Logistics', 'Pixel Labs', 'Apex Motors', 'BlueOcean Retail', 'CoreAxis', null];
  const titles = ['Founder', 'Marketing Director', 'Operations Manager', 'Student', 'CTO', 'Sales Director', 'Analyst', 'Co-founder & CEO', 'HR Manager', null];
  const cities = ['Mumbai', 'Bengaluru', 'Delhi', 'Pune', 'Hyderabad', 'Chennai', 'Kolkata', 'Ahmedabad', 'Jaipur'];
  const sources = ['Website', 'Google Ads', 'Facebook Ads', 'Referral', 'LinkedIn', 'Walk-in', 'Webinar', 'Cold Call'];
  const tagsPool = ['Enterprise', 'SMB', 'Education', 'Real Estate', 'Hot', 'Callback', 'Demo booked'];
  const stageWeights = [22, 18, 14, 10, 8, 14, 14];
  const pickStage = () => { let r = Math.random() * 100; for (let i = 0; i < stageWeights.length; i++) { r -= stageWeights[i]; if (r <= 0) return stages[i]; } return stages[0]; };

  const notes = ['Interested in annual plan, wants pricing for 50 seats.', 'Asked for a callback next week.', 'Budget approved for Q1.', 'Comparing us with two other vendors.', 'Needs integration with their existing ERP.', 'Decision maker is the CFO — schedule joint call.'];

  for (let i = 0; i < 140; i++) {
    const fn = rand(first), ln = rand(last), stage = pickStage(), owner = Math.random() < 0.92 ? rand(agents) : null;
    const created = daysAgo(between(0, 75));
    const company = rand(companies);
    const lead = await prisma.lead.create({
      data: {
        firstName: fn, lastName: ln,
        email: Math.random() < 0.9 ? `${fn}.${ln}${i}@example.com`.toLowerCase() : null,
        phone: Math.random() < 0.85 ? `+91 9${between(100000000, 999999999)}` : null,
        company, jobTitle: rand(titles), city: rand(cities), country: 'India',
        source: rand(sources), value: rand([0, 25000, 50000, 75000, 120000, 250000, 600000]),
        tags: Array.from(new Set([rand(tagsPool), ...(Math.random() < 0.3 ? [rand(tagsPool)] : [])])).join(','),
        stageId: stage.id, ownerId: owner?.id ?? null, createdAt: created,
        convertedAt: stage.type === 'WON' ? new Date(Math.min(Date.now(), created.getTime() + between(2, 25) * 86400_000)) : null,
      },
    });
    const acts: any[] = [{ leadId: lead.id, type: 'SYSTEM', subject: 'Lead created', createdAt: created }];
    const n = stage.order === 1 ? between(0, 1) : between(1, 6);
    let lastAt = created;
    for (let k = 0; k < n; k++) {
      const t = rand(['CALL', 'CALL', 'EMAIL', 'NOTE', 'MEETING', 'WHATSAPP']);
      const span = Math.max(3600_000, Math.min(Date.now() - created.getTime(), 25 * 86400_000));
      const at = new Date(Math.min(Date.now(), created.getTime() + span * ((k + Math.random()) / n)));
      if (at > lastAt) lastAt = at;
      acts.push({
        leadId: lead.id, userId: owner?.id ?? admin.id, type: t, createdAt: at,
        subject: t === 'CALL' ? 'Outbound call' : t === 'EMAIL' ? 'Sent product brochure' : t === 'MEETING' ? 'Product demo' : t === 'WHATSAPP' ? 'WhatsApp follow-up' : 'Note',
        body: rand(notes),
        meta: JSON.stringify(t === 'CALL' ? { outcome: rand(['Connected', 'No answer', 'Busy', 'Call back later']), durationMin: between(1, 25) } : t === 'WHATSAPP' ? { direction: 'outbound', status: rand(['delivered', 'read']) } : {}),
      });
    }
    await prisma.activity.createMany({ data: acts });
    const firstTouch = acts.filter((a) => ['CALL', 'EMAIL', 'MEETING', 'WHATSAPP'].includes(a.type)).map((a) => a.createdAt as Date).sort((a, b) => +a - +b)[0];
    // Realistic first-response times: most within minutes, some slow
    const responseAt = firstTouch ? new Date(created.getTime() + (Math.random() < 0.75 ? between(2, 28) : between(35, 600)) * 60_000) : null;
    const slaDueAt = new Date(created.getTime() + 30 * 60_000);
    await prisma.lead.update({ where: { id: lead.id }, data: {
      lastActivityAt: n ? lastAt : null, slaDueAt,
      firstResponseAt: responseAt && responseAt < new Date() ? responseAt : null,
      slaBreachedAt: (responseAt && responseAt > slaDueAt) || (!responseAt && slaDueAt < new Date() && stage.type === 'OPEN') ? slaDueAt : null,
    } });

    if (stage.type === 'OPEN' && owner && Math.random() < 0.55) {
      await prisma.task.create({
        data: {
          title: rand(['Call to qualify', 'Send pricing', 'Schedule demo', 'Follow up on proposal', 'Collect documents']),
          type: rand(['CALL', 'EMAIL', 'MEETING', 'FOLLOW_UP']), priority: rand(['LOW', 'MEDIUM', 'HIGH']),
          dueAt: new Date(Date.now() + between(-3, 6) * 86400_000 + between(1, 8) * 3600_000),
          leadId: lead.id, assigneeId: owner.id,
        },
      });
    }
  }

  // Compute scores from rules
  const { recomputeAllScores } = await import('../src/services/scoring.js');
  await recomputeAllScores();
  // SLA: recent un-contacted leads get a live first-response timer
  await prisma.lead.updateMany({ where: { lastActivityAt: null, createdAt: { gte: new Date(Date.now() - 2 * 3600_000) } }, data: { slaDueAt: new Date(Date.now() + 20 * 60_000) } });

  console.log('\n✅ Seeded LeadOrbit demo data');
  console.log('   admin@leadorbit.io / password123   (Admin)');
  console.log('   manager@leadorbit.io / password123 (Manager)');
  console.log('   rohan@leadorbit.io / password123   (Agent)\n');
  void manager;
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
