import { format, formatDistanceToNowStrict, isToday, isTomorrow, isYesterday } from 'date-fns';

let currency = 'INR';
export const setCurrency = (c: string) => { currency = c || 'INR'; };
export function money(n: number, compact = false) {
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', { style: 'currency', currency, maximumFractionDigits: 0, notation: compact ? 'compact' : 'standard' }).format(n || 0);
}
export const fullName = (l: { firstName: string; lastName?: string | null }) => `${l.firstName} ${l.lastName ?? ''}`.trim();
export const initials = (name: string) => name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
export const ago = (d?: string | null) => (d ? formatDistanceToNowStrict(new Date(d), { addSuffix: true }) : '—');
export function dueLabel(d: string) {
  const date = new Date(d);
  const time = format(date, 'h:mm a');
  if (isToday(date)) return `Today, ${time}`;
  if (isTomorrow(date)) return `Tomorrow, ${time}`;
  if (isYesterday(date)) return `Yesterday, ${time}`;
  return format(date, 'd MMM, h:mm a');
}
export const dateTime = (d: string) => format(new Date(d), 'd MMM yyyy, h:mm a');
export const toLocalInput = (d: Date) => format(d, "yyyy-MM-dd'T'HH:mm");
export function scoreTone(score: number) {
  if (score >= 60) return { label: 'Hot', cls: 'bg-rose-50 text-rose-700 ring-rose-200' };
  if (score >= 30) return { label: 'Warm', cls: 'bg-amber-50 text-amber-700 ring-amber-200' };
  return { label: 'Cold', cls: 'bg-sky-50 text-sky-700 ring-sky-200' };
}
