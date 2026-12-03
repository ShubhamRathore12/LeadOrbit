import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ArrowRight, BarChart3, Workflow, Zap } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { Spinner } from '../components/ui';

const demo = [
  { label: 'Admin', email: 'admin@leadorbit.io' },
  { label: 'Manager', email: 'manager@leadorbit.io' },
  { label: 'Agent', email: 'rohan@leadorbit.io' },
];

export default function Login() {
  const { user, login } = useAuth();
  const nav = useNavigate();
  const [email, setEmail] = useState('admin@leadorbit.io');
  const [password, setPassword] = useState('password123');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (user) return <Navigate to="/" replace />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await login(email, password); nav('/'); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="grid min-h-full lg:grid-cols-2">
      <div className="relative hidden overflow-hidden bg-gradient-to-br from-ink-950 via-brand-950 to-ink-900 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="flex items-center gap-2.5"><img src="/logo.svg" className="h-9 w-9" alt="" /><span className="text-lg font-bold">LeadOrbit</span></div>
        <div>
          <h1 className="max-w-md text-4xl font-semibold leading-tight tracking-tight">Every lead captured. Every follow-up on time. Every deal visible.</h1>
          <div className="mt-10 space-y-5 text-indigo-100/90">
            {[[Zap, 'Instant capture & smart routing', 'Forms, API and imports flow straight to the right rep.'], [Workflow, 'Automation that sells while you sleep', 'Trigger emails, tasks, tags and assignments on any event.'], [BarChart3, 'Real-time funnel analytics', 'See conversion, source ROI and team performance at a glance.']].map(([Icon, t, d]: any) => (
              <div key={t} className="flex gap-3"><div className="rounded-lg bg-white/10 p-2"><Icon size={18} /></div><div><p className="font-medium text-white">{t}</p><p className="text-sm">{d}</p></div></div>
            ))}
          </div>
        </div>
        <p className="text-xs text-indigo-200/60">© {new Date().getFullYear()} LeadOrbit</p>
        <div className="pointer-events-none absolute -right-32 -top-32 h-96 w-96 rounded-full bg-indigo-500/20 blur-3xl" />
      </div>
      <div className="flex items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-sm">
          <h2 className="text-2xl font-semibold tracking-tight">Welcome back</h2>
          <p className="mt-1 text-sm text-slate-500">Sign in to your workspace</p>
          <div className="mt-8 space-y-4">
            <div><label className="label" htmlFor="email">Email</label><input id="email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></div>
            <div><label className="label" htmlFor="pw">Password</label><input id="pw" className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required /></div>
            {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
            <button className="btn-primary w-full py-2.5" disabled={busy}>{busy ? <Spinner className="text-white" /> : <>Sign in <ArrowRight size={16} /></>}</button>
          </div>
          <p className="mt-6 text-center text-sm text-slate-500">New to LeadOrbit? <Link to="/signup" className="font-medium text-brand-600 hover:underline">Start a free 14-day trial</Link></p>
          <div className="mt-6 rounded-xl bg-slate-100/70 p-3">
            <p className="mb-2 text-xs font-medium text-slate-500">Demo accounts · password <code className="text-slate-700">password123</code></p>
            <div className="flex gap-2">{demo.map((d) => <button type="button" key={d.email} onClick={() => { setEmail(d.email); setPassword('password123'); }} className="btn-secondary btn-sm flex-1">{d.label}</button>)}</div>
          </div>
        </form>
      </div>
    </div>
  );
}
