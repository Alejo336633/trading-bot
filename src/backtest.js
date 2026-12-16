/**
 * Backtest CLI.
 *
 *   npm run backtest -- --symbol BTC/USDT --tf 4h --since 2021-01-01 --strategy breakout
 *   npm run backtest -- --all            (both strategies, BTC and ETH, 4h and 1d)
 *   npm run backtest -- --stocks --since 2015-01-01   (both strategies, SPY and QQQ, daily)
 *   npm run backtest -- --symbol SPY --tf 1d          (any stock or ETF ticker: daily only)
 *
 * Options: --rr 2  --risk 0.02  --capital 1000  --max-bars 0  --trades
 */
import { config } from './config.js';
import { loadCandles, loadStockCandles, isStock } from './backtest/data.js';
import { runBacktest } from './backtest/engine.js';
import { STRATEGIES } from './backtest/strategies.js';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) args[key] = true;
    else { args[key] = next; i++; }
  }
  return args;
}

const pct = (x, d = 1) => `${(x * 100).toFixed(d)} %`;
const num = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : '∞');
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

function printReport(symbol, tf, strategy, candles, result, showTrades) {
  const m = result.metrics;
  const o = result.options;
  console.log(`\n=== ${strategy.name} · ${symbol} · ${tf} · ${day(candles[0].time)} a ${day(candles[candles.length - 1].time)} ===`);
  console.log(`Regla: ${strategy.describe}; objetivo ${o.rr}R`);
  console.log(`Capital ${o.capital} USDT, riesgo ${pct(o.riskPerTrade)} por operación, comisión ${pct(o.feeRate, 2)} por lado`);
  console.log(`Operaciones:        ${m.trades} (${m.wins} ganadas, ${m.losses} perdidas, acierto ${pct(m.winRate)})`);
  console.log(`Expectativa:        ${num(m.expectancyR)} R por operación (media ganadora ${num(m.avgWinR)} R, perdedora ${num(m.avgLossR)} R)`);
  console.log(`Factor de beneficio: ${num(m.profitFactor)}`);
  console.log(`Resultado neto:     ${pct(m.netReturn)} (capital final ${num(m.finalEquity)} USDT)`);
  console.log(`Caída máxima:       ${pct(m.maxDrawdown)} · peor racha: ${m.worstLosingStreak} pérdidas seguidas`);
  console.log(`Tiempo en mercado:  ${pct(m.exposure)} · comprar y mantener: ${pct(m.buyAndHold)}`);
  if (m.cappedTrades) {
    console.log(`Nota: ${m.cappedTrades} operaciones quedaron más pequeñas de lo planeado (sin apalancamiento el stop estaba demasiado cerca).`);
  }
  console.log('Por año:');
  for (const [year, y] of Object.entries(m.byYear)) {
    console.log(`  ${year}: ${String(y.trades).padStart(3)} ops, acierto ${pct(y.wins / y.trades).padStart(7)}, ${num(y.r).padStart(7)} R, ${num(y.pnl).padStart(9)} USDT`);
  }
  if (showTrades) {
    console.log('Operaciones:');
    for (const t of result.trades) {
      console.log(`  ${day(t.entryTime)} → ${day(t.exitTime)}  ${num(t.entry)} → ${num(t.exit)}  ${t.reason.padEnd(6)} ${num(t.r).padStart(6)} R  ${num(t.pnl).padStart(8)} USDT`);
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const since = Date.parse(`${args.since || '2021-01-01'}T00:00:00Z`);
  if (Number.isNaN(since)) throw new Error('--since debe ser una fecha AAAA-MM-DD');

  const options = {
    capital: parseFloat(args.capital || config.tradingCapital),
    riskPerTrade: parseFloat(args.risk || config.maxRiskPerTrade),
    rr: parseFloat(args.rr || 2),
    maxBars: parseInt(args['max-bars'] || 0, 10),
  };

  const stocks = Boolean(args.stocks);
  const symbols = stocks ? ['SPY', 'QQQ'] : args.all ? config.pairs : [args.symbol || 'BTC/USDT'];
  const timeframes = stocks ? ['1d'] : args.all ? ['4h', '1d'] : [args.tf || '4h'];
  const names = args.all || stocks ? Object.keys(STRATEGIES) : [args.strategy || 'breakout'];
  for (const n of names) {
    if (!STRATEGIES[n]) throw new Error(`Estrategia desconocida: ${n} (hay: ${Object.keys(STRATEGIES).join(', ')})`);
  }

  const summary = [];
  for (const symbol of symbols) {
    for (const tf of timeframes) {
      if (isStock(symbol) && tf !== '1d') throw new Error(`Para acciones solo hay velas diarias: usa --tf 1d (${symbol})`);
      const candles = isStock(symbol) ? await loadStockCandles(symbol, since) : await loadCandles(symbol, tf, since);
      if (candles.length < 300) throw new Error(`Pocas velas para ${symbol} ${tf}: ${candles.length}`);
      for (const n of names) {
        const strategy = STRATEGIES[n]();
        const result = runBacktest(candles, strategy, options);
        printReport(symbol, tf, strategy, candles, result, Boolean(args.trades));
        summary.push({ n, symbol, tf, m: result.metrics });
      }
    }
  }

  if (summary.length > 1) {
    console.log('\n=== Resumen ===');
    console.log('estrategia  par       tf   ops  acierto  expect.R  factor  neto      caída máx  mantener');
    for (const { n, symbol, tf, m } of summary) {
      console.log([
        n.padEnd(11), symbol.padEnd(9), tf.padEnd(4), String(m.trades).padStart(4),
        pct(m.winRate).padStart(8), num(m.expectancyR).padStart(9), num(m.profitFactor).padStart(7),
        pct(m.netReturn).padStart(9), pct(m.maxDrawdown).padStart(10), pct(m.buyAndHold).padStart(9),
      ].join(' '));
    }
  }
  console.log('\nUn backtest describe el pasado con reglas fijas; no garantiza resultados futuros.');
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
