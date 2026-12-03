import { useSyncExternalStore } from 'react';

export type ThemePref = 'light' | 'dark' | 'system';
const KEY = 'lo_theme';
const media = () => window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();

export function getPref(): ThemePref {
  try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; }
}
export const resolve = (p: ThemePref) => (p === 'system' ? (media().matches ? 'dark' : 'light') : p);

function apply() {
  const dark = resolve(getPref()) === 'dark';
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0a0e18' : '#f8fafc');
  listeners.forEach((l) => l());
}
export function setPref(p: ThemePref) {
  try { p === 'system' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, p); } catch { /* storage blocked */ }
  apply();
}
media().addEventListener('change', () => { if (getPref() === 'system') apply(); });

const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };
/** Current preference + resolved theme; re-renders on change. */
export function useTheme() {
  const pref = useSyncExternalStore(subscribe, getPref);
  const theme = useSyncExternalStore(subscribe, () => resolve(getPref()));
  return { pref, theme, setPref } as const;
}
