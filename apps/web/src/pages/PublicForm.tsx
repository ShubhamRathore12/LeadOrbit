import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2 } from 'lucide-react';
import { api } from '../lib/api';
import { PageLoader, Spinner } from '../components/ui';
import type { FormField } from '../lib/types';

export default function PublicForm() {
  const { id } = useParams();
  const embed = new URLSearchParams(location.search).has('embed');
  const { data, isLoading, error } = useQuery({ queryKey: ['public-form', id], queryFn: () => api<{ title: string; description: string | null; fields: FormField[]; companyName: string }>(`/public/forms/${id}`), retry: false });
  const [values, setValues] = useState<Record<string, string>>({});
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [err, setErr] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setState('busy'); setErr('');
    try {
      const utm = Object.fromEntries([...new URLSearchParams(location.search)].filter(([k]) => k.startsWith('utm_')));
      await api(`/public/forms/${id}/submit`, { method: 'POST', body: { ...values, _utm: utm } });
      setState('done');
    } catch (e) { setErr((e as Error).message); setState('idle'); }
  };

  if (isLoading) return <PageLoader />;
  if (error || !data) return <div className="flex h-full items-center justify-center text-slate-500">This form is not available.</div>;

  return (
    <div className={embed ? 'p-2' : 'flex min-h-full items-center justify-center bg-gradient-to-br from-indigo-50 via-white to-sky-50 p-4'}>
      <div className="w-full max-w-md rounded-2xl bg-white p-7 shadow-xl ring-1 ring-slate-200">
        {state === 'done' ? (
          <div className="py-10 text-center">
            <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-500" />
            <h2 className="mt-3 text-xl font-semibold">Thank you!</h2>
            <p className="mt-1 text-slate-500">We've received your details and will be in touch shortly.</p>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div><p className="text-xs font-semibold uppercase tracking-wide text-brand-600">{data.companyName}</p><h1 className="mt-1 text-2xl font-semibold tracking-tight">{data.title}</h1>{data.description && <p className="mt-1 text-sm text-slate-500">{data.description}</p>}</div>
            {data.fields.map((f) => (
              <label key={f.name} className="block">
                <span className="label">{f.label}{f.required && <span className="text-rose-500"> *</span>}</span>
                {f.type === 'textarea'
                  ? <textarea className="input" rows={3} required={f.required} value={values[f.name] ?? ''} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
                  : <input className="input" type={f.type} required={f.required} value={values[f.name] ?? ''} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />}
              </label>
            ))}
            <input type="text" name="_hp" tabIndex={-1} autoComplete="off" className="hidden" onChange={(e) => setValues({ ...values, _hp: e.target.value })} />
            {err && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
            <button className="btn-primary w-full py-2.5" disabled={state === 'busy'}>{state === 'busy' ? <Spinner className="text-white" /> : 'Submit'}</button>
            {!embed && <p className="text-center text-[11px] text-slate-400">Powered by LeadOrbit</p>}
          </form>
        )}
      </div>
    </div>
  );
}
