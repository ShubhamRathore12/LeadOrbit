import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { CheckSquare, Plus } from 'lucide-react';
import { get, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useUsers } from '../lib/hooks';
import { Empty, PageHeader, PageLoader } from '../components/ui';
import TaskModal from '../components/TaskModal';
import TaskRow from '../components/TaskRow';
import type { Task } from '../lib/types';

const buckets = [
  { id: 'overdue', label: 'Overdue' }, { id: 'today', label: 'Today' }, { id: 'upcoming', label: 'Upcoming' }, { id: 'all', label: 'All open' }, { id: 'done', label: 'Completed' },
] as const;

export default function Tasks() {
  const { can } = useAuth();
  const { data: users } = useUsers();
  const [bucket, setBucket] = useState<(typeof buckets)[number]['id']>('today');
  const [scope, setScope] = useState<'mine' | 'all'>('mine');
  const [assigneeId, setAssigneeId] = useState('');
  const [modal, setModal] = useState<{ open: boolean; task?: Task }>({ open: false });
  const params = { scope, assigneeId, bucket: bucket === 'done' ? 'all' : bucket, status: bucket === 'done' ? 'DONE' : 'OPEN' };
  const { data, isLoading } = useQuery({ queryKey: ['tasks', params], queryFn: () => get<Task[]>(`/tasks${qs(params)}`) });
  const { data: summary } = useQuery({ queryKey: ['tasks', 'summary'], queryFn: () => get<Record<string, number>>('/tasks/summary') });

  return (
    <>
      <PageHeader title="Tasks" subtitle="Your follow-ups, calls and meetings"
        actions={<>
          {can('ADMIN', 'MANAGER') && <>
            <select className="input w-auto" value={scope} onChange={(e) => setScope(e.target.value as any)}><option value="mine">My tasks</option><option value="all">Team tasks</option></select>
            {scope === 'all' && <select className="input w-auto" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}><option value="">Everyone</option>{users?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>}
          </>}
          <button className="btn-primary" onClick={() => setModal({ open: true })}><Plus size={16} /> New task</button>
        </>} />
      <div className="mb-4 flex flex-wrap gap-2">
        {buckets.map((b) => {
          const count = scope === 'mine' ? summary?.[b.id] : undefined;
          return (
            <button key={b.id} onClick={() => setBucket(b.id)}
              className={clsx('flex items-center gap-2 rounded-full px-3.5 py-1.5 text-sm font-medium ring-1 transition', bucket === b.id ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-600 ring-slate-200 hover:ring-slate-300')}>
              {b.label}{count !== undefined && <span className={clsx('rounded-full px-1.5 text-xs', b.id === 'overdue' && count ? 'bg-rose-500 text-white' : bucket === b.id ? 'bg-white/20' : 'bg-slate-100')}>{count}</span>}
            </button>
          );
        })}
      </div>
      <div className="card divide-y divide-slate-100">
        {isLoading ? <PageLoader /> : !data?.length ? (
          <Empty icon={<CheckSquare />} title={bucket === 'overdue' ? 'Nothing overdue — nice work!' : 'No tasks here'} hint="Tasks are created manually, from a lead page, or automatically by automations." />
        ) : data.map((t) => <TaskRow key={t.id} task={t} showAssignee={scope === 'all'} onEdit={(task) => setModal({ open: true, task })} />)}
      </div>
      <TaskModal open={modal.open} task={modal.task} onClose={() => setModal({ open: false })} />
    </>
  );
}
