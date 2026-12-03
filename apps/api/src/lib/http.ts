export class HttpError extends Error {
  constructor(public statusCode: number, message: string, public details?: unknown) {
    super(message);
  }
}
export const notFound = (what = 'Resource') => new HttpError(404, `${what} not found`);
export const forbidden = (msg = 'You do not have permission to do this') => new HttpError(403, msg);

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try { return JSON.parse(raw) as T; } catch { return fallback; }
}

export function tagsToArray(tags: string | null | undefined): string[] {
  return (tags ?? '').split(',').map((t) => t.trim()).filter(Boolean);
}
export function tagsToString(tags: string[] | string | undefined | null): string {
  const arr = Array.isArray(tags) ? tags : tagsToArray(tags);
  return Array.from(new Set(arr.map((t) => t.trim()).filter(Boolean))).join(',');
}

/**
 * One CSV cell. Text that a spreadsheet would run as a formula (=, @, tab/CR, or +/- followed by more than a
 * number) is prefixed with ' — lead data comes from public forms, so an export must never execute it (CSV injection).
 */
export function csvCell(v: unknown) {
  let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  if (typeof v === 'string' && (/^[=@\t\r]/.test(s) || /^[+-](?![\d\s.()]*$)/.test(s))) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: Record<string, unknown>[], columns: string[]): string {
  return [columns.join(','), ...rows.map((r) => columns.map((c) => csvCell(r[c])).join(','))].join('\n');
}
