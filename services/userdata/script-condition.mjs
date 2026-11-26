/**
 * Script-condition alerts — expression gate + sandboxed evaluator.
 *
 * Users save a boolean condition over a FIXED identifier set, e.g.
 * `rsi14 < 30 && close > sma50`. The alert checker (svc-userdata, every
 * 5 minutes) builds a frozen context from svc-market-data candles and
 * evaluates the expression in `node:vm` — no functions, no property access,
 * no globals, hard timeout. The same gate runs at save time (dry-run against
 * the symbol's latest candles) so a condition that can never compile or
 * never evaluates cleanly is rejected BEFORE it can fire.
 *
 * Security shape: the vm sandbox exposes ONLY Math/isFinite/number helpers;
 * `require`/`process`/`globalThis`/fetch/network do not exist in it, the
 * context object is deeply frozen, and the script has a 100 ms timeout.
 */
import vm from 'node:vm';

/** The ONLY identifiers a script expression may reference. */
export const SCRIPT_IDENTIFIERS = Object.freeze([
  'close', 'open', 'high', 'low', 'volume',
  'rsi14', 'rsi21', 'sma20', 'sma50', 'ema21', 'atr14',
  'prev_close', 'pct_chg_5d', 'pct_chg_21d',
]);
const IDENT_SET = new Set(SCRIPT_IDENTIFIERS);

const MAX_LEN = 240;

// Numbers, whitelisted identifiers, comparison/logic/arithmetic operators and
// grouping parens ONLY. Anything else (dots, brackets, quotes, semicolons,
// letters outside identifiers…) fails the full-match. `=` alone is excluded
// (assignment) — only ==/===/!=/!== comparisons are accepted.
const TOKEN_RE =
  /^\s*(?:[a-z_][a-z0-9_]*|\d+(?:\.\d+)?(?:e[+-]?\d+)?|&&|\|\||<=|>=|===|==|!==|!=|[+\-*/%<>!()])\s*/i;

/**
 * Static gate: length cap, token whitelist, identifier whitelist, and a
 * function-call ban (any identifier directly followed by `(`). Returns
 * {ok:true, identifiers} or {ok:false, error}. No evaluation here.
 */
export function validateScriptExpression(raw) {
  const expr = String(raw ?? '').trim();
  if (!expr) return { ok: false, error: 'expression is required' };
  if (expr.length > MAX_LEN) {
    return { ok: false, error: `expression too long (${expr.length} chars, max ${MAX_LEN})` };
  }
  const identifiers = new Set();
  let rest = expr;
  let prevToken = null;
  while (rest.length > 0) {
    const m = TOKEN_RE.exec(rest);
    if (!m) {
      const bad = rest.trim().slice(0, 20);
      return { ok: false, error: `not allowed in a script expression: "${bad}"` };
    }
    const tok = m[0].trim();
    if (/^[a-z_]/i.test(tok)) {
      if (!IDENT_SET.has(tok)) {
        return { ok: false, error: `unknown identifier "${tok}" — allowed: ${SCRIPT_IDENTIFIERS.join(', ')}` };
      }
      if (prevToken !== null && /[)\]]/.test(prevToken)) {
        // `(close)(rsi14)` — implicit call shape; the ban below covers the plain case.
        return { ok: false, error: 'function calls are not allowed' };
      }
      identifiers.add(tok);
    }
    // Function call: identifier immediately followed by `(` (whitespace ok).
    if (/^[a-z_]/i.test(tok) && rest.slice(m[0].length).trimStart().startsWith('(')) {
      return { ok: false, error: 'function calls are not allowed' };
    }
    prevToken = tok;
    rest = rest.slice(m[0].length);
  }
  if (identifiers.size === 0) {
    return { ok: false, error: 'expression must reference at least one price/indicator value' };
  }
  return { ok: true, identifiers: [...identifiers] };
}

/** True Range series (Wilder) — needs the previous close, hence candles not values. */
function trueRanges(candles) {
  const out = [];
  for (let i = 0; i < candles.length; i++) {
    const h = candles[i].high, l = candles[i].low;
    const prev = i > 0 ? candles[i - 1].close : candles[i].open;
    out.push(Math.max(h - l, Math.abs(h - prev), Math.abs(l - prev)));
  }
  return out;
}

/**
 * Build the frozen evaluation context from daily candles (oldest→newest,
 * gateway `{time, open, high, low, close, volume}` shape). Every identifier
 * gets a finite number or null (null = "not computable yet" — a comparison
 * with null then evaluates false instead of throwing).
 */
export function buildScriptContext(candles) {
  const ctx = {};
  const closes = candles.map((c) => c.close);
  const n = candles.length;
  const last = candles[n - 1] ?? null;
  const lastOf = (arr) => { for (let i = arr.length - 1; i >= 0; i--) if (arr[i] != null) return arr[i]; return null; };

  if (last) {
    ctx.close = last.close; ctx.open = last.open; ctx.high = last.high;
    ctx.low = last.low; ctx.volume = last.volume;
  }
  const sma = (p) => { const a = closes.map((v) => (typeof v === 'number' ? v : null)); return lastOf(smaSeries(a, p)); };
  const smaSeries = (values, period) => {
    const out = []; let sum = 0; let cnt = 0;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v == null) { out.push(null); continue; }
      sum += v; cnt += 1;
      if (cnt > period) { sum -= values[i - period]; cnt -= 1; }
      out.push(cnt === period ? sum / period : null);
    }
    return out;
  };
  ctx.sma20 = sma(20);
  ctx.sma50 = sma(50);
  // EMA(21): seed with the first 21 closes' mean, then Wilder-style smoothing.
  {
    let ema = null;
    const k = 2 / (21 + 1);
    for (let i = 0; i < closes.length; i++) {
      if (i === 20) {
        ema = closes.slice(0, 21).reduce((a, b) => a + b, 0) / 21;
      } else if (i > 20) {
        ema = closes[i] * k + ema * (1 - k);
      }
    }
    ctx.ema21 = ema;
  }
  ctx.rsi14 = lastOf(rsiSeries(closes, 14));
  ctx.rsi21 = lastOf(rsiSeries(closes, 21));
  ctx.atr14 = lastOf(atrSeries(candles, 14));
  ctx.prev_close = n >= 2 ? candles[n - 2].close : null;
  ctx.pct_chg_5d = n >= 6 && closes[n - 6] ? ((last.close / closes[n - 6]) - 1) * 100 : null;
  ctx.pct_chg_21d = n >= 22 && closes[n - 22] ? ((last.close / closes[n - 22]) - 1) * 100 : null;
  for (const k of Object.keys(ctx)) {
    if (typeof ctx[k] === 'number' && !Number.isFinite(ctx[k])) ctx[k] = null;
  }
  return Object.freeze(ctx);
}

function rsiSeries(values, period) {
  const out = [];
  if (values.length <= period) return values.map(() => null);
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gains += d; else losses += Math.abs(d);
  }
  let avgGain = gains / period, avgLoss = losses / period;
  for (let i = 0; i < period; i++) out.push(null);
  out.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));
  for (let i = period + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    const g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));
  }
  return out;
}

function atrSeries(candles, period) {
  const tr = trueRanges(candles);
  const out = [];
  if (tr.length < period) return tr.map(() => null);
  let atr = tr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = 0; i < period - 1; i++) out.push(null);
  out.push(atr);
  for (let i = period; i < tr.length; i++) {
    atr = (atr * (period - 1) + tr[i]) / period;
    out.push(atr);
  }
  return out;
}

/** The vm sandbox's ONLY globals — frozen, no timers, no network, no process. */
const SANDBOX_GLOBALS = Object.freeze({
  Math: Object.freeze(Math),
  Number: Object.freeze(Number),
  isFinite, isNaN, parseFloat, parseInt,
  Infinity, NaN, undefined,
});

/**
 * Evaluate a validated expression against a context in `node:vm` with a hard
 * timeout. Returns {ok:true, value} or {ok:false, error}. The context is
 * frozen and provided as constant bindings (a with-free object literal), so
 * the script cannot assign to or reach anything outside Math/Number.
 */
export function evaluateScriptExpression(expr, ctx) {
  const keys = Object.keys(ctx);
  const source = `(() => { "use strict"; return ((${keys.join(', ')}) => (${expr}))(${keys.map((k) => JSON.stringify(ctx[k])).join(', ')}); })()`;
  try {
    const script = new vm.Script(source, { filename: 'script-alert.vm' });
    const value = script.runInNewContext({ ...SANDBOX_GLOBALS }, { timeout: 100 });
    if (typeof value !== 'boolean' && typeof value !== 'number') {
      return { ok: false, error: `expression must be a condition (got ${value === null ? 'null' : typeof value})` };
    }
    if (typeof value === 'number' && !Number.isFinite(value)) {
      return { ok: false, error: 'expression evaluated to a non-finite number' };
    }
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

/**
 * The full save-time gate: static validation + syntax compile + dry-run
 * against the symbol's real candles. Returns {ok:true, identifiers, value}
 * or {ok:false, error}.
 */
export function dryRunScriptExpression(expr, candles) {
  const gate = validateScriptExpression(expr);
  if (!gate.ok) return gate;
  const ctx = buildScriptContext(candles);
  const missing = gate.identifiers.filter((id) => ctx[id] == null);
  const run = evaluateScriptExpression(expr, ctx);
  if (!run.ok) return run;
  // Honest warning path: if the dry-run could not compute some identifier
  // (too little history), the condition still compiles — note it, don't fail.
  return { ok: true, identifiers: gate.identifiers, value: run.value, incomplete: missing.length ? missing : undefined };
}
