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
