import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { AlarmClock, CheckCircle2, Timer } from 'lucide-react';
import type { Lead } from '../lib/types';

/** "45m", "3h 10m", "2d 4h" */
export function fmtMins(m: number | null | undefined) {
  if (m == null) return '—';
  const a = Math.max(0, Math.round(m));
  if (a < 60) return `${a}m`;
  if (a < 1440) return `${Math.floor(a / 60)}h${a % 60 ? ` ${a % 60}m` : ''}`;
  const h = Math.floor((a % 1440) / 60);
  return `${Math.floor(a / 1440)}d${h ? ` ${h}h` : ''}`;
}

function useNow(ms = 30_000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

type SlaLead = Pick<Lead, 'createdAt' | 'firstResponseAt' | 'slaDueAt' | 'slaBreachedAt'> & { stage?: { type: string } };

export function slaState(l: SlaLead, now = Date.now()) {
  if (l.firstResponseAt) {
    const took = (+new Date(l.firstResponseAt) - +new Date(l.createdAt)) / 60_000;
    const late = !!l.slaDueAt && +new Date(l.firstResponseAt) > +new Date(l.slaDueAt);
    return { kind: late ? 'late' : 'met', minutes: took } as const;
  }
  if (!l.slaDueAt || (l.stage && l.stage.type !== 'OPEN')) return { kind: 'none', minutes: 0 } as const;
  const left = (+new Date(l.slaDueAt) - now) / 60_000;
  if (left <= 0 || l.slaBreachedAt) return { kind: 'overdue', minutes: -left } as const;
  const window = (+new Date(l.slaDueAt) - +new Date(l.createdAt)) / 60_000;
  return { kind: left <= Math.min(5, window * 0.25) ? 'warning' : 'pending', minutes: left } as const;
}

/** Live first-response SLA status for a lead. */
export function SlaChip({ lead, compact }: { lead: SlaLead; compact?: boolean }) {
  const now = useNow();
  const s = slaState(lead, now);
  if (s.kind === 'none') return compact ? <span className="text-slate-300">—</span> : null;
  const cfg = {
    met: { cls: 'bg-emerald-50 text-emerald-700', icon: CheckCircle2, text: compact ? fmtMins(s.minutes) : `Responded in ${fmtMins(s.minutes)}`, title: 'First response within SLA' },
    late: { cls: 'bg-amber-50 text-amber-700', icon: CheckCircle2, text: compact ? fmtMins(s.minutes) : `Responded late (${fmtMins(s.minutes)})`, title: 'First response after the SLA deadline' },
    pending: { cls: 'bg-sky-50 text-sky-700', icon: Timer, text: `${fmtMins(s.minutes)} left`, title: 'Waiting for first response' },
    warning: { cls: 'bg-amber-100 text-amber-800 animate-pulse', icon: Timer, text: `${fmtMins(s.minutes)} left`, title: 'First response due soon' },
    overdue: { cls: 'bg-rose-50 text-rose-700', icon: AlarmClock, text: `Overdue ${fmtMins(s.minutes)}`, title: 'First-response SLA breached' },
  }[s.kind];
  return (
    <span title={cfg.title} className={clsx('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', cfg.cls)}>
      <cfg.icon size={12} />{cfg.text}
    </span>
  );
}
