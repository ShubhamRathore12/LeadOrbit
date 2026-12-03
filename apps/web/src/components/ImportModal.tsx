import { useState } from 'react';
import Papa from 'papaparse';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Upload } from 'lucide-react';
import { post } from '../lib/api';
import { Modal } from './ui';
import { useCustomFields } from '../lib/hooks';

const BASE_TARGETS = ['', 'firstName', 'lastName', 'email', 'phone', 'company', 'jobTitle', 'city', 'country', 'website', 'source', 'campaign', 'value', 'tags', 'stage', 'ownerEmail'];
const guess = (h: string) => {
  const n = h.toLowerCase().replace(/[^a-z]/g, '');
  const map: Record<string, string> = { firstname: 'firstName', first: 'firstName', name: 'firstName', fullname: 'firstName', lastname: 'lastName', surname: 'lastName', last: 'lastName', email: 'email', emailaddress: 'email', mail: 'email', phone: 'phone', mobile: 'phone', phonenumber: 'phone', contact: 'phone', company: 'company', organization: 'company', organisation: 'company', jobtitle: 'jobTitle', title: 'jobTitle', designation: 'jobTitle', city: 'city', country: 'country', website: 'website', source: 'source', leadsource: 'source', campaign: 'campaign', value: 'value', dealvalue: 'value', amount: 'value', tags: 'tags', stage: 'stage', status: 'stage' };
  return map[n] ?? '';
};

export default function ImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: customFields } = useCustomFields();
  const TARGETS = [...BASE_TARGETS, ...(customFields ?? []).map((c) => `custom.${c.key}`)];
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [onDuplicate, setOnDuplicate] = useState<'skip' | 'update'>('skip');
  const [result, setResult] = useState<any>(null);

  const reset = () => { setRows([]); setHeaders([]); setMapping({}); setResult(null); };
  const close = () => { reset(); onClose(); };

  const onFile = (file: File) => {
    Papa.parse<Record<string, string>>(file, {
      header: true, skipEmptyLines: true,
      complete: (res) => {
        const hs = res.meta.fields ?? [];
        setHeaders(hs); setRows(res.data);
        setMapping(Object.fromEntries(hs.map((h) => [h, guess(h) || (customFields ?? []).find((c) => c.label.toLowerCase() === h.toLowerCase() || c.key === h.toLowerCase())?.key.replace(/^/, 'custom.') || ''])));
      },
      error: (e) => toast.error(e.message),
    });
  };

  const run = useMutation({
    mutationFn: () => {
      const mapped = rows.map((r) => {
        const o: Record<string, string> = {};
        for (const h of headers) if (mapping[h] && r[h]) o[mapping[h]] = r[h];
        if (o.firstName && !o.lastName && o.firstName.includes(' ') && !Object.values(mapping).includes('lastName')) {
          const [first, ...rest] = o.firstName.split(/\s+/); o.firstName = first; o.lastName = rest.join(' ');
        }
        return o;
      });
      return post('/leads/import', { rows: mapped, onDuplicate });
    },
    onSuccess: (r) => { setResult(r); qc.invalidateQueries({ queryKey: ['leads'] }); qc.invalidateQueries({ queryKey: ['facets'] }); toast.success(`Imported ${r.created} new lead(s)`); },
  });

  const hasName = Object.values(mapping).includes('firstName');

  return (
    <Modal open={open} onClose={close} size="lg" title="Import leads from CSV"
      footer={result ? <button className="btn-primary" onClick={close}>Done</button> : rows.length > 0 && (
        <><button className="btn-secondary" onClick={reset}>Choose another file</button>
          <button className="btn-primary" disabled={!hasName || run.isPending} onClick={() => run.mutate()}>{run.isPending ? 'Importing…' : `Import ${rows.length} rows`}</button></>
      )}>
      {result ? (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-3 text-center">
            {[['Created', result.created, 'text-emerald-600'], ['Updated', result.updated, 'text-sky-600'], ['Skipped', result.skipped, 'text-slate-500']].map(([l, v, c]) => (
              <div key={l} className="rounded-xl bg-slate-50 p-4"><p className={`text-2xl font-semibold ${c}`}>{v}</p><p className="text-xs text-slate-500">{l}</p></div>
            ))}
          </div>
          {result.errors.length > 0 && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700"><p className="font-medium">{result.errors.length} row(s) failed</p><ul className="mt-1 list-inside list-disc text-xs">{result.errors.slice(0, 10).map((e: any) => <li key={e.row}>Row {e.row}: {e.error}</li>)}</ul></div>}
        </div>
      ) : !rows.length ? (
        <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-200 px-6 py-12 text-center hover:border-brand-500 hover:bg-brand-50/30">
          <Upload className="mb-2 text-slate-400" />
          <p className="font-medium">Drop a CSV file or click to browse</p>
          <p className="mt-1 text-sm text-slate-500">First row must contain column headers. Up to 5,000 rows.</p>
          <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} />
        </label>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-slate-600">Map your CSV columns to lead fields. <span className="text-slate-400">({rows.length} rows detected)</span></p>
          <div className="divide-y divide-slate-100 rounded-lg ring-1 ring-slate-200">
            {headers.map((h) => (
              <div key={h} className="flex items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{h}</p><p className="truncate text-xs text-slate-400">e.g. {rows[0]?.[h] || '—'}</p></div>
                <select className="input w-44" value={mapping[h]} onChange={(e) => setMapping({ ...mapping, [h]: e.target.value })}>
                  {TARGETS.map((t) => <option key={t} value={t}>{t || '— skip —'}</option>)}
                </select>
              </div>
            ))}
          </div>
          {!hasName && <p className="text-sm text-amber-700">Map at least one column to <b>firstName</b>.</p>}
          <div className="flex items-center gap-4 text-sm">
            <span className="text-slate-600">If email/phone already exists:</span>
            <label className="flex items-center gap-1.5"><input type="radio" checked={onDuplicate === 'skip'} onChange={() => setOnDuplicate('skip')} /> Skip</label>
            <label className="flex items-center gap-1.5"><input type="radio" checked={onDuplicate === 'update'} onChange={() => setOnDuplicate('update')} /> Update existing</label>
          </div>
        </div>
      )}
    </Modal>
  );
}
