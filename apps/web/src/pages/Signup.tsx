import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ArrowRight, Check } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { Field, Spinner } from '../components/ui';

const perks = ['Every feature free for 14 days, no card needed', 'WhatsApp, calling, automations and SLA timers', 'Your own isolated workspace and data', 'Invite your team in under a minute'];

export default function Signup() {
  const { user, signup } = useAuth();
  const nav = useNavigate();
  const [f, setF] = useState({ companyName: '', name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (user) return <Navigate to="/" replace />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError('');
    try { await signup(f); nav('/'); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="grid min-h-full lg:grid-cols-2">
      <div className="relative hidden overflow-hidden bg-gradient-to-br from-ink-950 via-brand-950 to-ink-900 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div className="flex items-center gap-2.5"><img src="/logo.svg" className="h-9 w-9" alt="" /><span className="text-lg font-bold">LeadOrbit</span></div>
        <div>
          <h1 className="max-w-md text-4xl font-semibold leading-tight tracking-tight">Set up your sales workspace in 30 seconds.</h1>
          <ul className="mt-10 space-y-4 text-indigo-100/90">
            {perks.map((p) => <li key={p} className="flex items-center gap-3"><span className="rounded-full bg-emerald-400/20 p-1 text-emerald-300"><Check size={14} /></span>{p}</li>)}
          </ul>
        </div>
        <p className="text-xs text-indigo-200/60">Plans from ₹2,499/month after the trial. Cancel any time.</p>
        <div className="pointer-events-none absolute -right-32 -top-32 h-96 w-96 rounded-full bg-indigo-500/20 blur-3xl" />
      </div>
      <div className="flex items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-sm">
          <h2 className="text-2xl font-semibold tracking-tight">Start your free trial</h2>
          <p className="mt-1 text-sm text-slate-500">You'll be the admin of a new workspace.</p>
          <div className="mt-8 space-y-4">
            <Field label="Company name"><input className="input" required minLength={2} value={f.companyName} onChange={(e) => setF({ ...f, companyName: e.target.value })} autoFocus /></Field>
            <Field label="Your name"><input className="input" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="Work email"><input className="input" type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
            <Field label="Password (at least 8 characters)"><input className="input" type="password" required minLength={8} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
            {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
            <button className="btn-primary w-full py-2.5" disabled={busy}>{busy ? <Spinner className="text-white" /> : <>Create workspace <ArrowRight size={16} /></>}</button>
          </div>
          <p className="mt-6 text-center text-sm text-slate-500">Already have an account? <Link to="/login" className="font-medium text-brand-600 hover:underline">Sign in</Link></p>
        </form>
      </div>
    </div>
  );
}
