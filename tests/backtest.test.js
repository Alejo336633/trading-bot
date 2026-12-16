/**
 * Offline tests for the backtest engine: synthetic candles, no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runBacktest } from '../src/backtest/engine.js';
import { breakout, pullback, sma, ema } from '../src/backtest/strategies.js';

const candle = (time, open, high, low, close) => ({ time, open, high, low, close, volume: 1 });
const flat = (time, price = 100) => candle(time, price, price + 1, price - 1, price);

/** Strategy that signals once, at candle `at`, with the given stop. */
const once = (at, stopLoss, takeProfit) => ({
  name: 'once',
  prepare: () => (i) => (i === at ? { stopLoss, takeProfit } : null),
});

const noCosts = { feeRate: 0, slippage: 0, capital: 1000, riskPerTrade: 0.02, rr: 2 };

test('a signal on candle i is filled at the open of candle i+1', () => {
  const candles = [flat(0), flat(1), candle(2, 104, 105, 103, 104), flat(3, 104), flat(4, 104)];
  const { trades } = runBacktest(candles, once(1, 90), noCosts);
  assert.equal(trades.length, 1);
  assert.equal(trades[0].entryTime, 2);
  assert.equal(trades[0].entry, 104);
});

test('a stop costs exactly the risk per trade when there are no fees', () => {
  const candles = [flat(0), flat(1), candle(2, 100, 101, 94, 95), flat(3, 95)];
  const { trades, metrics } = runBacktest(candles, once(0, 95), noCosts);
  // Entry at candle 1 open (100), stop 95: risk 5 per unit, 20 USDT at risk -> 4 units.
  assert.equal(trades[0].reason, 'stop');
  assert.equal(trades[0].units, 4);
  assert.ok(Math.abs(trades[0].r + 1) < 1e-9);
  assert.ok(Math.abs(metrics.finalEquity - 980) < 1e-9);
});

test('a target at 2R earns twice the risk', () => {
  const candles = [flat(0), flat(1), candle(2, 100, 111, 99, 110), flat(3, 110)];
  const { trades, metrics } = runBacktest(candles, once(0, 95), noCosts);
  assert.equal(trades[0].reason, 'target');
  assert.equal(trades[0].exit, 110);
  assert.ok(Math.abs(metrics.finalEquity - 1040) < 1e-9);
});

test('a candle that touches stop and target counts as a stop', () => {
  const candles = [flat(0), candle(1, 100, 120, 90, 110), flat(2, 110)];
  const { trades } = runBacktest(candles, once(0, 95), noCosts);
  assert.equal(trades[0].reason, 'stop');
});

test('a gap below the stop exits at the open, losing more than 1R', () => {
  const candles = [flat(0), flat(1), candle(2, 90, 91, 89, 90), flat(3, 90)];
  const { trades } = runBacktest(candles, once(0, 95), noCosts);
  assert.equal(trades[0].exit, 90);
  assert.ok(trades[0].r < -1.9);
});

test('position size never exceeds equity (no leverage)', () => {
  // Stop 0.1 away: risk sizing wants 200 units (20,000 USDT) with 1,000 USDT.
  const candles = [flat(0), flat(1), flat(2), flat(3)];
  const { trades } = runBacktest(candles, once(0, 99.9, 200), { ...noCosts, maxBars: 2 });
  assert.equal(trades.length, 1);
  assert.ok(trades[0].capped);
  assert.ok(trades[0].units * trades[0].entry <= 1000 + 1e-9);
});

test('fees and slippage make a round trip at the same price a loss', () => {
  const candles = [flat(0), flat(1), flat(2), flat(3)];
  const { trades } = runBacktest(candles, once(0, 90, 200), { capital: 1000, maxBars: 2 });
  assert.equal(trades[0].reason, 'time');
  assert.ok(trades[0].pnl < 0);
});

test('a signal whose stop is above the next open is skipped', () => {
  const candles = [flat(0), candle(1, 80, 81, 79, 80), flat(2, 80)];
  const { trades } = runBacktest(candles, once(0, 95), noCosts);
  assert.equal(trades.length, 0);
});

test('strategies do not read candles after the one being evaluated', () => {
  const base = [];
  let price = 100;
  for (let i = 0; i < 400; i++) {
    price += Math.sin(i / 7) * 2 + (i % 13 === 0 ? 3 : 0) + 0.05;
    base.push(candle(i, price - 0.5, price + 1.5, price - 1.5, price));
  }
  for (const make of [breakout, pullback]) {
    const full = make().prepare(base);
    for (const i of [250, 300, 350]) {
      const truncated = make().prepare(base.slice(0, i + 1));
      assert.deepEqual(full(i), truncated(i));
    }
  }
});

test('breakout signals only on a close above the previous highs', () => {
  const candles = [];
  for (let i = 0; i < 25; i++) candles.push(flat(i, 100));
  candles.push(candle(25, 100, 106, 99.5, 105));
  const signalAt = breakout().prepare(candles);
  assert.equal(signalAt(24), null);
  assert.deepEqual(signalAt(25), { stopLoss: 99 });
});

test('moving averages match hand-computed values', () => {
  assert.deepEqual(sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
  const e = ema([1, 2, 3, 4], 2);
  assert.equal(e[1], 1.5);
  assert.ok(Math.abs(e[2] - 2.5) < 1e-9);
});
