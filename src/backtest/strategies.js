/**
 * Mechanical strategies for the backtest. Each one turns candles into a
 * function `signalAt(i)` that may only read candles[0..i] and returns either
 * null or { stopLoss } (the engine enters at the next open and sets the target
 * from the risk:reward ratio).
 *
 * The parameters are common textbook defaults. They were NOT tuned on the
 * data: tuning them until the result looks good is how backtests lie.
 */

export function sma(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let prev = null;
  let seed = 0;
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) { seed += values[i]; continue; }
    if (i === period - 1) { prev = (seed + values[i]) / period; out[i] = prev; continue; }
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Highest high / lowest low of the `period` candles ending at i (inclusive). */
function highest(candles, i, period) {
  let h = -Infinity;
  for (let j = i - period + 1; j <= i; j++) h = Math.max(h, candles[j].high);
  return h;
}
function lowest(candles, i, period) {
  let l = Infinity;
  for (let j = i - period + 1; j <= i; j++) l = Math.min(l, candles[j].low);
  return l;
}

/**
 * Breakout: buy when a candle closes above the highest high of the previous
 * `lookback` candles. Stop under the lowest low of the last `stopLookback`.
 */
export function breakout({ lookback = 20, stopLookback = 10 } = {}) {
  return {
    name: 'breakout',
    describe: `cierre sobre el máximo de ${lookback} velas; stop bajo el mínimo de ${stopLookback}`,
    prepare(candles) {
      return (i) => {
        if (i < lookback) return null;
        if (candles[i].close <= highest(candles, i - 1, lookback)) return null;
        return { stopLoss: lowest(candles, i, stopLookback) };
      };
    },
  };
}

/**
 * Trend pullback: only in an uptrend (close above the long SMA), buy when
 * price dipped under the fast EMA and closes back above it. Stop under the
 * lowest low of the last `stopLookback` candles.
 */
export function pullback({ trend = 200, fast = 20, stopLookback = 5 } = {}) {
  return {
    name: 'pullback',
    describe: `tendencia alcista (sobre SMA ${trend}), retroceso bajo EMA ${fast} y cierre de vuelta encima; stop bajo el mínimo de ${stopLookback}`,
    prepare(candles) {
      const closes = candles.map(c => c.close);
      const trendLine = sma(closes, trend);
      const fastLine = ema(closes, fast);
      return (i) => {
        if (i < trend || trendLine[i] === null || fastLine[i - 1] === null) return null;
        const c = candles[i];
        if (c.close <= trendLine[i]) return null;
        const dipped = candles[i - 1].close < fastLine[i - 1] || c.low < fastLine[i];
        if (!dipped || c.close <= fastLine[i] || c.close <= c.open) return null;
        return { stopLoss: lowest(candles, i, stopLookback) };
      };
    },
  };
}

export const STRATEGIES = { breakout, pullback };
