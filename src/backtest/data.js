/**
 * Historical candles from Binance's public market-data API (no API key, no
 * account access). Cached on disk so repeated runs do not re-download.
 */
import ccxt from 'ccxt';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CACHE_DIR = resolve(ROOT, 'data', 'candles');

const TF_MS = { '15m': 9e5, '1h': 36e5, '4h': 144e5, '1d': 864e5 };

export function timeframeMs(timeframe) {
  const ms = TF_MS[timeframe];
  if (!ms) throw new Error(`Timeframe no soportado: ${timeframe} (usa ${Object.keys(TF_MS).join(', ')})`);
  return ms;
}

export async function loadCandles(symbol, timeframe, sinceMs, { now = Date.now() } = {}) {
  const tf = timeframeMs(timeframe);
  const file = resolve(CACHE_DIR, `${symbol.replace('/', '')}-${timeframe}.json`);
  let rows = existsSync(file) ? JSON.parse(readFileSync(file, 'utf-8')) : [];
  if (rows.length && rows[0][0] > sinceMs + tf) rows = []; // cache starts too late: refetch

  // Public data comes from the real market, never from the testnet.
  const exchange = new ccxt.binance({ enableRateLimit: true, options: { defaultType: 'spot' } });
  let cursor = rows.length ? rows[rows.length - 1][0] + tf : sinceMs;
  while (cursor + tf <= now) {
    const batch = await exchange.fetchOHLCV(symbol, timeframe, cursor, 1000);
    if (!batch.length) break;
    rows.push(...batch);
    const next = batch[batch.length - 1][0] + tf;
    if (next <= cursor) break;
    cursor = next;
    if (batch.length < 1000) break;
  }

  // Drop a candle that has not closed yet, and anything before the start.
  rows = rows.filter(r => r[0] + tf <= now);
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify(rows));

  return rows
    .filter(r => r[0] >= sinceMs)
    .map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));
}

/** True for a stock or ETF ticker (SPY, QQQ); crypto pairs carry a slash (BTC/USDT). */
export const isStock = (symbol) => !String(symbol).includes('/');

const SESSION_MS = 6.5 * 36e5; // US regular session: the daily bar closes 6.5 h after its open

/**
 * Turns Yahoo's chart answer into daily candles adjusted for splits and
 * dividends (each bar scaled by adjclose/close), so "hold" includes dividends.
 * Drops days with missing values and the current day until the market closes.
 */
export function parseYahooChart(json, now = Date.now(), barMs = SESSION_MS) {
  const r = json?.chart?.result?.[0];
  if (!r || !r.timestamp) throw new Error(json?.chart?.error?.description || 'Respuesta de Yahoo sin datos');
  const q = r.indicators.quote[0];
  const adj = r.indicators.adjclose?.[0]?.adjclose;
  const rows = [];
  r.timestamp.forEach((t, i) => {
    const time = t * 1000;
    const [o, h, l, c] = [q.open[i], q.high[i], q.low[i], q.close[i]];
    if ([o, h, l, c].some(v => v === null || v === undefined) || time + barMs > now) return;
    const k = adj && Number.isFinite(adj[i]) ? adj[i] / c : 1;
    rows.push([time, o * k, h * k, l * k, c * k, q.volume[i] ?? 0]);
  });
  return rows;
}

/**
 * Stock/ETF candles from Yahoo Finance's public chart endpoint (unofficial, no key).
 * interval '1d' (adjusted for dividends, for backtests) or '60m' (as traded, for
 * judging setups whose levels are real prices; Yahoo keeps about two years of it).
 * Re-downloads the whole range each run; falls back to the cache if offline.
 */
export async function loadStockCandles(symbol, sinceMs, { now = Date.now(), interval = '1d' } = {}) {
  if (!['1d', '60m'].includes(interval)) throw new Error(`Intervalo no soportado para acciones: ${interval}`);
  const daily = interval === '1d';
  const from = daily ? sinceMs : Math.max(sinceMs, now - 729 * 864e5);
  const file = resolve(CACHE_DIR, `${symbol.toUpperCase()}-${interval}.json`);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol.toUpperCase())}`
    + `?period1=${Math.floor(from / 1000)}&period2=${Math.floor(now / 1000)}&interval=${interval}`
    + (daily ? '&events=div%7Csplit&includeAdjustedClose=true' : '');
  let rows;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error(`Yahoo respondió ${res.status}`);
    rows = parseYahooChart(await res.json(), now, daily ? SESSION_MS : 36e5);
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(file, JSON.stringify(rows));
  } catch (err) {
    if (!existsSync(file)) throw new Error(`No se pudieron bajar velas de ${symbol}: ${err.message}`);
    console.warn(`Aviso: ${err.message}; uso las velas guardadas de ${symbol}.`);
    rows = JSON.parse(readFileSync(file, 'utf-8'));
  }
  return rows
    .filter(r => r[0] >= sinceMs)
    .map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));
}
