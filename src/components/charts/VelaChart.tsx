'use client';

/**
 * Vela-powered stock chart — replaces the hand-rolled SVG renderer.
 *
 * Engine: `@luxalgo/vela` @ 0.10.19 (PINNED — 0.x churns fast, re-check
 * docs/user/upgrading.md on every bump). ROOT entry only (headless `Vela` core +
 * native renderer); never `@luxalgo/vela/workspace`, `/ui`, or any Pine/PineTS
 * AGPL addon. The Apache-2.0 NOTICE attribution (default small "Vela™"
 * watermark) is left enabled on purpose — do not hide it.
 *
 * SSR safety: the Vela module is dynamically imported inside useEffect (client
 * components are still server-prerendered, so nothing touches `document` at
 * module scope). WebGL2 with `nativeBackend: 'auto'` falls back to canvas2d.
 *
 * Data: gateway candles feed Vela's offline `data: OHLCV[]` path (no provider,
 * no network inside the chart); our range timeframes map to `timeframe: 'D'`
 * with `visibleRange: 'ALL'` since the gateway already returns the range's bars.
 * All indicators (SMA/EMA/BBands/RSI/MACD/ATR/volume/volume-profile) are Vela
 * NATIVE indicators computed client-side — the old `/api/technical`
 * indicatorSeries is no longer needed for drawing (the endpoint still feeds the
 * quant-signal header card).
 *
 * Persisted state (localStorage `tradexa.chart.v1`): timeframe, chart type,
 * overlays, sub-pane, volume-profile toggle.
 *
 * The old SVG component stays untouched as the fallback behind
 * NEXT_PUBLIC_CHART_ENGINE=svg (switch lives in src/app/page.tsx).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, RefreshCw, Sparkles, X } from 'lucide-react';
import type { IndicatorHandle, Vela as VelaInstance } from '@luxalgo/vela';
import { Candle, StockQuote, TechnicalSummary } from '@/types';
import { computeVolumeProfile, toVelaBars } from './velaData';
import { getTradexaTheme } from './velaTheme';
import { addAiIndicatorToChart, type AiIndicatorHandle } from './aiIndicatorPlugin';
import type { AiIndicatorMeta } from '@/lib/aiIndicatorWorker';

const TIMEFRAMES = ['1d', '5d', '1mo', '6mo', '1y', '5y'] as const;
type Timeframe = (typeof TIMEFRAMES)[number];
type SubIndicator = 'volume' | 'rsi' | 'macd';

const CHART_HEIGHT = 520;
const STORAGE_KEY = 'tradexa.chart.v1';

interface PersistedState {
  timeframe: Timeframe;
  chartType: 'candles' | 'line';
  showSMA20: boolean;
  showSMA50: boolean;
  showBollinger: boolean;
  showEMA: boolean;
  showATR: boolean;
  subIndicator: SubIndicator;
  showProfile: boolean;
}

const DEFAULT_STATE: PersistedState = {
  timeframe: '1y',
  chartType: 'candles',
  showSMA20: true,
  showSMA50: true,
  showBollinger: false,
  showEMA: false,
  showATR: false,
  subIndicator: 'volume',
  showProfile: false,
};

type IndicatorKey =
  | 'sma20'
  | 'sma50'
  | 'bollinger'
  | 'ema'
  | 'atr'
  | 'volume'
  | 'rsi'
  | 'macd'
  | 'vpvr';

interface IndicatorSpec {
  type: string;
  inputs?: Record<string, string | number | boolean>;
}

/** Which Vela native indicators the current toggle state wants, in pane order. */
function wantedIndicators(s: PersistedState): Array<[IndicatorKey, IndicatorSpec]> {
  const list: Array<[IndicatorKey, IndicatorSpec]> = [];
  if (s.showSMA20)
    list.push(['sma20', { type: 'moving-average', inputs: { maType: 'SMA', length: 20, showMa2: false } }]);
  if (s.showSMA50)
    list.push(['sma50', { type: 'moving-average', inputs: { maType: 'SMA', length: 50, showMa2: false } }]);
  if (s.showEMA)
    list.push(['ema', { type: 'moving-average', inputs: { maType: 'EMA', length: 21, showMa2: false } }]);
  if (s.showBollinger) list.push(['bollinger', { type: 'bollinger-bands' }]);
  if (s.showATR) list.push(['atr', { type: 'average-true-range' }]);
  if (s.subIndicator === 'volume') list.push(['volume', { type: 'volume' }]);
  if (s.subIndicator === 'rsi') list.push(['rsi', { type: 'rsi' }]);
  if (s.subIndicator === 'macd') list.push(['macd', { type: 'macd' }]);
  if (s.showProfile) list.push(['vpvr', { type: 'vpvr' }]);
  return list;
}

interface StockChartProps {
  symbol: string;
  quote?: StockQuote | null;
  onRefresh?: () => void;
  /** AI-generated indicator awaiting (or already on) the chart — explicit "Add to chart" only. */
  aiIndicator?: AiIndicatorMeta | null;
  onAiIndicatorError?: (message: string) => void;
}

export function VelaChart({ symbol, quote, onRefresh, aiIndicator, onAiIndicatorError }: StockChartProps) {
  const [timeframe, setTimeframe] = useState<Timeframe>(DEFAULT_STATE.timeframe);
  const [chartType, setChartType] = useState<'candles' | 'line'>(DEFAULT_STATE.chartType);
  const [showSMA20, setShowSMA20] = useState(DEFAULT_STATE.showSMA20);
  const [showSMA50, setShowSMA50] = useState(DEFAULT_STATE.showSMA50);
  const [showBollinger, setShowBollinger] = useState(DEFAULT_STATE.showBollinger);
  const [showEMA, setShowEMA] = useState(DEFAULT_STATE.showEMA);
  const [showATR, setShowATR] = useState(DEFAULT_STATE.showATR);
  const [subIndicator, setSubIndicator] = useState<SubIndicator>(DEFAULT_STATE.subIndicator);
  const [showProfile, setShowProfile] = useState(DEFAULT_STATE.showProfile);

  const [candles, setCandles] = useState<Candle[]>([]);
  const [technicalSummary, setTechnicalSummary] = useState<TechnicalSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [chartError, setChartError] = useState<string | null>(null);
  const [chartVersion, setChartVersion] = useState(0);
  // AI indicator lifecycle: one plugin instance at a time, attached only after
  // an explicit "Add to chart" click (aiIndicator identity change = attach).
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiActive, setAiActive] = useState(false);
  const aiHandleRef = useRef<AiIndicatorHandle | null>(null);
  // true once the persisted state has been read and applied — the save effect
  // stays gated on this so a mount-time save (default state) can never clobber
  // what the restore effect is about to apply.
  const [hydrated, setHydrated] = useState(false);

  const chartHostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<VelaInstance | null>(null);
  const handlesRef = useRef<Partial<Record<IndicatorKey, IndicatorHandle>>>({});

  // ---- Fetch candles (for the chart) + technical summary (for the header card) ----
  useEffect(() => {
    let isMounted = true;
    async function loadChartData() {
      setLoading(true);
      try {
        // Candles drive the chart; the technical endpoint still feeds the
        // quant-signal summary card (its indicatorSeries is unused here —
        // Vela computes every study client-side).
        const [candleRes, techRes] = await Promise.all([
          fetch(`/api/market-data?type=candles&symbol=${symbol}&timeframe=${timeframe}`),
          fetch(`/api/technical?symbol=${symbol}&timeframe=${timeframe}`),
        ]);

        if (candleRes.ok && isMounted) {
          const cData = await candleRes.json();
          // Gateway shape is {symbol, count, candles: [...]}; tolerate a bare
          // array too (local fallback shape).
          setCandles(Array.isArray(cData) ? cData : cData.candles || []);
        }
        if (techRes.ok && isMounted) {
          const tData = await techRes.json();
          setTechnicalSummary(tData.summary);
        }
      } catch (err) {
        console.error('Failed to load chart data:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    }
    loadChartData();
    return () => {
      isMounted = false;
    };
  }, [symbol, timeframe]);

  // ---- Restore persisted chart state (post-hydration to avoid SSR mismatch) ----
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      const saved = raw ? (JSON.parse(raw) as Partial<PersistedState>) : null;
      if (saved && typeof saved === 'object') {
        if ((TIMEFRAMES as readonly string[]).includes(saved.timeframe as string))
          setTimeframe(saved.timeframe as Timeframe);
        if (saved.chartType === 'candles' || saved.chartType === 'line') setChartType(saved.chartType);
        if (typeof saved.showSMA20 === 'boolean') setShowSMA20(saved.showSMA20);
        if (typeof saved.showSMA50 === 'boolean') setShowSMA50(saved.showSMA50);
        if (typeof saved.showBollinger === 'boolean') setShowBollinger(saved.showBollinger);
        if (typeof saved.showEMA === 'boolean') setShowEMA(saved.showEMA);
        if (typeof saved.showATR === 'boolean') setShowATR(saved.showATR);
        if (saved.subIndicator === 'volume' || saved.subIndicator === 'rsi' || saved.subIndicator === 'macd')
          setSubIndicator(saved.subIndicator);
        if (typeof saved.showProfile === 'boolean') setShowProfile(saved.showProfile);
      }
    } catch {
      // Corrupted or unavailable storage: keep the defaults.
    } finally {
      setHydrated(true);
    }
  }, []);

  // ---- Persist chart state ----
  useEffect(() => {
    if (!hydrated) return; // don't save default state over the restore
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          timeframe,
          chartType,
          showSMA20,
          showSMA50,
          showBollinger,
          showEMA,
          showATR,
          subIndicator,
          showProfile,
        } satisfies PersistedState)
      );
    } catch {
      // Storage unavailable (private mode etc.) — persistence is best-effort.
    }
  }, [hydrated, timeframe, chartType, showSMA20, showSMA50, showBollinger, showEMA, showATR, subIndicator, showProfile]);

  // ---- Chart lifecycle: create on (data, price style), destroy on unmount ----
  useEffect(() => {
    if (candles.length === 0) return;
    const el = chartHostRef.current;
    if (!el) return;

    let disposed = false;
    let ro: ResizeObserver | null = null;

    (async () => {
      try {
        const [{ Vela }, theme] = await Promise.all([import('@luxalgo/vela'), getTradexaTheme()]);
        if (disposed) return;
        const chart = new Vela(el, {
          // Offline bars: our gateway candles mapped to epoch-ms bar-open times.
          data: toVelaBars(candles),
          timeframe: 'D', // gateway ranges are RANGES; bars themselves are daily
          visibleRange: 'ALL', // frame the whole loaded range on first paint
          theme,
          nativeBackend: 'auto', // WebGL2 if available, canvas2d fallback
          height: CHART_HEIGHT,
          priceStyle: chartType === 'line' ? 'area' : 'candles',
          currentPriceLine: true,
          volume: false, // the volume pane is managed by the indicator sync effect
        });
        chartRef.current = chart;
        handlesRef.current = {};
        setChartError(null);
        setChartVersion((v) => v + 1);

        // Responsive sizing: the old SVG had a fixed 860px viewBox; Vela re-measures.
        ro = new ResizeObserver(() => chartRef.current?.resize());
        ro.observe(el);
      } catch (err) {
        console.error('[VelaChart] init failed:', err);
        if (!disposed) setChartError('Chart engine failed to load — try the refresh button.');
      }
    })();

    return () => {
      disposed = true;
      ro?.disconnect();
      try {
        chartRef.current?.destroy();
      } catch {
        // destroy() is idempotent-safe; ignore double teardown races.
      }
      chartRef.current = null;
      handlesRef.current = {};
    };
  }, [candles, chartType]);

  // ---- Indicator sync: add/remove Vela native indicators to match the toggles ----
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const handles = handlesRef.current;
    const wanted = wantedIndicators({
      timeframe,
      chartType,
      showSMA20,
      showSMA50,
      showBollinger,
      showEMA,
      showATR,
      subIndicator,
      showProfile,
    });
    const wantedKeys = new Set(wanted.map(([k]) => k));

    for (const key of Object.keys(handles) as IndicatorKey[]) {
      if (!wantedKeys.has(key)) {
        try {
          handles[key]?.remove();
        } catch {
          // Already gone with a chart recreation — nothing to do.
        }
        delete handles[key];
      }
    }
    for (const [key, spec] of wanted) {
      if (handles[key]) continue;
      try {
        // Synchronous handle; plotted values fill in asynchronously.
        handles[key] = chart.addNativeIndicator(spec.type, { inputs: spec.inputs });
      } catch (err) {
        console.warn(`[VelaChart] could not add ${key} (${spec.type}):`, err);
      }
    }
  }, [
    chartVersion,
    timeframe,
    chartType,
    showSMA20,
    showSMA50,
    showBollinger,
    showEMA,
    showATR,
    subIndicator,
    showProfile,
  ]);

  // ---- AI indicator: attach on explicit add, re-attach when the chart is
  // recreated (candles/chartType change bumps chartVersion), dispose on unmount.
  useEffect(() => {
    if (!aiIndicator) return;
    let cancelled = false;
    setAiError(null);
    setAiActive(false);
    const chart = chartRef.current;
    if (!chart) return;
    (async () => {
      try {
        const added = await addAiIndicatorToChart(chart, aiIndicator, (msg) => {
          // Worker failure / watchdog kill mid-life: drop the plot, surface why.
          if (cancelled) return;
          setAiError(msg);
          setAiActive(false);
          try { aiHandleRef.current?.dispose(); } catch { /* already gone */ }
          aiHandleRef.current = null;
        });
        if (cancelled) {
          added.dispose();
          return;
        }
        aiHandleRef.current = added;
        setAiActive(true);
      } catch (err) {
        if (!cancelled) setAiError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
      try { aiHandleRef.current?.dispose(); } catch { /* already gone */ }
      aiHandleRef.current = null;
    };
  }, [aiIndicator, chartVersion]);

  // ---- Right-edge volume-profile levels (POC / VAH / VAL) from loaded candles ----
  const profile = useMemo(
    () => (showProfile ? computeVolumeProfile(candles) : null),
    [showProfile, candles]
  );

  const lastCandle = candles.length > 0 ? candles[candles.length - 1] : null;

  const getSignalBadgeColor = (signal?: string) => {
    switch (signal) {
      case 'STRONG_BUY':
        return 'bg-emerald-50 text-emerald-600 border-emerald-200';
      case 'BUY':
        return 'bg-emerald-50 text-emerald-600 border-emerald-200';
      case 'STRONG_SELL':
        return 'bg-rose-50 text-rose-600 border-rose-200';
      case 'SELL':
        return 'bg-rose-50 text-rose-600 border-rose-200';
      default:
        return 'bg-amber-50 text-amber-600 border-amber-200';
    }
  };

  const toggleBtn = (active: boolean, tint: string) =>
    `px-2 py-1 rounded transition text-xs ${
      active ? `${tint} font-semibold border` : 'text-muted'
    }`;

  return (
    <div className="space-y-4">
      {/* Stock Quote Header Bar */}
      <div className="glass-panel rounded-2xl p-4 sm:p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-slate-50 border border-slate-300 font-mono font-bold text-lg text-cyan-600">
            {symbol.slice(0, 3)}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold font-mono tracking-tight text-slate-900">{symbol}</h1>
              <span className="text-sm text-muted font-sans">{quote?.name || 'Equity Corporation'}</span>
              <span className="rounded bg-slate-50 px-2 py-0.5 text-xs font-mono text-muted border border-slate-300">
                {quote?.exchange || 'NASDAQ'}
              </span>
            </div>
            <div className="flex items-baseline gap-3 mt-1">
              <span className="text-3xl font-extrabold font-mono text-slate-900 tracking-tight">
                ${quote?.price ? quote.price.toFixed(2) : (lastCandle?.close || 0).toFixed(2)}
              </span>
              {quote && (
                <span
                  className={`flex items-center text-sm font-semibold font-mono px-2 py-0.5 rounded ${
                    quote.change >= 0
                      ? 'bg-emerald-50 text-emerald-600 border border-emerald-200'
                      : 'bg-rose-50 text-rose-600 border border-rose-200'
                  }`}
                >
                  {quote.change >= 0 ? <ArrowUp className="h-3.5 w-3.5 mr-0.5" /> : <ArrowDown className="h-3.5 w-3.5 mr-0.5" />}
                  {quote.change >= 0 ? '+' : ''}
                  {quote.change.toFixed(2)} ({quote.changePercent.toFixed(2)}%)
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Technical Signal Summary Card */}
        {technicalSummary && (
          <div className="flex items-center gap-4 border-l border-slate-200 pl-4 sm:pl-6">
            <div>
              <div className="text-xs uppercase font-semibold text-muted tracking-wider">Quant Signal</div>
              <div
                className={`mt-1 inline-flex items-center px-3 py-1 rounded-full text-xs font-mono font-bold border ${getSignalBadgeColor(
                  technicalSummary.overallSignal
                )}`}
              >
                {technicalSummary.overallSignal.replace('_', ' ')}
              </div>
            </div>

            <div>
              <div className="text-xs uppercase font-semibold text-muted tracking-wider">RSI (14)</div>
              <div className="mt-1 flex items-center gap-1.5 font-mono text-xs">
                <span className="font-bold text-slate-900">{technicalSummary.rsi14.toFixed(1)}</span>
                <span
                  className={`text-xs px-1.5 py-0.5 rounded ${
                    technicalSummary.rsiCondition === 'OVERBOUGHT'
                      ? 'bg-rose-50 text-rose-600'
                      : technicalSummary.rsiCondition === 'OVERSOLD'
                      ? 'bg-emerald-50 text-emerald-600'
                      : 'bg-slate-50 text-muted'
                  }`}
                >
                  {technicalSummary.rsiCondition}
                </span>
              </div>
            </div>

            <div className="hidden md:block">
              <div className="text-xs uppercase font-semibold text-muted tracking-wider">Trend Setup</div>
              <div className="mt-1 flex gap-1 font-mono text-xs">
                <span className={`px-1.5 py-0.5 rounded ${technicalSummary.trendShortTerm === 'BULLISH' ? 'text-emerald-600 bg-emerald-50' : 'text-muted bg-slate-50'}`}>
                  Short: {technicalSummary.trendShortTerm}
                </span>
                <span className={`px-1.5 py-0.5 rounded ${technicalSummary.trendLongTerm === 'BULLISH' ? 'text-emerald-600 bg-emerald-50' : 'text-muted bg-slate-50'}`}>
                  Long: {technicalSummary.trendLongTerm}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Interactive Chart Container */}
      <div className="glass-panel rounded-2xl p-4 sm:p-6">
        {/* Controls Bar: Timeframe, Chart Type, Indicator Toggles */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 mb-4">
          {/* Timeframe Selectors */}
          <div className="flex items-center gap-1 bg-white p-1 rounded-xl border border-slate-200 font-mono text-xs">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                onClick={() => setTimeframe(tf)}
                className={`px-3 py-1.5 rounded-lg font-medium transition ${
                  timeframe === tf
                    ? 'bg-accent text-white font-bold'
                    : 'text-muted hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                {tf.toUpperCase()}
              </button>
            ))}
          </div>

          {/* Chart Style & Overlays */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {/* Chart Type Toggle */}
            <div className="flex items-center bg-white p-1 rounded-xl border border-slate-200">
              <button
                onClick={() => setChartType('candles')}
                className={`px-2.5 py-1 rounded-lg transition ${chartType === 'candles' ? 'bg-slate-50 text-cyan-600 font-bold' : 'text-muted'}`}
              >
                Candles
              </button>
              <button
                onClick={() => setChartType('line')}
                className={`px-2.5 py-1 rounded-lg transition ${chartType === 'line' ? 'bg-slate-50 text-cyan-600 font-bold' : 'text-muted'}`}
              >
                Area Line
              </button>
            </div>

            {/* Overlays — Vela native studies (client-side computed) */}
            <div className="flex items-center gap-1 bg-white p-1 rounded-xl border border-slate-200 font-mono">
              <button
                onClick={() => setShowSMA20(!showSMA20)}
                className={toggleBtn(showSMA20, 'bg-amber-50 text-amber-600 border-amber-200')}
              >
                SMA 20
              </button>
              <button
                onClick={() => setShowSMA50(!showSMA50)}
                className={toggleBtn(showSMA50, 'bg-blue-50 text-blue-600 border-blue-200')}
              >
                SMA 50
              </button>
              <button
                onClick={() => setShowEMA(!showEMA)}
                className={toggleBtn(showEMA, 'bg-teal-50 text-teal-600 border-teal-200')}
              >
                EMA 21
              </button>
              <button
                onClick={() => setShowBollinger(!showBollinger)}
                className={toggleBtn(showBollinger, 'bg-purple-50 text-purple-600 border-purple-200')}
              >
                BBands
              </button>
              <button
                onClick={() => setShowATR(!showATR)}
                className={toggleBtn(showATR, 'bg-orange-50 text-orange-600 border-orange-200')}
              >
                ATR 14
              </button>
            </div>

            {/* Sub-Indicator Switcher */}
            <div className="flex items-center gap-1 bg-white p-1 rounded-xl border border-slate-200 font-mono">
              {(['volume', 'rsi', 'macd'] as const).map((ind) => (
                <button
                  key={ind}
                  onClick={() => setSubIndicator(ind)}
                  className={`px-2.5 py-1 rounded-lg uppercase text-xs transition ${
                    subIndicator === ind
                      ? 'bg-slate-50 text-cyan-600 font-bold border border-slate-300'
                      : 'text-muted hover:text-muted'
                  }`}
                >
                  {ind}
                </button>
              ))}
            </div>

            {/* Volume Profile toggle (DM Charts borrow): native vpvr + POC/VAH/VAL readout */}
            <button
              onClick={() => setShowProfile(!showProfile)}
              className={toggleBtn(showProfile, 'bg-indigo-50 text-indigo-600 border-indigo-200')}
            >
              VOL PROFILE
            </button>

            {onRefresh && (
              <button
                onClick={onRefresh}
                className="p-1.5 rounded-xl bg-white border border-slate-200 text-muted hover:text-slate-900 transition"
                title="Refresh Market Data"
              >
                <RefreshCw className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Latest-bar readout (hover values come from Vela's own crosshair readout) */}
        {lastCandle && (
          <div className="flex flex-wrap items-center gap-4 bg-slate-50 px-3 py-2 rounded-lg border border-slate-200 text-xs font-mono mb-2">
            <span className="text-muted">
              Date: <strong className="text-muted">{lastCandle.time}</strong>
            </span>
            <span className="text-muted">
              O: <strong className="text-muted">${lastCandle.open.toFixed(2)}</strong>
            </span>
            <span className="text-muted">
              H: <strong className="text-emerald-600">${lastCandle.high.toFixed(2)}</strong>
            </span>
            <span className="text-muted">
              L: <strong className="text-rose-600">${lastCandle.low.toFixed(2)}</strong>
            </span>
            <span className="text-muted">
              C: <strong className="text-slate-900">${lastCandle.close.toFixed(2)}</strong>
            </span>
            <span className="text-muted">
              Vol: <strong className="text-muted">{(lastCandle.volume / 1e6).toFixed(2)}M</strong>
            </span>
          </div>
        )}

        {/* AI indicator status banner — honest failure reasons, explicit dismissal */}
        {aiError && (
          <div className="flex items-start gap-2 mb-2 px-3 py-2 rounded-lg border border-amber-200 bg-amber-50 text-xs text-amber-700">
            <Sparkles className="h-3.5 w-3.5 mt-0.5 shrink-0" />
            <span className="flex-1">
              <strong>AI indicator not on the chart:</strong> {aiError}
            </span>
            <button onClick={() => setAiError(null)} title="Dismiss" className="text-amber-600 hover:text-amber-800">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Main Price Chart — Vela (WebGL2 with canvas2d fallback) */}
        {loading ? (
          <div className="h-[520px] flex items-center justify-center text-muted font-mono">
            <RefreshCw className="h-6 w-6 animate-spin mr-2 text-cyan-600" />
            Loading high-resolution market data...
          </div>
        ) : candles.length === 0 ? (
          <div className="h-[520px] flex items-center justify-center text-muted font-mono">
            No chart data available for this timeframe.
          </div>
        ) : chartError ? (
          <div className="h-[520px] flex items-center justify-center text-rose-600 font-mono">
            {chartError}
          </div>
        ) : (
          <div className="relative">
            <div ref={chartHostRef} className="w-full" style={{ height: CHART_HEIGHT }} />

            {/* Right-edge POC / VAH / VAL labels, computed from the loaded candles */}
            {profile && (
              <div className="absolute top-2 right-2 z-10 flex flex-col gap-1 bg-white/90 backdrop-blur px-2.5 py-1.5 rounded-lg border border-slate-200 text-[11px] font-mono shadow-sm">
                <span className="text-muted">
                  POC{' '}
                  <strong className="text-slate-900">${profile.poc.toFixed(2)}</strong>
                </span>
                <span className="text-muted">
                  VAH <strong className="text-rose-600">${profile.vah.toFixed(2)}</strong>
                </span>
                <span className="text-muted">
                  VAL <strong className="text-emerald-600">${profile.val.toFixed(2)}</strong>
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
