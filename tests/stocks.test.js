/**
 * Offline tests for the stock candle parser (Yahoo chart format), no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYahooChart, isStock } from '../src/backtest/data.js';

const day = (iso) => Date.parse(iso) / 1000;
const chart = {
  chart: {
    result: [{
      timestamp: [day('2026-12-14T14:30:00Z'), day('2026-12-15T14:30:00Z'), day('2026-12-16T14:30:00Z')],
      indicators: {
        quote: [{ open: [100, null, 104], high: [110, 103, 106], low: [90, 99, 103], close: [100, 102, 105], volume: [5, 6, 7] }],
        adjclose: [{ adjclose: [50, 51, 105] }],
      },
    }],
  },
};

test('bars are scaled by adjclose/close so splits and dividends are included', () => {
  const rows = parseYahooChart(chart, Date.parse('2026-12-17T00:00:00Z'));
  assert.deepEqual(rows[0], [Date.parse('2026-12-14T14:30:00Z'), 50, 55, 45, 50, 5]);
});

test('days with missing values are dropped', () => {
  const rows = parseYahooChart(chart, Date.parse('2026-12-17T00:00:00Z'));
  assert.equal(rows.length, 2);
  assert.equal(rows[1][4], 105);
});

test('the current day is dropped until the regular session closes', () => {
  const rows = parseYahooChart(chart, Date.parse('2026-12-16T18:00:00Z'));
  assert.equal(rows.length, 1);
});

test('an error answer is reported instead of returning no candles', () => {
  assert.throws(() => parseYahooChart({ chart: { result: null, error: { description: 'No data found' } } }), /No data found/);
});

test('tickers are stocks, pairs with a slash are crypto', () => {
  assert.equal(isStock('SPY'), true);
  assert.equal(isStock('BTC/USDT'), false);
});

test('hourly bars are kept once their hour has passed', () => {
  const rows = parseYahooChart(chart, Date.parse('2026-12-16T15:45:00Z'), 36e5);
  assert.equal(rows.length, 2); // 14 Dec and 16 Dec 14:30 (15 Dec has a missing open)
});
