import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Calendar, Check, Mail, Pencil, Phone, Trash2, Users } from 'lucide-react';
import { del, patch } from '../lib/api';
import { dueLabel, fullName } from '../lib/format';
import type { Task } from '../lib/types';

const icons: Record<string, any> = { CALL: Phone, EMAIL: Mail, MEETING: Users, FOLLOW_UP: Calendar };
const prio: Record<string, string> = { HIGH: 'bg-rose-500', MEDIUM: 'bg-amber-400', LOW: 'bg-slate-300' };

export default function TaskRow({ task, onEdit, showLead = true, showAssignee = false }: { task: Task; onEdit: (t: Task) => void; showLead?: boolean; showAssignee?: boolean }) {
  const qc = useQueryClient();
  const refresh = () => { qc.invalidateQueries({ queryKey: ['tasks'] }); qc.invalidateQueries({ queryKey: ['activities'] }); };
  const toggle = useMutation({ mutationFn: () => patch(`/tasks/${task.id}`, { status: task.status === 'OPEN' ? 'DONE' : 'OPEN' }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: () => del(`/tasks/${task.id}`), onSuccess: refresh });
  const done = task.status === 'DONE';
  const overdue = !done && new Date(task.dueAt) < new Date();
  const Icon = icons[task.type] ?? Calendar;
  return (
    <div className="group flex items-start gap-3 px-4 py-3 hover:bg-slate-50/70">
      <button onClick={() => toggle.mutate()} disabled={toggle.isPending} aria-label={done ? 'Reopen task' : 'Complete task'}
        className={clsx('mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 transition', done ? 'border-emerald-500 bg-emerald-500 text-white' : 'border-slate-300 hover:border-emerald-500')}>
        {done && <Check size={12} strokeWidth={3} />}
      </button>
      <div className="min-w-0 flex-1">
        <p className={clsx('text-sm font-medium', done && 'text-slate-400 line-through')}>{task.title}</p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
          <span className="flex items-center gap-1"><Icon size={12} />{task.type.replace('_', ' ').toLowerCase()}</span>
          <span className={clsx(overdue && 'font-medium text-rose-600')}>{overdue ? 'Overdue · ' : ''}{dueLabel(task.dueAt)}</span>
          <span className="flex items-center gap-1"><i className={clsx('h-1.5 w-1.5 rounded-full', prio[task.priority])} />{task.priority.toLowerCase()}</span>
          {showLead && task.lead && <Link to={`/leads/${task.lead.id}`} className="font-medium text-brand-600 hover:underline">{fullName(task.lead)}{task.lead.company ? ` · ${task.lead.company}` : ''}</Link>}
          {showAssignee && <span>→ {task.assignee.name}</span>}
        </div>
        {task.description && <p className="mt-1 text-xs text-slate-500">{task.description}</p>}
      </div>
      <div className="flex gap-0.5 opacity-0 transition group-hover:opacity-100">
        {task.lead?.phone && task.type === 'CALL' && !done && <a href={`tel:${task.lead.phone}`} className="btn-ghost p-1.5" title="Call"><Phone size={14} /></a>}
        <button className="btn-ghost p-1.5" onClick={() => onEdit(task)} title="Edit"><Pencil size={14} /></button>
        <button className="btn-ghost p-1.5 hover:text-red-600" onClick={() => confirm('Delete this task?') && remove.mutate()} title="Delete"><Trash2 size={14} /></button>
      </div>
    </div>
  );
}
