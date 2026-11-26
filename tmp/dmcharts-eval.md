# DM Charts (dmcharts.com) — Clean-Room Evaluation for Tradexa

Date: 2026-11-26 · Method: public pages only (homepage, feature pages, /learn guides) ·
No code, design, or assets copied — concepts/UX patterns only.

## What DM Charts is
Free browser charting platform by DerivativesMonkey. Crypto-first order flow (footprint,
book heatmap, DOM, CVD) plus regular charts for stocks/FX/commodities. No account; layouts
persist in the browser. Their own FAQ: order flow is **crypto perps/spot only — "Stocks, FX
and commodities have regular charts"** (dmcharts.com/order-flow-platform).

## 1. Feature inventory vs our data (daily/hourly OHLCV, no L2/tape)

| Feature | What it needs | Feasible for us? |
|---|---|---|
| Footprint chart (buy/sell vol per price inside each candle) | Trade-level tape with aggressor-side classification; their guide admits best detail is 1–15min tick data | **NO.** Not approximable honestly from OHLCV; stock tick data is a paid feed. Skip. |
| Order-book heatmap / DOM ladder | Live + historical L2 depth snapshots | **NO.** We have zero depth data. Their own guide flags spoofing: walls cancel before price arrives — low value for daily-bar research anyway. |
| CVD (cumulative volume delta) | Per-trade aggressor side (market buy vs sell) | **NO for true CVD.** OHLCV proxy (up/down volume, OBV/CMF-style) exists but is a different, weaker signal — only worth it if labeled as such. |
| Volume profile (POC, VAH/VAL, HVN/LVN) | Only price-range + volume per bar | **YES.** Standard approximation: spread each bar's volume uniformly across its H–L range. Session/visible/fixed-range modes per their guide. Best fit for daily bars. |
| Unlimited historical scroll | Paginated bar history | **YES** (UX-only borrow). |
| Multi-venue join (exchanges summed into one flow) | Multiple venue feeds for one asset | **NO/N.A.** US stocks trade one consolidated tape; we already have it. Concept inapplicable. |
| IV candles / gamma levels / OI by strike | Options chain data | **NO** (no options data; also not our scope). |
| Replay (bar-by-bar, future hidden) | Historical bars only | **YES in principle** — pairs with our backtester honesty culture. Lower priority. |
| "Ask" AI chart setup + Pine-style scripts | Own scripting engine | **NO** — out of scope; we are verdict-first, not a scripting platform. |

## 2. UX patterns worth borrowing
- **Infinite scroll-back** ("as far back as the data goes", homepage): scroll left keeps
  loading older bars instead of hard timeframe jumps.
- **Indicator management without limits**: overlays/panes added freely, not a fixed
  toggle set; persisted per user.
- **Layout persistence in localStorage** (no account needed — matches our no-auth model).
- **Ask + Undo**: natural-language chart change with one-key revert — a good safety
  pattern for any future LLM-driven UI action.
- **Cross-join spirit**, reinterpreted: their "one venue's flow is misleading" argument
  maps for us to aligning price/volume/news/verdict levels on one time axis, not venues.

## 3. Honest assessment for a $1k retail stock researcher on daily bars
DM Charts' core stack (footprint, heatmap, DOM, CVD, big-trade bubbles) is a **day-trader
toolkit built on live crypto L2/tape feeds we neither have nor need** — and DM Charts
themselves don't offer it for stocks. For our user, the noise list is most of the site.
The genuinely relevant ideas are structural, not order-flow: volume-profile price levels
(directly strengthens our Verdict levels), never-ending history for context on 10y swings,
and frictionless persistent chart state. Replay is educationally aligned with our
calibrated-confidence/backtest-honesty stance but is a nice-to-have.

## 4. Top 3 borrowable ideas → our components
1. **Volume profile toggle in StockChart.tsx** — horizontal profile bars on the right edge
   of the price pane computed from the already-loaded candles (volume spread over each
   bar's H–L), with POC/VAH/VAL drawn as lines colored per our level semantics.
2. **Profile levels into VerdictView** — svc-verdict (levels) adds POC/VAH/VAL from daily
   bars as labeled support/resistance candidates next to existing supports/resistances;
   value-area edges are statistically grounded, complementing pivot/ATR levels.
3. **Persist chart state + scroll-extend history** — localStorage (per our stable-key
   rebrand rule, e.g. `tradexa_chart_*`) saving timeframe/overlays/chart type; plus a
   load-older-bars-on-scroll-left path against /api/candles pagination instead of the six
   hard timeframe buttons.

**Skip explicitly:** footprint charts, order-book heatmap, DOM ladder, true CVD,
big-trade bubbles, multi-venue joining, IV candles/gamma walls/OI-by-strike, Pine-style
scripting engine, live "Ask" chart control.

## Sources (all public DM Charts pages, updated 8 Nov 2026 per page footers)
- https://dmcharts.com/ — homepage: features, FAQ (layouts in browser, markets, order-flow list)
- https://dmcharts.com/order-flow-platform — tool list; FAQ: order flow is crypto-only, stocks get regular charts
- https://dmcharts.com/footprint-chart — footprint data needs; FAQ (delta definition)
- https://dmcharts.com/order-book-heatmap — heatmap data needs; spoofing caveat
- https://dmcharts.com/learn/what-is-cvd — CVD aggressor-side calculation
- https://dmcharts.com/learn/how-to-read-a-footprint-chart — delta/imbalance/absorption
- https://dmcharts.com/learn/volume-profile-explained — POC/VA/VAH/VAL/HVN/LVN, profile modes
