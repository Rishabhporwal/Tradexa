/**
 * Tradexa light theme for the Vela chart engine (@luxalgo/vela, pinned 0.10.19).
 *
 * Mapped to the platform's 2026 light design tokens (see apexmarket-platform skill):
 *   page bg #f7f7f8 · ink #0a0b0d · muted #5b616e · accent #0052ff (interaction-only)
 *   up = emerald-600 · down = rose-600 · borders rgba(91,97,110,0.2)
 *
 * The theme is built with `createTheme` re-exported from the Vela ROOT entry
 * (`@luxalgo/vela`) — never `/workspace` or `/ui` subpaths. Imported lazily: this
 * module must only be loaded client-side (it is imported inside useEffect in
 * VelaChart.tsx, never at module scope of a server-rendered file).
 *
 * The default small "Vela™" watermark stays enabled per the Apache-2.0 NOTICE
 * attribution requirement — do not hide it.
 */
import type { ThemeInput, UiTheme } from '@luxalgo/vela';

export const TRADEXA_THEME_INPUT: ThemeInput = {
  base: 'light',
  colors: {
    background: '#f7f7f8',
    text: '#0a0b0d',
    grid: '#e4e7ec',
    border: 'rgba(91, 97, 110, 0.2)',
    up: '#059669', // emerald-600
    down: '#e11d48', // rose-600
    accent: '#0052ff',
  },
  font: "'DM Sans', ui-sans-serif, system-ui, sans-serif",
};

let cached: UiTheme | null = null;

/** Build (and cache) the Tradexa Vela theme. Client-side only. */
export async function getTradexaTheme(): Promise<UiTheme> {
  if (cached) return cached;
  const vela = await import('@luxalgo/vela');
  // Validate the input against Vela's theme schema; log issues so token typos
  // surface in the console instead of silently rendering off-brand colors.
  const issues = vela.checkTheme(TRADEXA_THEME_INPUT);
  if (issues.length > 0 && process.env.NODE_ENV !== 'production') {
    console.warn('[VelaChart] theme issues:', issues);
  }
  cached = vela.createTheme(TRADEXA_THEME_INPUT);
  return cached;
}
