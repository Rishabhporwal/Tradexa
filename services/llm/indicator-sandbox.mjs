/**
 * AI-written chart indicators — server-side validation + dry-run sandbox.
 *
 * The LLM returns a single JavaScript arrow function `(candles) => points[]`.
 * Before anything reaches the client this module runs the "compile gate":
 *   1. Static source scan — hard length cap, forbidden tokens (import/require/
 *      fetch/eval/Function(/document/window/process/network APIs).
 *   2. vm dry-run — the function is compiled and executed in `node:vm` against
 *      ~300 canned candles inside a frozen sandbox (Math/Number/JSON only — no
 *      timers, no network, no process) with a hard 500 ms timeout.
 *   3. Output shape check — array of {time, value, color?}, values finite or
 *      null, bounded length, no NaN storms.
 *
 * The client re-runs the same code in a Web Worker with stripped globals; this
 * server gate is the layer that stops bad code from ever being delivered.
 */
import vm from 'node:vm';

const MAX_CODE_LENGTH = 4000;
const MAX_POINTS_FACTOR = 3; // points may not exceed 3× the candle count

/** Tokens that must never appear in generated indicator code. */
const FORBIDDEN_RE =
  /\b(import|require|fetch|eval|Function|document|window|globalThis|process|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|setTimeout|setInterval|setImmediate|constructor|prototype|__proto__|Function\b)\b/;

/**
 * Static gate. Returns {ok:true} or {ok:false, stage:'static', error}.
 */
export function validateIndicatorCode(raw) {
  const code = String(raw ?? '');
  if (!code.trim()) return { ok: false, stage: 'static', error: 'code is empty' };
  if (code.length > MAX_CODE_LENGTH) {
    return { ok: false, stage: 'static', error: `code too long (${code.length} chars, max ${MAX_CODE_LENGTH})` };
  }
  const m = FORBIDDEN_RE.exec(code);
  if (m) {
    return { ok: false, stage: 'static', error: `forbidden token "${m[1]}" — indicators are pure computation: no imports, no network, no eval, no DOM` };
  }
  return { ok: true };
}

/** The vm sandbox's ONLY globals — frozen. No timers, no network, no process. */
const SANDBOX_GLOBALS = Object.freeze({
  Math: Object.freeze(Math),
  Number: Object.freeze(Number),
  String: Object.freeze(String),
  Array: Object.freeze(Array),
  Object: Object.freeze(Object),
  JSON: Object.freeze(JSON),
  isFinite, isNaN, parseFloat, parseInt,
  Infinity, NaN, undefined,
});

/**
 * ~300 deterministic canned candles for the dry-run (seeded pseudo-random
 * walk with a trend regime — enough history for sma/rsi-style code).
 */
export function cannedCandles(count = 300) {
  let seed = 42;
  const rand = () => {
    // xorshift-ish deterministic PRNG — identical every run/service restart.
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const out = [];
  let price = 100;
  const start = Date.parse('2025-01-01T00:00:00Z');
  for (let i = 0; i < count; i++) {
    const drift = i < count / 2 ? 0.05 : -0.03; // trend regime change mid-series
    price = Math.max(5, price + drift + (rand() - 0.5) * 2.5);
    const open = price - (rand() - 0.5);
    const close = price;
    const high = Math.max(open, close) + rand() * 1.2;
    const low = Math.min(open, close) - rand() * 1.2;
    out.push({
      time: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
      open: Number(open.toFixed(4)),
      high: Number(high.toFixed(4)),
      low: Number(low.toFixed(4)),
      close: Number(close.toFixed(4)),
      volume: Math.round(1e6 + rand() * 5e6),
    });
  }
  return out;
}

/**
 * Compile + execute the generated function against canned candles.
 * Returns {ok:true, points, ms} or {ok:false, stage:'compile'|'run'|'output', error}.
 *
 * The function is INVOKED inside the same vm script that carries the timeout
 * — a `vm` timeout only interrupts the script it runs, so a `while (true)`
 * inside a returned function would otherwise hang the host forever. The
 * sandbox returns a compact JSON summary (validated inside the vm, where NaN
 * is still distinguishable from null) rather than host-side objects.
 */
export function runIndicatorDryRun(rawCode, candles = cannedCandles()) {
  const staticGate = validateIndicatorCode(rawCode);
  if (!staticGate.ok) return staticGate;
  const code = String(rawCode).trim();

  // The model may emit a bare arrow expression or a `function` expression —
  // both normalize to a parenthesized expression.
  const expr = `(${code})`;
  const MAX = candles.length * MAX_POINTS_FACTOR;
  const source = `(() => {
    "use strict";
    let fn;
    try {
      fn = ${expr};
    } catch (err) {
      return JSON.stringify({ stage: 'compile', error: String(err && err.message || err) });
    }
    if (typeof fn !== 'function') {
      return JSON.stringify({ stage: 'compile', error: 'the code must be a single function (candles) => points[]' });
    }
    let out;
    try {
      out = fn(candles);
    } catch (err) {
      return JSON.stringify({ stage: 'run', error: String(err && err.message || err) });
    }
    if (!Array.isArray(out)) {
      return JSON.stringify({ stage: 'output', error: 'the function must return an array (got ' + (out === null ? 'null' : typeof out) + ')' });
    }
    if (out.length > ${MAX}) {
      return JSON.stringify({ stage: 'output', error: 'too many points (' + out.length + ', max ${MAX})' });
    }
    let numeric = 0;
    for (const p of out) {
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        return JSON.stringify({ stage: 'output', error: 'every point must be an object {time, value, color?}' });
      }
      if (p.value != null && (typeof p.value !== 'number' || !Number.isFinite(p.value))) {
        return JSON.stringify({ stage: 'output', error: 'point values must be finite numbers or null (got ' + String(p.value).slice(0, 40) + ')' });
      }
      if (p.color != null && typeof p.color !== 'string') {
        return JSON.stringify({ stage: 'output', error: 'point color must be a string' });
      }
      if (p.value != null) numeric += 1;
    }
    if (numeric === 0) {
      return JSON.stringify({ stage: 'output', error: 'the function returned no plottable values (all null/empty)' });
    }
    return JSON.stringify({ ok: true, points: out.length, numeric });
  })()`;

  const t0 = process.hrtime.bigint();
  // Frozen candle objects: the function cannot mutate the input data.
  const frozen = Object.freeze(candles.map((c) => Object.freeze({ ...c })));
  let summary;
  try {
    summary = new vm.Script(source, { filename: 'ai-indicator.vm' })
      .runInNewContext({ candles: frozen, ...SANDBOX_GLOBALS }, { timeout: 500 });
  } catch (err) {
    // A timeout surfaces as Error [ERR_SCRIPT_EXECUTION_TIMED_OUT] here.
    const msg = err?.code === 'ERR_SCRIPT_EXECUTION_TIMED_OUT'
      ? 'execution timed out (500 ms limit)'
      : err?.message || String(err);
    return { ok: false, stage: 'run', error: msg };
  }
  let parsed;
  try {
    parsed = JSON.parse(summary);
  } catch {
    return { ok: false, stage: 'output', error: 'sandbox returned an unreadable result' };
  }
  if (!parsed.ok) {
    return { ok: false, stage: parsed.stage || 'run', error: parsed.error || 'unknown failure' };
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { ok: true, points: parsed.points, ms: Math.round(ms * 10) / 10 };
}
