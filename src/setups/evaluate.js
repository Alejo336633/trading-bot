/**
 * Judges how a saved setup would have played out, from candles, without
 * trading it. Used to measure the daily analyst's setups.
 *
 * Rules (conservative, same spirit as the backtest):
 *  - Only candles that open at or after the setup's `fecha` count.
 *  - The setup activates on the first candle whose range (stretched to the
 *    previous close, to catch gaps) contains the entry price.
 *  - If `vence` passes before activation, the result is "no activado".
 *  - After activation, a candle touching the stop counts as a stop, even if
 *    it also touched the target (worst case).
 *  - No fees: this measures the analyst's calls, not the bot's execution.
 */

const ALIASES = {
  BTCUSD: 'BTC/USDT', BTCUSDT: 'BTC/USDT', 'BTC/USD': 'BTC/USDT', 'BTC/USDT': 'BTC/USDT',
  ETHUSD: 'ETH/USDT', ETHUSDT: 'ETH/USDT', 'ETH/USD': 'ETH/USDT', 'ETH/USDT': 'ETH/USDT',
};

/** US ETFs the analyst may save; judged with Yahoo's hourly candles as traded. */
const STOCKS = { SPY: 'SPY', 'AMEX:SPY': 'SPY', 'NYSEARCA:SPY': 'SPY', QQQ: 'QQQ', 'NASDAQ:QQQ': 'QQQ' };

/**
 * Where a setup's candles come from: {kind:'crypto', key:'BTC/USDT'},
 * {kind:'stock', key:'SPY'}, or null when it can't be evaluated (futures, forex…).
 */
export function candleSource(symbol) {
  const pair = normalizeSymbol(symbol);
  if (pair) return { kind: 'crypto', key: pair };
  const ticker = STOCKS[String(symbol ?? '').toUpperCase().trim()];
  return ticker ? { kind: 'stock', key: ticker } : null;
}

/** Binance pair for a setup's symbol, or null when it isn't a crypto pair the bot trades. */
export function normalizeSymbol(symbol) {
  if (!symbol) return null;
  const key = String(symbol).toUpperCase().replace(/^BINANCE:/, '').trim();
  return ALIASES[key] ?? null;
}

/**
 * @returns {{resultado: string, r: number|null, activado: number|null, cerrado: number|null}}
 *   resultado: "objetivo" | "stop" | "abierto" | "esperando" | "no activado" | "sin datos" | "inválido"
 */
export function evaluateSetup(setup, candles, now = Date.now()) {
  const none = (resultado) => ({ resultado, r: null, activado: null, cerrado: null });
  const { entry, stopLoss, takeProfit } = setup;
  const long = setup.direction === 'long';
  const short = setup.direction === 'short';
  if (!(long || short) || ![entry, stopLoss, takeProfit].every(Number.isFinite)) return none('inválido');
  if (long && !(stopLoss < entry && entry < takeProfit)) return none('inválido');
  if (short && !(takeProfit < entry && entry < stopLoss)) return none('inválido');

  const start = Date.parse(setup.fecha);
  if (Number.isNaN(start)) return none('sin datos');
  const expires = setup.vence ? Date.parse(setup.vence) : Infinity;
  const risk = Math.abs(entry - stopLoss);
  const rr = Math.abs(takeProfit - entry) / risk;

  let prevClose = null;
  let activated = null;
  let last = null;
  for (const c of candles) {
    if (c.time < start) { prevClose = c.close; continue; }
    last = c;
    if (activated === null) {
      if (c.time >= expires) return { ...none('no activado'), cerrado: expires };
      const lo = Math.min(c.low, prevClose ?? c.low);
      const hi = Math.max(c.high, prevClose ?? c.high);
      prevClose = c.close;
      if (entry < lo || entry > hi) continue;
      activated = c.time;
    }
    const hitStop = long ? c.low <= stopLoss : c.high >= stopLoss;
    const hitTarget = long ? c.high >= takeProfit : c.low <= takeProfit;
    if (hitStop) return { resultado: 'stop', r: -1, activado: activated, cerrado: c.time };
    if (hitTarget) return { resultado: 'objetivo', r: rr, activado: activated, cerrado: c.time };
  }

  if (activated === null) {
    if (!last && Number.isFinite(expires) && now >= expires) return { ...none('no activado'), cerrado: expires };
    return none(last || now >= start ? 'esperando' : 'sin datos');
  }
  const move = long ? last.close - entry : entry - last.close;
  return { resultado: 'abierto', r: move / risk, activado: activated, cerrado: null };
}
