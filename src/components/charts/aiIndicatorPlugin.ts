'use client';

/**
 * Bridge between AI-generated indicator code and the Vela plugin machinery.
 *
 * Each "Add to chart" registers a one-off native-indicator TYPE via
 * `registerNativeIndicator` (from `@luxalgo/vela/plugin`, the SDK re-export
 * the vela-eval notes identify) whose `start(ctx)`/`onBars()` hooks run the
 * generated function inside the sandboxed Worker (see aiIndicatorWorker.ts)
 * and push the result through `ctx.emit()` as an ordinary index-aligned
 * series — so the plot gets Vela's full legend/settings/zoom treatment for
 * free. paneHint 'price' = overlay on the price pane, 'new' = separate pane.
 *
 * On any worker error or watchdog timeout the caller's onError fires with the
 * honest reason and the indicator is removed — a killed plugin never leaves a
 * stale plot behind.
 */
import type { Vela as VelaInstance, IndicatorHandle, OHLCV } from '@luxalgo/vela';
import { runIndicatorInWorker, type AiIndicatorMeta, type WorkerCandle } from '@/lib/aiIndicatorWorker';

let seq = 0;

/** Vela bar-open epoch ms → 'YYYY-MM-DD' (UTC) for the sandbox worker. */
function barToCandle(b: OHLCV): WorkerCandle {
  const d = new Date(b.time);
  return {
    time: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`,
    open: b.open, high: b.high, low: b.low, close: b.close, volume: (b as { volume?: number }).volume ?? 0,
  };
}

/** 'YYYY-MM-DD' (or bare ms number) → epoch ms bar-open time. */
function pointTimeToMs(t: unknown): number | null {
  if (typeof t === 'number' && Number.isFinite(t)) return t;
  if (typeof t === 'string') {
    const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(t) ? `${t}T00:00:00Z` : t);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

export interface AiIndicatorHandle {
  /** The Vela indicator handle (call .remove() to drop the plot). */
  handle: IndicatorHandle;
  type: string;
  /** Full teardown: remove the plot AND unregister the one-off type. */
  dispose: () => void;
}

/**
 * Register + add one AI indicator to a chart. Resolves the handle once the
 * plugin type is registered and added (the first async compute lands shortly
 * after via ctx.emit). Throws on registration/attach failure with the exact
 * reason; compute failures surface asynchronously through onError.
 */
export async function addAiIndicatorToChart(
  chart: VelaInstance,
  meta: AiIndicatorMeta,
  onError: (message: string) => void
): Promise<AiIndicatorHandle> {
  const plugin = await import('@luxalgo/vela/plugin');
  const type = `ai-indicator-${Date.now().toString(36)}-${++seq}`;
  const overlay = meta.pane !== 'separate';
  const color = meta.style?.color || '#0052ff';
  const kind = meta.style?.kind === 'circles' || meta.style?.kind === 'histogram' ? meta.style.kind : 'line';
  const title = meta.description || 'AI indicator';
  let disposed = false;
  // The live NativeIndicatorContext of the single instance of this type —
  // captured in start(), used by onBars() recomputes, dropped in stop().
  let ctxRef: { current: unknown } = { current: null };

  /** Compute via worker and emit as an index-aligned Vela series. */
  type EmitCtx = { bars: () => readonly OHLCV[]; emit: (out: unknown) => void };
  const compute = async (ctx: EmitCtx) => {
    const bars = ctx.bars();
    if (!bars || bars.length === 0) return;
    const candles = bars.map(barToCandle);
    const points = await runIndicatorInWorker(meta, candles);
    if (disposed) return;
    const byTime = new Map<string, { value: number | null; color?: string }>();
    for (const p of points) {
      const ms = pointTimeToMs(p.time);
      if (ms != null) byTime.set(String(ms), { value: p.value, color: p.color || undefined });
    }
    const seriesPoints = bars.map((b: OHLCV) => {
      const hit = byTime.get(String(b.time));
      return hit && hit.value != null ? { time: b.time, value: hit.value, color: hit.color } : { time: b.time, value: null };
    });
    ctx.emit({
      title,
      series: [
        {
          id: `${type}-s0`,
          title,
          kind,
          points: seriesPoints,
          style: { color, width: kind === 'histogram' ? 4 : 2, lineStyle: 'solid' as const },
        },
      ],
    });
  };

  const fail = (err: unknown) => {
    if (disposed) return;
    onError(err instanceof Error ? err.message : String(err));
  };

  plugin.registerNativeIndicator({
    type,
    title,
    paneHint: overlay ? 'price' : 'new',
    overlay,
    inputsSchema: () => [],
    defaultInputs: () => ({}),
    create: () => ({
      start: (ctx) => {
        ctxRef.current = ctx;
        compute(ctx as unknown as EmitCtx).catch(fail);
      },
      onBars: () => {
        const ctx = ctxRef.current as EmitCtx | null;
        if (ctx) compute(ctx).catch(fail);
      },
      onViewport: () => {},
      setInputs: () => {},
      suspend: () => {},
      resume: () => {},
      stop: () => { ctxRef.current = null; },
    }),
  });

  let handle: IndicatorHandle;
  try {
    handle = chart.addNativeIndicator(type, { inputs: {} });
  } catch (err) {
    try { plugin.unregisterNativeIndicator(type); } catch { /* not registered */ }
    throw new Error(`could not attach the indicator to the chart: ${err instanceof Error ? err.message : err}`);
  }

  return {
    handle,
    type,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      try { handle.remove(); } catch { /* chart already destroyed */ }
      try { plugin.unregisterNativeIndicator(type); } catch { /* already gone */ }
    },
  };
}
