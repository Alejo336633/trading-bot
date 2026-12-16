/**
 * Offline tests for the setup evaluator: synthetic hourly candles, no network.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSetup, normalizeSymbol } from '../src/setups/evaluate.js';

const H = 36e5;
const T0 = Date.parse('2026-12-01T00:00:00Z');
const c = (i, open, high, low, close) => ({ time: T0 + i * H, open, high, low, close });
const long = { direction: 'long', entry: 100, stopLoss: 95, takeProfit: 110, fecha: new Date(T0).toISOString() };
const short = { direction: 'short', entry: 100, stopLoss: 105, takeProfit: 90, fecha: new Date(T0).toISOString() };

test('a long that fills and reaches the target earns its R:R', () => {
  const out = evaluateSetup(long, [c(0, 103, 104, 99, 101), c(1, 101, 111, 100, 110)]);
  assert.equal(out.resultado, 'objetivo');
  assert.equal(out.r, 2);
  assert.equal(out.activado, T0);
});

test('a candle touching stop and target after filling counts as a stop', () => {
  const out = evaluateSetup(long, [c(0, 103, 104, 99, 101), c(1, 101, 112, 94, 100)]);
  assert.equal(out.resultado, 'stop');
  assert.equal(out.r, -1);
});

test('a setup never reached before it expires is "no activado"', () => {
  const s = { ...long, vence: new Date(T0 + 2 * H).toISOString() };
  const out = evaluateSetup(s, [c(0, 105, 106, 104, 105), c(1, 105, 107, 103, 106), c(2, 106, 107, 99, 100)]);
  assert.equal(out.resultado, 'no activado');
});

test('candles before the setup date are ignored', () => {
  const s = { ...long, fecha: new Date(T0 + H).toISOString() };
  const out = evaluateSetup(s, [c(0, 100, 111, 94, 110), c(1, 110, 112, 108, 111)]);
  assert.equal(out.resultado, 'esperando');
});

test('a gap through the entry still activates it', () => {
  // Closes at 102, next candle opens at 98: the entry at 100 was crossed in the gap.
  const out = evaluateSetup(long, [c(0, 103, 104, 101, 102), c(1, 98, 99, 97, 98)]);
  assert.equal(out.resultado, 'abierto');
  assert.ok(Math.abs(out.r - (-0.4)) < 1e-9);
});

test('a short is judged in the opposite direction', () => {
  const out = evaluateSetup(short, [c(0, 98, 101, 97, 99), c(1, 99, 100, 89, 90)]);
  assert.equal(out.resultado, 'objetivo');
  assert.equal(out.r, 2);
});

test('inconsistent levels are flagged instead of evaluated', () => {
  assert.equal(evaluateSetup({ ...long, stopLoss: 101 }, []).resultado, 'inválido');
  assert.equal(evaluateSetup({ ...long, direction: 'wait' }, []).resultado, 'inválido');
});

test('analyst symbols map to Binance pairs, others cannot be evaluated', () => {
  assert.equal(normalizeSymbol('BTCUSD'), 'BTC/USDT');
  assert.equal(normalizeSymbol('BINANCE:ETHUSDT'), 'ETH/USDT');
  assert.equal(normalizeSymbol('ES1!'), null);
});

test('SPY and QQQ setups are judged with stock candles, futures are not', async () => {
  const { candleSource } = await import('../src/setups/evaluate.js');
  assert.deepEqual(candleSource('BTCUSD'), { kind: 'crypto', key: 'BTC/USDT' });
  assert.deepEqual(candleSource('NASDAQ:QQQ'), { kind: 'stock', key: 'QQQ' });
  assert.deepEqual(candleSource('spy'), { kind: 'stock', key: 'SPY' });
  assert.equal(candleSource('ES1!'), null);
});
