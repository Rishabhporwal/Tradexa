# Eval: OpenMarket (openmarket.xyz) — clean-room concept evaluation for Tradexa

Date: 2026-11-26 · Evaluator: research subagent · Public pages only; concepts/UX extracted, no code/design copied. Nothing committed, no product code touched.

## 0. What it is

Multi-asset live-canvas terminal (stocks, crypto, futures, options, forex, prediction markets) built around one chart canvas with order flow, an AI assistant ("Kata"), a user scripting language ("wrun"), and script-condition alerts ([home](https://openmarket.xyz/), [intro](https://openmarket.xyz/learn/getting-started/introduction.md)). Formerly Kiyotaka; docs v1.1.0, July 2026 rebrand.

## 1. Marquee features: requirements vs feasibility for Tradexa

- **See — order-book heatmaps, footprints, CVD, liquidation maps** ([order flow](https://openmarket.xyz/learn/order-flow/footprint.md)). Requires tick-by-tick trade tape + full L2 book feeds aggregated across ~29 venues, 24/7 ingestion ("hundreds of thousands of data points/sec" per their intro), and heavy WebGL rendering. **Infeasible/skip**: our universe is US stocks on EOD daily bars (svc-market-data / Yahoo); no L2 or tick source exists for us at any price we'd pay.
- **Ask — find markets/indicators "by what you mean"; Kata writes indicators** ([Kata FAQ](https://openmarket.xyz/learn/faq/scripting/ai-writes-indicators.md), [agents FAQ](https://openmarket.xyz/learn/faq/api-agents/can-openmarket-analyse-my-chart.md)). Note their scoping honesty: Ask only changes the chart and answers how-to questions — it deliberately does NOT give trade ideas. Requirements: an LLM + a tool/action schema over the chart, plus a compile gate before anything renders. **Feasible** — we already have OpenRouter (svc-llm) and AiCopilotModal.
- **Build — wrun** ([wrun intro](https://openmarket.xyz/wrun/getting-started/introduction.md)). TypeScript-syntax dialect (AssemblyScript) compiled to WASM; `param()`/`output()` declarations, `onStart()`/`onBar()` bar-by-bar model with carried state, kit of 78 built-ins, runs in a **browser sandbox with no internet, no files, no account access**; cloud run only for "Protected" private scripts; publish/version/fork marketplace. Feasible as a concept; we'd use sandboxed JS, not a WASM toolchain.
- **Act — alerts** ([indicator/script alerts](https://openmarket.xyz/learn/faq/alerts/alerts-on-indicators-and-scripts.md), [channels](https://openmarket.xyz/learn/faq/alerts/alerts-on-phone-discord-telegram.md)). Conditions on price, any indicator output, or declared script signals; evaluated server-side (≤1s cadence); delivery via toast/email/webhook with Discord/Telegram message presets (webhook URL + preset pattern), up to 10 destinations, delivery failures surfaced in an alert History. **Directly feasible** on our userdata alerts + webhook.
- **Watch — 16 charts one view** ([workspaces](https://openmarket.xyz/learn/charting/workspaces-and-widgets.md), [sync FAQ](https://openmarket.xyz/learn/faq/chart/sync-charts-in-a-layout.md)). Grid up to 4×4 with symbol/interval/crosshair sync; widgets per layout tier-limited. Deferred: useful for intraday monitoring, low value for daily-bar research today.
- **One canvas, 16k+ markets** ([home](https://openmarket.xyz/)). A unified-market-data infrastructure play (29 venues, unified REST/WS API, MCP server with trade scopes). Not our problem: our ~7k-name EOD universe already fits svc-market-data; we are a research platform, not a live terminal.

## 2. The two genuinely interesting concepts

### (a) AI-written chart indicators (Kata → AiCopilotModal + VelaChart plugin SDK)

Their loop ([write-with-ai](https://openmarket.xyz/wrun/getting-started/write-with-ai.md), [Kata FAQ](https://openmarket.xyz/learn/faq/scripting/ai-writes-indicators.md)): describe in plain words → LLM emits one file → **compile gate** ("builds it and checks it on 300 bars") → "Run on chart" card → on failure the assistant receives the error and auto-fixes; a "Copy for LLM" paste bundles language rules + kit API + code + errors so any external assistant can play the same role. The safety story is structural: sandbox with no network/files/account, alerts only run the *published* version, compiler rejects before execution.

Tradexa sketch: add an "Indicator" mode to AiCopilotModal (already POSTs `/api/ai-research` → OpenRouter via svc-llm). System prompt embeds the Vela plugin-SDK surface (`registerNativeIndicator` / `registerRendererLayer` re-exports from `@luxalgo/vela`, see tmp/vela-eval.md) + the bar schema `{time,open,high,low,close,volume}`. The model returns a single JS module; on "Add to chart" we:

1. **Structural gate** — required exports present, AST/source rejected on `import`, `require`, `fetch`/`XMLHttpRequest`/`WebSocket`, `eval`, dynamic strings-as-code.
2. **Worker sandbox** — run in a dedicated Web Worker (or `node:vm` server-side for validation) with globals stripped; **no network possible**; no DOM, no account storage.
3. **Timeout watchdog** — hard kill at ~250 ms per update tick + total cap over the 5-year daily history (~1,260 bars); on kill, unload plugin and show a plain-English error with a "Fix with AI" one-click re-prompt that re-sends code + the exact error (their auto-fix loop, same shape).
4. **Bounded outputs** — cap series length/points per update; reject NaN storms.
5. **Nothing auto-runs or auto-persists** — user clicks Add to chart; draft lives in session until saved deliberately (mirrors their draft-vs-published split).

Effort: **16–24 h** (prompt+schema 4h, sandbox worker 6h, Vela wiring 4h, fix-loop + error copy 4h, polish/QA 4h).

### (b) Script-condition alerts (their script alerts → userdata alerts)

Their model: any drawn output or declared `alert()` signal becomes a selectable condition (crossing / entering-leaving channel / rising / falling); a published version runs server-side; the alert checker samples ≤1s.

Tradexa sketch: svc-userdata already has the shape — `alerts` table with a `kind` column, `insertAlertKind`, a 5-minute checker that pulls per-symbol state, and one-shot dedupe (the became_tradable pattern). Add `kind='script'`: store a small condition expression per watchlist row, e.g. `rsi14 < 30 && close > sma50`. On each daily update cycle the checker builds a frozen context `{close, open, high, low, volume, sma20, sma50, rsi14, atr, verdict, confidence, tradable}` and evaluates the expression in `node:vm` with a timeout, `vm`-sandboxed (no `require`/`process`), then inserts an alert through the existing path → existing webhook delivery. Validate the expression at save time (compile once, reject on error) — same "gate before run" idea. Effort: **6–8 h**.

## 3. Explicitly SKIP, and why

- **Order flow / L2 (heatmaps, footprints, CVD, liquidations, DOM/tape)** — needs tick + depth feeds and 24/7 ingestion we neither have nor want to license; meaningless on EOD bars.
- **Prediction markets, 29-venue crypto aggregation, forex/futures/options chains** — outside the US-stock research scope; pure data-licensing cost, zero research value for our user.
- **wrun + WASM compile machinery** (AssemblyScript toolchain, cloud runners, publish/version/protected scripts, marketplace) — overkill: WASM buys sub-millisecond runs over 10k+ *tick* bars; at 1,260 daily bars a sandboxed JS Worker is indistinguishable and 10× cheaper to build. Their own community-script/marketplace layer is a product-motion feature we don't need yet.
- **MCP server / AI-agent trading scopes** — a live-trading security surface we don't have and shouldn't want; research platform places no orders.
- **16-chart Watch grids** — defer until there's an intraday/monitoring use case; our single-symbol research flow doesn't need a trading-desk wall.

## 4. Top 3 adoptable features → our components

1. **English→indicator in AiCopilotModal** → emits a Vela-plugin overlay via the plugin SDK, sandboxed Worker, "Add to chart" card, auto-fix retry on error. ~16–24 h. (The flagship — unique-feeling feature, reuses everything we own.)
2. **Script-condition alerts in svc-userdata** → `kind='script'` expression evaluated in `node:vm` on the daily cycle, fired through the existing alerts/webhook path with existing dedupe. ~6–8 h.
3. **"Copy for AI" + fix loop** → a "Copy for AI" button on any saved Vela plugin that bundles the SDK rules + code + last error for pasting into any assistant (their vendor-neutral escape hatch; costs almost nothing, de-risks #1 when OpenRouter limits hit). ~3–4 h.

## Sources (all public OpenMarket pages, read 2026-11-26)

- https://openmarket.xyz/ (home: See/Ask/Build/Act/Watch, canvas stats)
- https://openmarket.xyz/learn/getting-started/introduction.md (positioning, data-engine claims)
- https://openmarket.xyz/wrun + https://openmarket.xyz/wrun/getting-started/introduction.md (language model, sandbox, publish/run modes)
- https://openmarket.xyz/wrun/getting-started/write-with-ai.md (Copy for LLM loop)
- https://openmarket.xyz/learn/faq/scripting/ai-writes-indicators.md (Kata: 300-bar check, auto-fix, limits)
- https://openmarket.xyz/learn/faq/alerts/alerts-on-indicators-and-scripts.md (script alert conditions, server-side ≤1s, publish requirement)
- https://openmarket.xyz/learn/faq/alerts/alerts-on-phone-discord-telegram.md (webhook/Telegram/Discord presets, History)
- https://openmarket.xyz/learn/faq/scripting/scripts-on-cme-futures.md (browser-vs-cloud run split)
- https://openmarket.xyz/learn/faq/api-agents/can-openmarket-analyse-my-chart.md + connect-an-ai-agent.md (Ask scope; MCP/agents)
- https://openmarket.xyz/learn/charting/workspaces-and-widgets.md + /learn/faq/chart/sync-charts-in-a-layout.md (4×4 grids, sync)
- https://openmarket.xyz/learn/indicators.md (library, slots, community scripts)
- https://cryptomarkets.tools/tools/openmarket (third-party plan/limit + MCP verification, 2026-10-23)
- Local grounding: services/userdata/index.mjs (alerts schema, 5-min checker), src/components/research/AiCopilotModal.tsx (/api/ai-research), tmp/vela-eval.md (Vela plugin-SDK exports, data shape)
