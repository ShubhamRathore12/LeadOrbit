import { parseJson } from './http.js';
/** Reads a lead attribute, including `custom.<key>` custom fields. */
export function leadField(lead: Record<string, any>, field: string): string {
  let raw: unknown;
  if (field.startsWith('custom.')) raw = parseJson<Record<string, unknown>>(lead.custom, {})[field.slice(7)];
  else raw = lead[field];
  return raw === null || raw === undefined ? '' : String(raw);
}
