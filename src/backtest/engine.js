/**
 * Backtest engine: replays candles one by one and simulates a long-only spot
 * strategy with the same rules the bot uses (risk per trade, no leverage).
 *
 * Rules that keep the result honest:
 *  - A signal is computed with data up to the CLOSE of candle i and is filled
 *    at the OPEN of candle i+1. The strategy never sees the future.
 *  - If a candle touches both the stop and the target, the stop is assumed to
 *    have been hit first (worst case).
 *  - If price gaps below the stop, the exit is at the open, not at the stop.
 *  - Fees are charged on entry and exit; slippage on entry and on stop exits.
 *  - One position at a time, sized so a stop costs `riskPerTrade` of equity,
 *    and never larger than the equity itself (spot: no leverage).
 */

export const DEFAULTS = {
  capital: 1000,        // USDT
  riskPerTrade: 0.02,   // 2 % of equity lost if the stop is hit
  rr: 2,                // target = entry + rr * (entry - stop), unless the signal sets one
  feeRate: 0.001,       // 0.1 % per side (Binance spot taker)
  slippage: 0.0005,     // 0.05 % on market entries and stop exits
  minNotional: 10,      // Binance rejects orders below ~10 USDT
  maxBars: 0,           // close after this many candles (0 = no time limit)
};

/**
 * @param {Array<{time:number,open:number,high:number,low:number,close:number}>} candles
 * @param {{name:string, prepare:(candles:any[])=>(i:number)=>({stopLoss:number,takeProfit?:number}|null)}} strategy
 */
export function runBacktest(candles, strategy, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const signalAt = strategy.prepare(candles);

  let equity = o.capital;
  let position = null;
  let pending = null;
  const trades = [];
  const curve = [];
  let barsInMarket = 0;

  const close = (i, rawPrice, reason) => {
    const exitFee = position.units * rawPrice * o.feeRate;
    const pnl = position.units * (rawPrice - position.entry) - position.entryFee - exitFee;
    equity += pnl;
    trades.push({
      entryTime: position.entryTime,
      exitTime: candles[i].time,
      entry: position.entry,
      stopLoss: position.stopLoss,
      takeProfit: position.takeProfit,
      exit: rawPrice,
      units: position.units,
      capped: position.capped,
      bars: i - position.entryIndex + 1,
      reason,
      pnl,
      r: pnl / position.riskAmount,
      equityAfter: equity,
    });
    position = null;
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];

    // 1. Fill the signal from the previous candle at this candle's open.
    if (pending && !position) {
      const entry = c.open * (1 + o.slippage);
      const stopLoss = pending.stopLoss;
      const signal = pending;
      pending = null;
      if (stopLoss < entry) {
        const risk = entry - stopLoss;
        const takeProfit = signal.takeProfit ?? entry + o.rr * risk;
        const wanted = (equity * o.riskPerTrade) / risk;
        const affordable = equity / (entry * (1 + o.feeRate));
        const units = Math.min(wanted, affordable);
        if (takeProfit > entry && units * entry >= o.minNotional) {
          position = {
            entryIndex: i,
            entryTime: c.time,
            entry,
            stopLoss,
            takeProfit,
            units,
            capped: wanted > affordable,
            riskAmount: units * risk,
            entryFee: units * entry * o.feeRate,
          };
        }
      }
    }

    // 2. Manage the open position inside this candle.
    if (position) {
      barsInMarket++;
      if (c.open <= position.stopLoss) {
        close(i, c.open * (1 - o.slippage), 'stop');
      } else if (c.low <= position.stopLoss) {
        close(i, position.stopLoss * (1 - o.slippage), 'stop');
      } else if (c.high >= position.takeProfit) {
        close(i, Math.max(position.takeProfit, c.open), 'target');
      } else if (o.maxBars > 0 && i - position.entryIndex + 1 >= o.maxBars) {
        close(i, c.close, 'time');
      } else if (i === candles.length - 1) {
        close(i, c.close, 'end');
      }
    }

    // 3. Look for a new signal at the close of this candle.
    if (!position && !pending && i < candles.length - 1) {
      const signal = signalAt(i);
      if (signal && Number.isFinite(signal.stopLoss)) pending = signal;
    }

    // 4. Mark equity to market at the close.
    const open = position ? position.units * (c.close - position.entry) - position.entryFee : 0;
    curve.push({ time: c.time, equity: equity + open });
  }

  return { options: o, trades, curve, metrics: computeMetrics(candles, trades, curve, o, barsInMarket) };
}

export function computeMetrics(candles, trades, curve, o, barsInMarket = 0) {
  const wins = trades.filter(t => t.pnl > 0);
  const losses = trades.filter(t => t.pnl <= 0);
  const sum = (xs, f) => xs.reduce((s, x) => s + f(x), 0);
  const grossWin = sum(wins, t => t.pnl);
  const grossLoss = -sum(losses, t => t.pnl);
  const finalEquity = curve.length ? curve[curve.length - 1].equity : o.capital;

  let peak = o.capital;
  let maxDrawdown = 0;
  for (const p of curve) {
    if (p.equity > peak) peak = p.equity;
    const dd = (peak - p.equity) / peak;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  let streak = 0;
  let worstStreak = 0;
  for (const t of trades) {
    streak = t.pnl <= 0 ? streak + 1 : 0;
    if (streak > worstStreak) worstStreak = streak;
  }

  const byYear = {};
  for (const t of trades) {
    const y = new Date(t.exitTime).getUTCFullYear();
    byYear[y] ??= { trades: 0, wins: 0, pnl: 0, r: 0 };
    byYear[y].trades++;
    if (t.pnl > 0) byYear[y].wins++;
    byYear[y].pnl += t.pnl;
    byYear[y].r += t.r;
  }

  const first = candles[0];
  const last = candles[candles.length - 1];
  return {
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length ? wins.length / trades.length : 0,
    expectancyR: trades.length ? sum(trades, t => t.r) / trades.length : 0,
    avgWinR: wins.length ? sum(wins, t => t.r) / wins.length : 0,
    avgLossR: losses.length ? sum(losses, t => t.r) / losses.length : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
    netReturn: finalEquity / o.capital - 1,
    finalEquity,
    maxDrawdown,
    worstLosingStreak: worstStreak,
    exposure: candles.length ? barsInMarket / candles.length : 0,
    cappedTrades: trades.filter(t => t.capped).length,
    buyAndHold: first && last ? last.close / first.open - 1 : 0,
    byYear,
  };
}
