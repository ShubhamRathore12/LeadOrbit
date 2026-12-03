import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { useTheme, type ThemePref } from '../lib/theme';
import { Inbox as InboxIcon } from 'lucide-react';
import { BarChart3, Building2, Monitor, Moon, Sun, CheckSquare, Columns3, CreditCard, FileInput, Lock, LogOut, Megaphone, Menu, MessageCircle, Plug, Search, Settings, Users, Workflow, X } from 'lucide-react';
import { PlanBanner } from './Plan';
import type { Feature } from '../lib/types';
import NotificationBell from './NotificationBell';
import { useAuth } from '../lib/auth';
import { get, qs } from '../lib/api';
import { useDebounced, useSettings } from '../lib/hooks';
import { fullName, setCurrency } from '../lib/format';
import { Avatar, ScoreBadge, StageBadge } from './ui';
import type { Lead } from '../lib/types';

function CommandSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [idx, setIdx] = useState(0);
  const dq = useDebounced(q, 200);
  const nav = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const { data, isFetching } = useQuery({ queryKey: ['search', dq], queryFn: () => get<{ leads: Lead[] }>(`/search${qs({ q: dq })}`), enabled: open && dq.length >= 2 });
  const results = dq.length >= 2 ? data?.leads ?? [] : [];
  useEffect(() => { if (open) { setQ(''); setTimeout(() => inputRef.current?.focus(), 10); } }, [open]);
  useEffect(() => setIdx(0), [dq]);
  if (!open) return null;
  const go = (l: Lead) => { nav(`/leads/${l.id}`); onClose(); };
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-ink-950/50 p-4 pt-[12vh] backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-xl overflow-hidden rounded-2xl bg-surface shadow-pop ring-1 ring-slate-200">
        <div className="flex items-center gap-3 border-b border-slate-100 px-4">
          <Search size={18} className="text-slate-400" />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search leads by name, email, phone, company…"
            className="h-14 flex-1 bg-transparent text-sm outline-none"
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') { e.preventDefault(); setIdx((i) => Math.min(i + 1, results.length - 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setIdx((i) => Math.max(i - 1, 0)); }
              if (e.key === 'Enter' && results[idx]) go(results[idx]);
            }} />
          <kbd className="kbd">ESC</kbd>
        </div>
        <div className="max-h-80 overflow-y-auto p-2">
          {dq.length < 2 && <p className="px-3 py-6 text-center text-sm text-slate-400">Type at least 2 characters</p>}
          {dq.length >= 2 && !isFetching && !results.length && <p className="px-3 py-6 text-center text-sm text-slate-400">No leads match “{dq}”</p>}
          {results.map((l, i) => (
            <button key={l.id} onClick={() => go(l)} onMouseEnter={() => setIdx(i)}
              className={clsx('flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left', i === idx && 'bg-brand-50')}>
              <Avatar name={fullName(l)} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{fullName(l)}</p>
                <p className="truncate text-xs text-slate-500">{[l.company, l.email, l.phone].filter(Boolean).join(' · ')}</p>
              </div>
              <ScoreBadge score={l.score} />
              <StageBadge stage={l.stage} />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

const THEMES: { id: ThemePref; icon: typeof Sun; label: string }[] = [{ id: 'light', icon: Sun, label: 'Light' }, { id: 'dark', icon: Moon, label: 'Dark' }, { id: 'system', icon: Monitor, label: 'System' }];
function ThemeSwitch() {
  const { pref, setPref } = useTheme();
  return (
    <div className="mx-3 flex rounded-lg bg-white/5 p-0.5 ring-1 ring-inset ring-white/10" role="radiogroup" aria-label="Theme">
      {THEMES.map((t) => (
        <button key={t.id} role="radio" aria-checked={pref === t.id} title={`${t.label} theme`} onClick={() => setPref(t.id)}
          className={clsx('flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-[11px] font-medium transition', pref === t.id ? 'bg-white/15 text-white shadow-sm' : 'text-ink-300 hover:text-white')}>
          <t.icon size={13} />{t.label}
        </button>
      ))}
    </div>
  );
}

export default function Layout() {
  const { user, logout, hasFeature } = useAuth();
  const navigate = useNavigate();
  useEffect(() => {
    const on = (e: Event) => navigate((e as CustomEvent<string>).detail);
    window.addEventListener('lo:navigate', on);
    return () => window.removeEventListener('lo:navigate', on);
  }, [navigate]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const { data: settings } = useSettings();
  const { data: inbox } = useQuery({ queryKey: ['inbox', 'list', 'all', 'all', ''], queryFn: () => get<{ unanswered: number }>('/inbox/conversations?channel=all&filter=all'), refetchInterval: 30_000 });
  const { data: taskSummary } = useQuery({ queryKey: ['tasks', 'summary'], queryFn: () => get<{ overdue: number; today: number }>('/tasks/summary'), refetchInterval: 60_000 });
  useEffect(() => { if (settings?.currency) setCurrency(settings.currency); }, [settings?.currency]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearchOpen(true); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const due = (taskSummary?.overdue ?? 0) + (taskSummary?.today ?? 0);
  const nav: { to: string; label: string; icon: any; end?: boolean; badge?: number; roles?: string[]; feature?: Feature; show?: boolean }[] = [
    { to: '/', label: 'Dashboard', icon: BarChart3, end: true },
    { to: '/leads', label: 'Leads', icon: Users },
    { to: '/pipeline', label: 'Pipeline', icon: Columns3 },
    { to: '/tasks', label: 'Tasks', icon: CheckSquare, badge: due },
    { to: '/inbox', label: 'Inbox', icon: InboxIcon, badge: inbox?.unanswered },
    { to: '/campaigns', label: 'Campaigns', icon: Megaphone, roles: ['ADMIN', 'MANAGER'], feature: 'campaigns' },
    { to: '/automations', label: 'Automations', icon: Workflow, feature: 'automations' },
    { to: '/forms', label: 'Lead capture', icon: FileInput },
    { to: '/integrations', label: 'Integrations', icon: Plug, roles: ['ADMIN'] },
    { to: '/settings', label: 'Settings', icon: Settings },
    { to: '/billing', label: 'Plan & billing', icon: CreditCard, roles: ['ADMIN'] },
    { to: '/platform', label: 'Platform console', icon: Building2, show: !!user?.platformAdmin },
  ];

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2.5 px-5 py-5">
        <img src="/logo.svg" className="h-8 w-8" alt="" />
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-bold tracking-tight text-white">LeadOrbit</p>
          <p className="max-w-[120px] truncate text-[11px] text-ink-300">{user!.org.name || settings?.companyName}</p>
        </div>
        <NotificationBell />
      </div>
      <button onClick={() => { setSearchOpen(true); setMobileNav(false); }} className="mx-3 mb-4 flex items-center gap-2 rounded-lg bg-white/5 px-3 py-2 text-left text-sm text-ink-300 ring-1 ring-inset ring-white/10 transition hover:bg-white/10 hover:text-white">
        <Search size={15} /> <span className="flex-1">Search</span> <kbd className="rounded border border-white/10 px-1.5 font-mono text-[10px] text-ink-300">⌘K</kbd>
      </button>
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-3">
        {nav.filter((n) => (!n.roles || n.roles.includes(user!.role)) && n.show !== false).map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} onClick={() => setMobileNav(false)}
            className={({ isActive }) => clsx('group relative flex items-center gap-3 rounded-lg px-3 py-2 text-[13.5px] font-medium transition', isActive ? 'bg-white/[.09] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,.06)] before:absolute before:-left-3 before:top-1.5 before:h-6 before:w-1 before:rounded-r-full before:bg-brand-400' : 'text-ink-300 hover:bg-white/5 hover:text-white')}>
            <n.icon size={17} /> <span className="flex-1">{n.label}</span>
            {n.feature && !hasFeature(n.feature) && <Lock size={13} className="opacity-60" aria-label="Not on your plan" />}
            {!!n.badge && <span className="rounded-full bg-rose-500 px-1.5 text-[11px] font-semibold text-white">{n.badge}</span>}
          </NavLink>
        ))}
      </nav>
      <ThemeSwitch />
      <div className="m-3 mt-2 flex items-center gap-2.5 rounded-xl bg-white/5 p-2.5 ring-1 ring-inset ring-white/10">
        <Avatar name={user!.name} size={32} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-white">{user!.name}</p>
          <p className="text-[11px] text-ink-300"><span className="capitalize">{user!.role.toLowerCase()}</span> · {user!.org.planName}</p>
        </div>
        <button onClick={logout} className="rounded-md p-1.5 text-ink-300 hover:bg-white/10 hover:text-white" title="Sign out"><LogOut size={16} /></button>
      </div>
    </div>
  );

  return (
    <div className="flex h-full" data-role={user!.role}>
      <aside className="hidden w-60 shrink-0 border-r border-white/5 bg-gradient-to-b from-ink-900 via-ink-900 to-ink-950 lg:block">{sidebar}</aside>
      {mobileNav && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-ink-950/60 backdrop-blur-sm" onClick={() => setMobileNav(false)} />
          <aside className="relative h-full w-64 bg-gradient-to-b from-ink-900 to-ink-950">
            <button className="absolute right-2 top-5 p-1 text-white" onClick={() => setMobileNav(false)}><X size={18} /></button>
            {sidebar}
          </aside>
        </div>
      )}
      <main className="flex min-w-0 flex-1 flex-col">
        <PlanBanner />
        <div className="flex items-center gap-3 border-b border-slate-200 bg-surface/80 px-4 py-3 backdrop-blur lg:hidden">
          <button onClick={() => setMobileNav(true)}><Menu size={20} /></button>
          <span className="font-semibold">LeadOrbit</span>
        </div>
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1400px] p-4 md:p-6"><Outlet /></div>
        </div>
      </main>
      <CommandSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
