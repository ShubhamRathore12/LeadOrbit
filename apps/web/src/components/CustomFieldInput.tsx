import type { CustomField } from '../lib/types';

export function CustomFieldInput({ field, value, onChange }: { field: CustomField; value: any; onChange: (v: any) => void }) {
  switch (field.type) {
    case 'select':
      return <select className="input" value={value ?? ''} onChange={(e) => onChange(e.target.value)} required={field.required}><option value="">—</option>{field.options.map((o) => <option key={o}>{o}</option>)}</select>;
    case 'checkbox':
      return <label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} /> Yes</label>;
    case 'textarea':
      return <textarea className="input" rows={2} value={value ?? ''} onChange={(e) => onChange(e.target.value)} required={field.required} />;
    default:
      return <input className="input" type={field.type === 'number' ? 'number' : field.type === 'date' ? 'date' : 'text'} value={value ?? ''} onChange={(e) => onChange(e.target.value)} required={field.required} />;
  }
}

export function formatCustom(field: CustomField, value: any) {
  if (value === undefined || value === null || value === '') return null;
  if (field.type === 'checkbox') return value ? 'Yes' : 'No';
  if (field.type === 'date') { const d = new Date(value); return isNaN(+d) ? String(value) : d.toLocaleDateString(); }
  return String(value);
}
