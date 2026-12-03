import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlarmClock, AlertTriangle, ArrowDownRight, ArrowUpRight, CircleDollarSign, Clock, Gauge, Target, Timer, Trophy, UserPlus } from 'lucide-react';
import { fmtMins } from '../components/Sla';
import { get, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useTheme } from '../lib/theme';
import { money } from '../lib/format';
import { Avatar, PageHeader, PageLoader } from '../components/ui';

interface Dash {
  kpis: Record<string, number>;
  trend: { date: string; created: number; won: number }[];
  sources: { source: string; leads: number; won: number }[];
  funnel: { id: string; name: string; color: string; type: string; count: number; value: number }[];
  team: { id: string; name: string; leads: number; won: number; revenue: number; winRate: number; calls: number; emails: number; meetings: number; avgResponseMin: number | null }[];
  sla: { avgFirstResponseMin: number | null; compliance: number | null; met: number; breached: number; pending: number; overdue: number };
  scoreBands: { band: string; count: number }[];
  activityMix: { type: string; count: number }[];
}

function Kpi({ label, value, icon: Icon, change, tone = 'indigo', to }: { label: string; value: string | number; icon: any; change?: number; tone?: string; to?: string }) {
  const tones: Record<string, string> = { indigo: 'bg-indigo-50 text-indigo-600', emerald: 'bg-emerald-50 text-emerald-600', amber: 'bg-amber-50 text-amber-600', rose: 'bg-rose-50 text-rose-600', sky: 'bg-sky-50 text-sky-600' };
  const body = (
    <div className="card h-full p-4 transition hover:ring-slate-300">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500">{label}</p>
        <span className={clsx('rounded-lg p-1.5', tones[tone])}><Icon size={16} /></span>
      </div>
      <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      {change !== undefined && (
        <p className={clsx('mt-1 flex items-center gap-0.5 text-xs font-medium', change >= 0 ? 'text-emerald-600' : 'text-rose-600')}>
          {change >= 0 ? <ArrowUpRight size={14} /> : <ArrowDownRight size={14} />}{Math.abs(change)}% <span className="font-normal text-slate-400">vs prev. period</span>
        </p>
      )}
    </div>
  );
  return to ? <Link to={to}>{body}</Link> : body;
}

const COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6', '#14b8a6', '#f97316'];

export default function Dashboard() {
  const { user } = useAuth();
  const [days, setDays] = useState(30);
  const dark = useTheme().theme === 'dark';
  const c = dark ? { grid: '#1f2a3f', tick: '#7c87a0', tick2: '#a6aec0', bar: '#4f46e5', cursor: '#182033' } : { grid: '#f1f5f9', tick: '#94a3b8', tick2: '#64748b', bar: '#c7d2fe', cursor: '#f8fafc' };
  const { data, isLoading } = useQuery({ queryKey: ['dashboard', days], queryFn: () => get<Dash>(`/analytics/dashboard${qs({ days })}`) });
  if (isLoading || !data) return <PageLoader />;
  const k = data.kpis;
  const maxFunnel = Math.max(1, ...data.funnel.map((f) => f.count));
  const hour = new Date().getHours();

  return (
    <>
      <PageHeader
        title={`Good ${hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}, ${user!.name.split(' ')[0]}`}
        subtitle={user!.role === 'AGENT' ? 'Here is how your book of leads is doing.' : 'Here is how your team is performing.'}
        actions={
          <div className="flex rounded-lg bg-surface p-0.5 shadow-sm ring-1 ring-slate-200">
            {[7, 30, 90].map((d) => <button key={d} onClick={() => setDays(d)} className={clsx('rounded-md px-3 py-1.5 text-xs font-medium', days === d ? 'bg-brand-600 text-white shadow-brand' : 'text-slate-600 hover:bg-slate-50')}>{d}d</button>)}
          </div>
        }
      />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="New leads" value={k.newLeads} change={k.newLeadsChange} icon={UserPlus} to="/leads" />
        <Kpi label="Deals won" value={k.won} change={k.wonChange} icon={Trophy} tone="emerald" />
        <Kpi label="Win rate" value={`${k.conversionRate}%`} icon={Target} tone="sky" />
        <Kpi label="Open pipeline" value={money(k.pipelineValue, true)} icon={CircleDollarSign} tone="indigo" to="/pipeline" />
        <Kpi label="Stale leads (7d+)" value={k.staleLeads} icon={Clock} tone="amber" />
        <Kpi label="Overdue tasks" value={k.overdueTasks} icon={AlertTriangle} tone="rose" to="/tasks" />
      </div>
      {data.sla && (
        <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
          <Kpi label="Avg first response" value={fmtMins(data.sla.avgFirstResponseMin)} icon={Timer} tone="sky" />
          <Kpi label="SLA compliance" value={data.sla.compliance == null ? '—' : `${data.sla.compliance}%`} icon={Gauge} tone={data.sla.compliance != null && data.sla.compliance < 80 ? 'amber' : 'emerald'} />
          <Kpi label="Awaiting first response" value={data.sla.pending} icon={Clock} tone="indigo" to="/leads?sla=pending" />
          <Kpi label="SLA breached, still uncontacted" value={data.sla.overdue} icon={AlarmClock} tone="rose" to="/leads?sla=breached" />
        </div>
      )}

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <div className="card p-4 xl:col-span-2">
          <div className="mb-3 flex items-center justify-between"><h3 className="font-semibold">Lead flow</h3><div className="flex gap-3 text-xs text-slate-500"><span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-indigo-500" />Created</span><span className="flex items-center gap-1"><i className="h-2 w-2 rounded-full bg-emerald-500" />Won</span></div></div>
          <ResponsiveContainer width="100%" height={240}>
            <AreaChart data={data.trend} margin={{ left: -20, right: 8 }}>
              <defs>
                <linearGradient id="gc" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#6366f1" stopOpacity={0.25} /><stop offset="100%" stopColor="#6366f1" stopOpacity={0} /></linearGradient>
                <linearGradient id="gw" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#10b981" stopOpacity={0.25} /><stop offset="100%" stopColor="#10b981" stopOpacity={0} /></linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke={c.grid} vertical={false} />
              <XAxis dataKey="date" tickFormatter={(d) => d.slice(5)} tick={{ fontSize: 11, fill: c.tick }} axisLine={false} tickLine={false} minTickGap={20} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: c.tick }} axisLine={false} tickLine={false} />
              <Tooltip contentStyle={{ borderRadius: 12, fontSize: 12 }} />
              <Area type="monotone" dataKey="created" name="Created" stroke="#6366f1" strokeWidth={2} fill="url(#gc)" />
              <Area type="monotone" dataKey="won" name="Won" stroke="#10b981" strokeWidth={2} fill="url(#gw)" />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        <div className="card p-4">
          <h3 className="mb-3 font-semibold">Pipeline funnel</h3>
          <div className="space-y-2.5">
            {data.funnel.map((f) => (
              <Link to={`/leads?stageId=${f.id}`} key={f.id} className="group block">
                <div className="mb-1 flex justify-between text-xs"><span className="font-medium text-slate-700 group-hover:text-brand-700">{f.name}</span><span className="tabular-nums text-slate-500">{f.count} · {money(f.value, true)}</span></div>
                <div className="h-2 rounded-full bg-slate-100"><div className="h-2 rounded-full transition-all" style={{ width: `${(f.count / maxFunnel) * 100}%`, background: f.color }} /></div>
              </Link>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <div className="card p-4 lg:col-span-2">
          <h3 className="mb-3 font-semibold">Lead sources</h3>
          <ResponsiveContainer width="100%" height={230}>
            <BarChart data={data.sources} margin={{ left: -20 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={c.grid} vertical={false} />
              <XAxis dataKey="source" tick={{ fontSize: 11, fill: c.tick2 }} axisLine={false} tickLine={false} interval={0} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: c.tick }} axisLine={false} tickLine={false} />
              <Tooltip cursor={{ fill: c.cursor }} contentStyle={{ borderRadius: 12, fontSize: 12 }} />
              <Bar dataKey="leads" name="Leads" fill={c.bar} radius={[4, 4, 0, 0]} />
              <Bar dataKey="won" name="Won" fill="#6366f1" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="card p-4">
          <h3 className="mb-1 font-semibold">Activity mix <span className="text-xs font-normal text-slate-400">· {k.activities} in {days}d</span></h3>
          <ResponsiveContainer width="100%" height={170}>
            <PieChart>
              <Pie data={data.activityMix.filter((a) => a.count)} dataKey="count" nameKey="type" innerRadius={45} outerRadius={70} paddingAngle={2}>
                {data.activityMix.filter((a) => a.count).map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
              </Pie>
              <Tooltip contentStyle={{ borderRadius: 10, fontSize: 12 }} />
            </PieChart>
          </ResponsiveContainer>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {data.scoreBands.map((s, i) => (
              <Link key={s.band} to={`/leads?minScore=${[0, 30, 60][i]}${i < 2 ? `&maxScore=${[29, 59][i]}` : ''}`} className="rounded-lg bg-slate-50 p-2 text-center hover:bg-slate-100">
                <p className="text-lg font-semibold tabular-nums">{s.count}</p><p className="text-[11px] text-slate-500">{s.band.split(' ')[0]}</p>
              </Link>
            ))}
          </div>
        </div>
      </div>

      {data.team.length > 0 && (
        <div className="card mt-4 overflow-hidden">
          <div className="px-4 pt-4"><h3 className="font-semibold">Team leaderboard</h3></div>
          <div className="overflow-x-auto">
            <table className="mt-2 w-full">
              <thead className="bg-slate-50"><tr><th className="th">Rep</th><th className="th text-right">Leads</th><th className="th text-right">Won</th><th className="th text-right">Win rate</th><th className="th text-right">Revenue</th><th className="th text-right">Calls</th><th className="th text-right">Emails</th><th className="th text-right">Meetings</th><th className="th text-right">Avg response</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {data.team.map((t, i) => (
                  <tr key={t.id} className="hover:bg-slate-50/60">
                    <td className="td"><div className="flex items-center gap-2"><span className="w-4 text-xs text-slate-400">{i + 1}</span><Avatar name={t.name} /><span className="font-medium">{t.name}</span></div></td>
                    <td className="td text-right tabular-nums">{t.leads}</td><td className="td text-right tabular-nums">{t.won}</td>
                    <td className="td text-right tabular-nums">{t.winRate}%</td><td className="td text-right font-medium tabular-nums">{money(t.revenue)}</td>
                    <td className="td text-right tabular-nums">{t.calls}</td><td className="td text-right tabular-nums">{t.emails}</td><td className="td text-right tabular-nums">{t.meetings}</td><td className="td text-right tabular-nums">{fmtMins(t.avgResponseMin)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
