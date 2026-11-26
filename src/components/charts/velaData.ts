/**
 * Pure data helpers for the Vela chart integration — no Vela imports, safe anywhere.
 */
import type { Candle } from '@/types';

/** One Vela OHLCV bar: `time` is the bar-OPEN time in epoch ms. */
export interface VelaBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

/**
 * Map gateway `Candle`s to Vela OHLCV bars.
 *
 * Our `Candle.time` is 'YYYY-MM-DD' (occasionally a Unix timestamp string per the
 * type comment). Vela wants the bar-open time in epoch milliseconds — a daily bar
 * opens at 00:00 UTC of its trading day, so 'YYYY-MM-DD' parses as UTC midnight.
 * Invalid rows are dropped; output is sorted ascending (Vela requires ordered bars).
 */
export function toVelaBars(candles: Candle[]): VelaBar[] {
  const bars: VelaBar[] = [];
  for (const c of candles ?? []) {
    const time = candleTimeToMs(c.time);
    if (time === null) continue;
    if (![c.open, c.high, c.low, c.close].every((v) => Number.isFinite(v))) continue;
    bars.push({
      time,
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: Number.isFinite(c.volume) ? c.volume : undefined,
    });
  }
  bars.sort((a, b) => a.time - b.time);
  // De-duplicate repeated timestamps (defensive; the gateway should never send them).
  for (let i = 1; i < bars.length; i++) {
    if (bars[i].time === bars[i - 1].time) bars.splice(i--, 1);
  }
  return bars;
}

function candleTimeToMs(time: string): number | null {
  if (!time) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(time)) {
    const ms = Date.parse(`${time}T00:00:00Z`);
    return Number.isNaN(ms) ? null : ms;
  }
  if (/^\d+$/.test(time)) {
    const n = Number(time);
    return n < 1e12 ? n * 1000 : n; // seconds → ms
  }
  const ms = Date.parse(time);
  return Number.isNaN(ms) ? null : ms;
}

export interface VolumeProfileLevels {
  /** Point of Control — the price bin with the highest traded volume. */
  poc: number;
  /** Value Area High — top of the ~70%-of-volume band around the POC. */
  vah: number;
  /** Value Area Low — bottom of the band. */
  val: number;
}

/**
 * Compute right-edge volume-profile levels (POC / VAH / VAL) from the loaded candles.
 * Bins the daily bars by typical price ((H+L+C)/3), picks the POC, then expands
 * outward (taking the larger neighbour each step) until 70% of total volume is
 * covered — the standard value-area definition.
 */
export function computeVolumeProfile(candles: Candle[], bins = 60): VolumeProfileLevels | null {
  const rows = (candles ?? []).filter(
    (c) =>
      Number.isFinite(c.high) &&
      Number.isFinite(c.low) &&
      Number.isFinite(c.close) &&
      Number.isFinite(c.volume) &&
      c.volume > 0
  );
  if (rows.length === 0) return null;

  let lo = Infinity;
  let hi = -Infinity;
  for (const c of rows) {
    if (c.low < lo) lo = c.low;
    if (c.high > hi) hi = c.high;
  }
  if (!(hi > lo)) return null;

  const binVol = new Array<number>(bins).fill(0);
  const step = (hi - lo) / bins;
  let total = 0;
  for (const c of rows) {
    const typical = (c.high + c.low + c.close) / 3;
    let idx = Math.floor((typical - lo) / step);
    if (idx < 0) idx = 0;
    if (idx >= bins) idx = bins - 1;
    binVol[idx] += c.volume;
    total += c.volume;
  }
  if (total <= 0) return null;

  let pocIdx = 0;
  for (let i = 1; i < bins; i++) if (binVol[i] > binVol[pocIdx]) pocIdx = i;

  // Expand around the POC until 70% of volume is inside the value area.
  const target = total * 0.7;
  let loIdx = pocIdx;
  let hiIdx = pocIdx;
  let covered = binVol[pocIdx];
  while (covered < target && (loIdx > 0 || hiIdx < bins - 1)) {
    const below = loIdx > 0 ? binVol[loIdx - 1] : -1;
    const above = hiIdx < bins - 1 ? binVol[hiIdx + 1] : -1;
    if (above >= below) {
      hiIdx += 1;
      covered += binVol[hiIdx];
    } else {
      loIdx -= 1;
      covered += binVol[loIdx];
    }
  }

  const at = (i: number) => lo + (i + 0.5) * step;
  return { poc: at(pocIdx), vah: at(hiIdx), val: at(loIdx) };
}
