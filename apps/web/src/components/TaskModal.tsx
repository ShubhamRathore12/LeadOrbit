import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { patch, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useUsers } from '../lib/hooks';
import { toLocalInput } from '../lib/format';
import { Field, Modal } from './ui';
import type { Task } from '../lib/types';

export default function TaskModal({ open, onClose, leadId, task, defaultAssigneeId }: { open: boolean; onClose: () => void; leadId?: string; task?: Task; defaultAssigneeId?: string | null }) {
  const qc = useQueryClient();
  const { user, can } = useAuth();
  const { data: users } = useUsers();
  const [f, setF] = useState({ title: '', type: 'CALL', priority: 'MEDIUM', dueAt: '', description: '', assigneeId: '' });
  useEffect(() => {
    if (!open) return;
    const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(10, 0, 0, 0);
    setF(task
      ? { title: task.title, type: task.type, priority: task.priority, dueAt: toLocalInput(new Date(task.dueAt)), description: task.description ?? '', assigneeId: task.assigneeId }
      : { title: '', type: 'CALL', priority: 'MEDIUM', dueAt: toLocalInput(tomorrow), description: '', assigneeId: defaultAssigneeId || user!.id });
  }, [open, task, defaultAssigneeId, user]);

  const save = useMutation({
    mutationFn: () => {
      const body = { ...f, dueAt: new Date(f.dueAt).toISOString(), ...(task ? {} : { leadId: leadId ?? null }) };
      return task ? patch(`/tasks/${task.id}`, body) : post('/tasks', body);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['tasks'] }); qc.invalidateQueries({ queryKey: ['activities'] }); toast.success(task ? 'Task updated' : 'Task scheduled'); onClose(); },
  });
  const set = (k: string) => (e: React.ChangeEvent<any>) => setF((p) => ({ ...p, [k]: e.target.value }));

  return (
    <Modal open={open} onClose={onClose} title={task ? 'Edit task' : 'Schedule task'}
      footer={<><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" form="task-form" disabled={save.isPending}>{task ? 'Save' : 'Schedule'}</button></>}>
      <form id="task-form" className="grid grid-cols-2 gap-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <Field label="Title *" className="col-span-2"><input className="input" required autoFocus value={f.title} onChange={set('title')} placeholder="Call to discuss pricing" /></Field>
        <Field label="Type"><select className="input" value={f.type} onChange={set('type')}>{['CALL', 'EMAIL', 'MEETING', 'FOLLOW_UP'].map((t) => <option key={t} value={t}>{t.replace('_', ' ').toLowerCase()}</option>)}</select></Field>
        <Field label="Priority"><select className="input" value={f.priority} onChange={set('priority')}>{['LOW', 'MEDIUM', 'HIGH'].map((t) => <option key={t} value={t}>{t.toLowerCase()}</option>)}</select></Field>
        <Field label="Due *"><input className="input" type="datetime-local" required value={f.dueAt} onChange={set('dueAt')} /></Field>
        {can('ADMIN', 'MANAGER') ? (
          <Field label="Assignee"><select className="input" value={f.assigneeId} onChange={set('assigneeId')}>{users?.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        ) : <div />}
        <Field label="Notes" className="col-span-2"><textarea className="input" rows={3} value={f.description} onChange={set('description')} /></Field>
      </form>
    </Modal>
  );
}
