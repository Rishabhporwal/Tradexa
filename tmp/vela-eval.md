# Eval: replace StockChart SVG with LuxAlgo Vela (`@luxalgo/vela`)

Date: 2026-11-26 · Evaluator: research subagent · No product code touched, nothing installed.

## 1. Package layout (npm 0.10.19, 2026-11-24)

Monorepo `LuxAlgo/Vela`; published as one package with subpath exports (`sideEffects: false`,
ESM+CJS+d.ts):

| Entry | Contents | Notes |
|---|---|---|
| `@luxalgo/vela` (root) | Headless `Vela` core, `NativeRenderer`, drawings, themes, plugin-SDK re-exports | This is all we need |
| `/workspace` | Full chart-app shell (topbar, symbol search, grid layouts, persisted state) | Vanilla JS; would fight our React UI |
| `/ui` (→ `@luxalgo/vela-ui`) | Component kit (Zag.js menus/dialogs), `createTheme`/`checkTheme` | Only needed if adopting workspace chrome |
| `/plugin` | registerChartType / registerRendererLayer / registerNativeIndicator | Not needed initially |
| `/providers/binance·coinbase·hyperliquid` | Crypto REST+WS feeds | Irrelevant to us (equities) |

- Dependency: only `@luxalgo/vela-ui` (^0.4.5). Unpacked 23.9 MB / 185 files (docs + skills +
  browser bundles inflate it; runtime is the dist chunks).
- Tree-shaking: bundlephobia reports root entry 1.38 MB min / **378 KB gzip**. The headless-core
  entry already includes the renderer + SDK; the workspace adds ~0.5 MB more. Tree-shaking won't
  cut much below that for a real chart — budget ~350–450 KB gzip, client-chunk only.
- SSR: no official Next.js/React docs section. The chart is constructed with a DOM container and
  renders WebGL2 (nativeBackend `auto` → canvas2d fallback). Safe pattern: `'use client'` +
  construct inside `useEffect` / dynamic import; never at module scope. No React bindings ship —
  integration is a thin imperative wrapper (~100–150 lines) we own.

## 2. Data fit (svc-market-data daily bars)

- Simplest path — **offline `data` option**: `new Vela(el, { data: bars, timeframe: 'D' })`.
  No provider, no network; exactly our shape. Bar model: `{ time, open, high, low, close, volume? }`
  with `time` = bar OPEN time in epoch ms (daily bar = 00:00 UTC of its trading day).
  Our `Candle.time` is `'YYYY-MM-DD'` → one `Date.parse(t + 'T00:00:00Z')` map in the wrapper.
- Our `timeframe` values are RANGES (`1d…5y`), not intervals. Map: keep `timeframe: 'D'`, and
  drive range via `bars` count (5y ≈ 1,260 bars) or `visibleRange` presets.
- Alternative: custom `DataProvider` (only `getBars(ticker, timeframe, range)` required) pointing
  the chart at `/api/market-data` — buys chunked deep history + a shared fetch cache. Not needed
  at ≤2k bars; `data:` is simpler and keeps the BFF as the sole fetch path.
- Real-time: live mode needs a provider `subscribe()` (WS) — without it the chart can poll
  `getBars(limit:2)`. We have no intraday stream (Yahoo EOD); skip live or add a slow poll later.
  `live:true` on offline `data` does nothing (documented).

## 3. Feature delta vs current StockChart.tsx (597-line SVG)

Current: candles/line, SMA20/50 + BBands overlays, volume/RSI/MACD sub-pane, hover crosshair +
tooltip, fixed 860px viewBox (text doesn't rescale), no zoom/pan, no log scale, no drawings,
no responsive resizing, indicators precomputed server-side (`/api/technical`).

Vela adds natively (no scripting engine, no Pine): **70+ built-in studies** — SMA/EMA/WMA,
Bollinger Bands (+%B/width), Keltner, Donchian, RSI, MACD, ATR, CCI, VWAP, SuperTrend,
Ichimoku, Pivots, volume profile (verified by grepping the dist: `"Bollinger Bands"`, `"ATR"`,
`"RSI"`, `"MACD"`…). Each with legend row, settings dialog, persistence. Plus: wheel zoom/pan
with momentum, log scale, free-pan, 8 price styles (incl. Heikin Ashi), drawing tools
(trendline/hline/box/…, API or toolbar, per-symbol grouping), responsive canvas resize,
annotations/timeline marks, compare-symbol overlay with % normalization, i18n, PNG export.
Multi-timeframe: per-chart timeframe switching is trivial; true side-by-side multi-TF needs the
workspace grid (or Pine `request.security` — Pine is excluded, see §4).
Performance: native WebGL2 chunked renderer designed for 10k+ bars with background backfill;
750–2,000 daily bars is far below anything it would notice.

What we'd re-do or lose: the quant-signal header card stays (server summary, unchanged); server
indicator series (`/api/technical`) becomes redundant for the chart (Vela computes client-side —
less coupling, but values may differ slightly from svc implementations; the verdict engine's own
math is untouched either way).

## 4. License obligations

- Core: Apache-2.0 **plus a NOTICE-file attribution requirement** (§4(d)): every chart renders a
  small "Vela™" watermark (logomark → velacharts.dev), on by default. We may restyle/reposition it
  to fit the design; may disable it only if an equivalent visible "Vela™" credit (with link)
  appears elsewhere on the same page/screen. Removal/hiding without equivalent notice is not
  permitted. Practically: keep the default watermark, restyle to Tradexa muted text — one line of
  config, zero engineering risk. Ship the NOTICE file with the app's third-party notices.
- `@luxalgo/vela-pinets` (PineTS/Pine runtime) is **AGPL-3.0, licensed separately — EXCLUDED.**
  We use zero scripting engines (all indicators we need are native); nothing pulls it in. Do not
  install `pinets`/`vela-pinets` even as a dev experiment.

## 5. Risk assessment

- Age: repo created 2026-07-13 (~4.5 months old); npm first publish 2026-08-05. Young.
- Velocity: 1,033+ commits, 68 npm releases, **5 releases in the last 5 days**, latest commit
  2026-11-24. Very active — but churns fast: 0.9→0.10 had real breaking changes (kit split into
  `@luxalgo/vela-ui`, theme tokens moved to cascade layers) plus deprecations slated for 0.11.
  Pin exact versions; budget a maintenance pass per minor bump.
- Provenance: built by LuxAlgo (commercial charting vendor) as the OSS core of their product;
  primary author alexgrover + small team, visibly AI-assisted commits. Vendor-backed ≠ abandoned,
  but bus factor is ~1–2.
- Community: 1,549 stars, 316 forks, 70 open issues, 3 npm dependents. Early-adopter stage;
  API stability is the main technical risk, not maintenance death.
- Node constraint: CJS build needs Node ≥20.19/22.12 (ESM import unaffected — we're ESM/Next).
- Bundle: ~378 KB gzip client chunk (vs ~0 KB today; TradingView lightweight-charts ≈ 45 KB is the
  conservative alternative comparator). Lazy-load it so only the symbol page pays.

## 6. Recommendation: INTEGRATE — headless core, not the workspace

For a solo-maintained product the calculus favors integration *because* the wrapper is small and
the payoff is broad (interactivity + 70 indicators + drawings we'd never hand-build in SVG), and
the Apache/NOTICE terms are trivial to satisfy. But it's a real dependency on a 4-month-old 0.x
API — mitigate by keeping the seam narrow.

Which sub-package: **`@luxalgo/vela` root only** (headless `Vela` + native renderer). Skip
`/workspace` and `/ui` — their vanilla chrome clashes with the Tradexa light design language and
duplicates React state; we keep our own toolbar, which already exists.

Rough plan (est. 1–2 focused days):
1. `VelaChart.tsx` client wrapper: dynamic import in `useEffect`, construct `new Vela(el,
   { data: mappedBars, timeframe: 'D', theme: light, nativeBackend: 'auto' })`, destroy on unmount.
2. Map gateway `Candle.time` ('YYYY-MM-DD') → epoch-ms UTC open time; keep the
   `{symbol, count, candles}` envelope read defensive (per platform skill).
3. Wire timeframe buttons → `bars` count / `visibleRange`; drop server indicator fetch for the
   chart, toggle native SMA20/50/BB + RSI/MACD/volume panes via `addNativeIndicator` equivalents.
4. Light theme: pass a theme object or `createTheme` mapped to tokens (bg #f7f7f8, text #0a0b0d,
   accent #0052ff interaction-only, up=emerald-600/down=rose-600); validate with `checkTheme`.
   Keep the Vela watermark, restyled to muted text.
5. Ship behind a chart-engine flag for one cycle; keep `StockChart.tsx` untouched as fallback.
6. Pin `@luxalgo/vela` to an exact version; re-check the upgrading doc on each bump.

Cost/benefit, honestly: current chart works and is debt-free but is feature-frozen (no zoom,
fixed width, hand-rolled everything). Vela buys a professional chart for ~380 KB gzip + a
0.x-churn maintenance tax. Given LuxAlgo's commercial stake and daily commits, the risk is
acceptable with the wrapper seam above; if the dependency feels too hot later, the fallback
chart remains one flag away.

## Sources

- github.com/LuxAlgo/Vela (README, tree; repo API: stars/forks/commits/releases, 2026-11-25 data)
- npmjs.com/package/@luxalgo/vela + registry.npmjs.org (versions, unpacked size, exports, deps)
- bundlephobia.com/api/size (@luxalgo/vela 0.10.19, @luxalgo/vela-ui 0.4.5)
- Vela docs (raw.githubusercontent.com/LuxAlgo/Vela/main/docs/user/): quickstart.md, options.md,
  installation.md, faq.md, data-providers.md, upgrading.md; skills/using-vela-data-providers/SKILL.md
- npm tarball 0.10.19 inspected directly (exports map, dist chunk contents, native indicator
  strings, NOTICE/attribution terms) — scratch copy at ~/.hermes/cache/scratch/vela-pkg
- Local: src/components/charts/StockChart.tsx, src/types/index.ts, src/app/api/market-data/route.ts
