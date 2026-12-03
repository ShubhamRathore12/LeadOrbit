import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Bell, CheckCheck, CheckSquare, MessageCircle, UserPlus } from 'lucide-react';
import { get, post } from '../lib/api';
import { ago } from '../lib/format';
import type { Notification } from '../lib/types';

const icons: Record<string, any> = { LEAD_ASSIGNED: UserPlus, WHATSAPP: MessageCircle, TASK_DUE: CheckSquare, TASK_ASSIGNED: CheckSquare };

export default function NotificationBell() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['notifications'], queryFn: () => get<{ items: Notification[]; unread: number }>('/notifications'), refetchInterval: 20_000 });
  const readAll = useMutation({ mutationFn: () => post('/notifications/read-all'), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  const readOne = useMutation({ mutationFn: (id: string) => post(`/notifications/${id}/read`), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });

  // Desktop notification when new unread items arrive
  const prevUnread = useRef<number | null>(null);
  useEffect(() => {
    if (data === undefined) return;
    if (prevUnread.current !== null && data.unread > prevUnread.current && 'Notification' in window && window.Notification.permission === 'granted' && document.hidden) {
      const n = data.items.find((i) => !i.read);
      if (n) new window.Notification(n.title, { body: n.body ?? undefined, icon: '/logo.svg' });
    }
    prevUnread.current = data.unread;
  }, [data]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  return (
    <div ref={ref} className="relative">
      <button onClick={() => { setOpen((o) => !o); if ('Notification' in window && window.Notification.permission === 'default') window.Notification.requestPermission(); }}
        className="relative rounded-lg p-2 text-indigo-100/80 hover:bg-white/10 hover:text-white" aria-label="Notifications">
        <Bell size={18} />
        {!!data?.unread && <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">{data.unread > 99 ? '99+' : data.unread}</span>}
      </button>
      {open && (
        <div className="fixed left-3 top-16 z-50 w-[360px] max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl bg-surface text-slate-800 shadow-pop ring-1 ring-slate-200 lg:left-[244px] lg:top-4">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <p className="font-semibold">Notifications</p>
            {!!data?.unread && <button className="btn-ghost btn-sm" onClick={() => readAll.mutate()}><CheckCheck size={14} /> Mark all read</button>}
          </div>
          <div className="max-h-[420px] overflow-y-auto">
            {!data?.items.length && <p className="px-4 py-10 text-center text-sm text-slate-400">You're all caught up</p>}
            {data?.items.map((n) => {
              const Icon = icons[n.type] ?? Bell;
              return (
                <button key={n.id} onClick={() => { if (!n.read) readOne.mutate(n.id); if (n.link) nav(n.link); setOpen(false); }}
                  className={clsx('flex w-full gap-3 border-b border-slate-50 px-4 py-3 text-left hover:bg-slate-50', !n.read && 'bg-brand-50/50')}>
                  <span className={clsx('mt-0.5 rounded-full p-1.5', n.type === 'WHATSAPP' ? 'bg-green-100 text-green-700' : n.type.startsWith('TASK') ? 'bg-amber-100 text-amber-700' : 'bg-indigo-100 text-indigo-700')}><Icon size={14} /></span>
                  <div className="min-w-0 flex-1">
                    <p className={clsx('text-sm', !n.read && 'font-semibold')}>{n.title}</p>
                    {n.body && <p className="truncate text-xs text-slate-500">{n.body}</p>}
                    <p className="mt-0.5 text-[11px] text-slate-400">{ago(n.createdAt)}</p>
                  </div>
                  {!n.read && <span className="mt-2 h-2 w-2 rounded-full bg-brand-600" />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
