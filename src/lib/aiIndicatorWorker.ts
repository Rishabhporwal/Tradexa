'use client';

/**
 * AI-written indicator — client-side sandboxed execution.
 *
 * The generated `(candles) => points[]` function runs inside a blob Web
 * Worker whose only bridging globals are shadowed to `undefined` (fetch,
 * XMLHttpRequest, WebSocket, document, window, process, require, eval,
 * Function, localStorage, timers, postMessage, self). A static scan mirrors
 * the server gate (belt and braces — the server already rejected forbidden
 * tokens before this code ever reached the browser). A 250 ms watchdog
 * terminates the worker per run: a slow indicator never lands on the chart.
 *
 * Nothing here auto-runs on page load — callers invoke runIndicatorInWorker
 * from an explicit user action ("Add to chart") or a Vela plugin lifecycle
 * hook for an indicator the user already added.
 */

export interface AiIndicatorStyle {
  kind: 'line' | 'circles' | 'histogram';
  color: string;
}

export interface AiIndicatorMeta {
  code: string;
  description: string;
  pane: 'overlay' | 'separate';
  style: AiIndicatorStyle;
}

export interface AiIndicatorPoint {
  time: string; // 'YYYY-MM-DD' — same shape the model was told to emit
  value: number | null;
  color?: string | null;
}

/** The worker's candle shape: gateway/Vela bars mapped back to date strings. */
export type WorkerCandle = { time: string; open: number; high: number; low: number; close: number; volume: number };

const FORBIDDEN_RE =
  /\b(import|require|fetch|eval|Function|document|window|globalThis|process|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|setTimeout|setInterval|setImmediate|constructor|prototype|__proto__)\b/;

const MAX_CODE_LENGTH = 4000;
const WATCHDOG_MS = 250;

/**
 * The worker script as a source string. `new Function(...)` inside the worker
 * compiles the user code with every dangerous global shadowed by an `undefined`
 * parameter — even if the worker realm still has fetch/document, the indicator
 * code cannot reach them. `import` cannot be shadowed as a parameter (reserved
 * word), which is why the static scan rejects it before the worker ever starts.
 */
const WORKER_SOURCE = String.raw`
self.onmessage = (e) => {
  const code = String(e.data.code || '');
  const candles = e.data.candles || [];
  const respond = (payload) => { self.postMessage(payload); };
  let fn;
  try {
    // NOTE: eval and arguments are reserved words under strict mode and cannot
    // be parameter names - the static scan (FORBIDDEN_RE) already rejects any
    // code containing them, so shadowing them here is unnecessary.
    fn = new Function(
      'candles', 'fetch', 'XMLHttpRequest', 'WebSocket', 'document', 'window',
      'globalThis', 'localStorage', 'sessionStorage', 'process', 'require',
      'Function', 'setTimeout', 'setInterval', 'setImmediate',
      'postMessage', 'self', 'global', 'indexedDB', 'Worker', 'Request', 'Response',
      '"use strict"; return (' + code + ')(candles);'
    ).call(
      null,
      candles,
      undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined
    );
  } catch (err) {
    respond({ ok: false, stage: 'run', error: (err && err.message) || String(err) });
    return;
  }
  if (typeof fn !== 'function') {
    // An arrow body like (candles) => expression returns the array directly —
    // new Function returned it instead. Accept a direct array result too.
    if (Array.isArray(fn)) { respond({ ok: true, points: fn }); return; }
    respond({ ok: false, stage: 'compile', error: 'the code must be a single function (candles) => points[]' });
    return;
  }
  let out;
  try {
    out = fn(candles);
  } catch (err) {
    respond({ ok: false, stage: 'run', error: (err && err.message) || String(err) });
    return;
  }
  respond({ ok: true, points: Array.isArray(out) ? out : null, gotType: Array.isArray(out) ? 'array' : typeof out });
};
`;

/**
 * Run the indicator once against the given candles. Resolves with normalized
 * points ({time, value, color?}); rejects with an honest, human-readable
 * error on any static/compile/run/timeout/output failure.
 */
export function runIndicatorInWorker(
  meta: Pick<AiIndicatorMeta, 'code'>,
  candles: WorkerCandle[],
  opts: { watchdogMs?: number } = {}
): Promise<AiIndicatorPoint[]> {
  return new Promise((resolve, reject) => {
    const staticError =
      !meta.code || !meta.code.trim()
        ? 'the indicator code is empty'
        : meta.code.length > MAX_CODE_LENGTH
          ? `the indicator code is too long (${meta.code.length} chars, max ${MAX_CODE_LENGTH})`
          : (FORBIDDEN_RE.exec(meta.code)?.[1]
              ? `forbidden token "${FORBIDDEN_RE.exec(meta.code)![1]}" — indicators are pure computation: no imports, no network, no eval, no DOM`
              : null);
    if (staticError) {
      reject(new Error(staticError));
      return;
    }

    let worker: Worker | null = null;
    let url: string | null = null;
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      try { worker?.terminate(); } catch { /* already gone */ }
      if (url) URL.revokeObjectURL(url);
      fn();
    };
    const watchdog = setTimeout(() => {
      finish(() => reject(new Error(`the indicator took longer than ${opts.watchdogMs ?? WATCHDOG_MS} ms to compute — it was killed before it could touch the chart`)));
    }, opts.watchdogMs ?? WATCHDOG_MS);

    try {
      const blob = new Blob([WORKER_SOURCE], { type: 'application/javascript' });
      url = URL.createObjectURL(blob);
      worker = new Worker(url);
    } catch (err) {
      finish(() => reject(new Error(`could not start the sandbox worker: ${(err as Error)?.message || err}`)));
      return;
    }

    worker.onerror = (e) => {
      finish(() => reject(new Error(`the indicator crashed inside the sandbox: ${e.message || 'unknown worker error'}`)));
    };
    worker.onmessage = (e: MessageEvent) => {
      const d = e.data || {};
      if (!d.ok) {
        finish(() => reject(new Error(`the indicator failed to run: ${d.error || 'unknown error'}`)));
        return;
      }
      if (!Array.isArray(d.points)) {
        finish(() => reject(new Error(`the indicator must return an array of points (got ${d.gotType || typeof d.points})`)));
        return;
      }
      // Output gate (mirrors the server): finite values or null only, bounded size.
      if (d.points.length > candles.length * 3) {
        finish(() => reject(new Error(`the indicator returned too many points (${d.points.length}, max ${candles.length * 3})`)));
        return;
      }
      for (const p of d.points) {
        if (!p || typeof p !== 'object') {
          finish(() => reject(new Error('every point must be an object {time, value, color?}')));
          return;
        }
        if (p.value != null && (typeof p.value !== 'number' || !Number.isFinite(p.value))) {
          finish(() => reject(new Error(`point values must be finite numbers or null (got ${String(p.value).slice(0, 40)})`)));
          return;
        }
      }
      const points: AiIndicatorPoint[] = d.points.map((p: any) => ({
        time: String(p.time),
        value: p.value == null ? null : Number(p.value),
        color: typeof p.color === 'string' ? p.color : undefined,
      }));
      finish(() => resolve(points));
    };

    worker.postMessage({ code: meta.code, candles });
  });
}
