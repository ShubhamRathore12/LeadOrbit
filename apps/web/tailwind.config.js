/** @type {import('tailwindcss').Config} */
import colors from 'tailwindcss/colors';
import plugin from 'tailwindcss/plugin';

// ---------------------------------------------------------------------------
// Theme engine
// Neutrals (slate) are CSS variables that flip in dark mode, so every existing
// `bg-slate-50 / text-slate-700 / ring-slate-200` adapts automatically.
// `ink` is an always-dark scale for the sidebar, code blocks and overlays.
// Tinted badges (bg-emerald-50 + text-emerald-700 …) get dark equivalents below.
// ---------------------------------------------------------------------------
const brand = { 50: '#eef2ff', 100: '#e0e7ff', 200: '#c7d2fe', 300: '#a5b4fc', 400: '#818cf8', 500: '#6366f1', 600: '#4f46e5', 700: '#4338ca', 800: '#3730a3', 900: '#312e81', 950: '#1e1b4b' };
const SHADES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
const darkSlate = { 50: '#0a0e18', 100: '#182033', 200: '#253047', 300: '#36425c', 400: '#5d6982', 500: '#8791a8', 600: '#a6aec0', 700: '#c5cbd8', 800: '#dee2ea', 900: '#eef1f6', 950: '#f8fafc' };
const SURFACE = { light: '#ffffff', dark: '#111827' };

const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`; };
const mix = (a, b, t) => { const A = rgb(a).split(' ').map(Number), B = rgb(b).split(' ').map(Number); return `rgb(${A.map((v, i) => Math.round(v * t + B[i] * (1 - t))).join(' ')})`; };
const esc = (s) => s.replace('/', '\\/');

const themePlugin = plugin(({ addBase }) => {
  const light = { '--surface': rgb(SURFACE.light) }, dark = { '--surface': rgb(SURFACE.dark) };
  for (const s of SHADES) { light[`--slate-${s}`] = rgb(colors.slate[s]); dark[`--slate-${s}`] = rgb(darkSlate[s]); }
  const base = { ':root': light, '.dark': { ...dark, colorScheme: 'dark' } };

  // Dark-mode remap for tinted UI (badges, alerts, KPI icons, selected rows)
  const hues = { red: colors.red, rose: colors.rose, orange: colors.orange, amber: colors.amber, yellow: colors.yellow, lime: colors.lime, green: colors.green, emerald: colors.emerald, teal: colors.teal, cyan: colors.cyan, sky: colors.sky, blue: colors.blue, indigo: colors.indigo, violet: colors.violet, purple: colors.purple, fuchsia: colors.fuchsia, pink: colors.pink, brand };
  for (const [h, p] of Object.entries(hues)) {
    const tint = { 50: 0.13, 100: 0.2, 200: 0.3 };
    for (const [s, t] of Object.entries(tint)) {
      const bg = mix(p[500], SURFACE.dark, t);
      base[`.dark .bg-${h}-${s}, .dark .hover\\:bg-${h}-${s}:hover`] = { backgroundColor: bg };
      base[`.dark .border-${h}-${s}`] = { borderColor: mix(p[500], SURFACE.dark, 0.35) };
      base[`.dark .ring-${h}-${s}`] = { '--tw-ring-color': mix(p[500], SURFACE.dark, 0.4) };
    }
    base[`.dark .${esc(`bg-${h}-50/40`)}`] = { backgroundColor: mix(p[500], SURFACE.dark, 0.08) };
    const text = { 600: 400, 700: 300, 800: 200, 900: 100 };
    for (const [s, to] of Object.entries(text)) base[`.dark .text-${h}-${s}, .dark .group:hover .group-hover\\:text-${h}-${s}, .dark .hover\\:text-${h}-${s}:hover`] = { color: p[to] };
  }
  addBase(base);
});

const slateVars = Object.fromEntries(SHADES.map((s) => [s, `rgb(var(--slate-${s}) / <alpha-value>)`]));

export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: { sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'] },
      colors: {
        brand,
        slate: slateVars,
        surface: 'rgb(var(--surface) / <alpha-value>)',
        ink: { 50: '#f8fafc', 100: '#e2e8f0', 300: '#94a3b8', 700: '#1e2538', 800: '#151b2e', 900: '#0f1424', 950: '#090c16' },
      },
      boxShadow: {
        card: '0 1px 2px rgb(16 24 40 / .04), 0 1px 3px rgb(16 24 40 / .05)',
        pop: '0 12px 32px -8px rgb(16 24 40 / .18), 0 4px 8px -4px rgb(16 24 40 / .08)',
        brand: '0 1px 2px rgb(79 70 229 / .25), 0 4px 12px -2px rgb(79 70 229 / .35)',
      },
    },
  },
  plugins: [themePlugin],
};
