/**
 * Writes the dashboard's data files to data/dashboard/*.json.
 *
 *   npm run dashboard:export
 *
 * Reads only local state (trades.json, setups/, config) plus public candles
 * from Binance for the backtest. It never touches the account or the API keys.
 */
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { config, isPaper } from './config.js';
import { loadCandles } from './backtest/data.js';
import { runBacktest } from './backtest/engine.js';
import { STRATEGIES } from './backtest/strategies.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'data', 'dashboard');
const BACKTEST_SINCE = '2021-01-01';
const round = (n, d = 2) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);

function loadJson(path, fallback) {
  try { return JSON.parse(readFileSync(path, 'utf-8')); } catch { return fallback; }
}

function journal() {
  const trades = loadJson(config.tradesPath, []);
  const rows = trades.map(t => ({
    id: t.id,
    par: t.symbol,
    estado: t.status,
    apertura: t.openedAt ?? null,
    cierre: t.closedAt ?? null,
    entrada: round(t.entry),
    stop: round(t.stopLoss),
    objetivo: round(t.takeProfit),
    salida: round(t.exitPrice),
    monto_usdt: round(t.amountUSDT),
    resultado_usdt: round(t.pnl),
    resultado_pct: round(t.pnlPercent),
    motivo_cierre: t.exitReason ?? null,
    protegida: t.status === 'open' ? Boolean(t.protection && !t.protection.error) : null,
  }));

  const closed = trades.filter(t => t.status === 'closed' && t.closedAt)
    .sort((a, b) => a.closedAt.localeCompare(b.closedAt));
  let equity = config.tradingCapital;
  const curve = [{ fecha: closed[0]?.openedAt ?? new Date().toISOString(), capital: round(equity), operacion: 'inicio' }];
  for (const t of closed) {
    equity += t.pnl || 0;
    curve.push({ fecha: t.closedAt, capital: round(equity), operacion: t.id });
  }

  const today = new Date().toISOString().slice(0, 10);
  const open = trades.filter(t => t.status === 'open' || t.status === 'pending');
  const todayPnl = trades.filter(t => t.closedAt?.startsWith(today)).reduce((s, t) => s + (t.pnl || 0), 0);
  const maxDailyLoss = config.tradingCapital * config.maxDailyLoss;
  const wins = closed.filter(t => t.pnl > 0).length;

  const estado = [{
    modo: isPaper() ? 'testnet' : 'real',
    capital_inicial: config.tradingCapital,
    capital_actual: round(equity),
    resultado_total: round(equity - config.tradingCapital),
    operaciones_cerradas: closed.length,
    operaciones_ganadas: wins,
    posiciones_abiertas: open.length,
    posiciones_max: config.maxOpenPositions,
    sin_proteccion: open.filter(t => t.status === 'open' && (!t.protection || t.protection.error)).length,
    perdida_hoy: round(Math.max(0, -todayPnl)),
    perdida_diaria_max: round(maxDailyLoss),
    riesgo_por_operacion_pct: round(config.maxRiskPerTrade * 100),
    exportado: new Date().toISOString(),
  }];

  return { rows, curve, estado, trades };
}

function setups(trades) {
  const dir = resolve(ROOT, 'setups');
  let files = [];
  try { files = readdirSync(dir).filter(f => f.endsWith('.json')); } catch { /* none */ }
  return files.map((f) => {
    const s = loadJson(resolve(dir, f), {});
    const risk = Math.abs((s.entry ?? 0) - (s.stopLoss ?? 0));
    const match = trades.find(t => t.symbol === s.symbol && t.stopLoss === s.stopLoss && t.takeProfit === s.takeProfit);
    return {
      archivo: f,
      par: s.symbol ?? null,
      direccion: s.direction ?? null,
      entrada: round(s.entry),
      stop: round(s.stopLoss),
      objetivo: round(s.takeProfit),
      rr: risk ? round(Math.abs(s.takeProfit - s.entry) / risk) : null,
      ejecutado: match ? 'sí' : 'no',
      resultado_usdt: match ? round(match.pnl) : null,
      motivo: s.reason ?? null,
    };
  });
}

/** Keep the last point of each ISO week so the curves stay small. */
function weekly(points) {
  const byWeek = new Map();
  for (const p of points) {
    const d = new Date(p.time);
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)));
    byWeek.set(monday.toISOString().slice(0, 10), p);
  }
  return [...byWeek.entries()].map(([semana, p]) => ({ semana, ...p }));
}

async function backtests() {
  const since = Date.parse(`${BACKTEST_SINCE}T00:00:00Z`);
  const summary = [];
  const curves = [];
  for (const symbol of config.pairs) {
    for (const tf of ['4h', '1d']) {
      const candles = await loadCandles(symbol, tf, since);
      const first = candles[0].open;
      for (const name of Object.keys(STRATEGIES)) {
        const strategy = STRATEGIES[name]();
        const { metrics: m, curve } = runBacktest(candles, strategy, {
          capital: config.tradingCapital, riskPerTrade: config.maxRiskPerTrade, rr: 2,
        });
        const combo = `${name} · ${symbol.replace('/USDT', '')} · ${tf}`;
        summary.push({
          combinacion: combo,
          estrategia: name,
          par: symbol,
          velas: tf,
          operaciones: m.trades,
          acierto_pct: round(m.winRate * 100, 1),
          expectativa_r: round(m.expectancyR),
          factor_beneficio: round(m.profitFactor),
          resultado_pct: round(m.netReturn * 100, 1),
          caida_max_pct: round(m.maxDrawdown * 100, 1),
          peor_racha: m.worstLosingStreak,
          mantener_pct: round(m.buyAndHold * 100, 1),
          desde: new Date(candles[0].time).toISOString().slice(0, 10),
          hasta: new Date(candles[candles.length - 1].time).toISOString().slice(0, 10),
        });
        const closeAt = new Map(candles.map(c => [c.time, c.close]));
        for (const p of weekly(curve)) {
          curves.push({
            combinacion: combo,
            semana: p.semana,
            capital: round(p.equity),
            mantener: round(config.tradingCapital * closeAt.get(p.time) / first),
          });
        }
      }
    }
  }
  return { summary, curves };
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const j = journal();
  const bt = await backtests();
  const files = {
    'estado.json': j.estado,
    'operaciones.json': j.rows,
    'capital-testnet.json': j.curve,
    'setups.json': setups(j.trades),
    'backtest-resumen.json': bt.summary,
    'backtest-curvas.json': bt.curves,
  };
  for (const [name, rows] of Object.entries(files)) {
    writeFileSync(resolve(OUT, name), JSON.stringify(rows));
    console.log(`${name}: ${rows.length} filas`);
  }
  console.log(`Escrito en ${OUT}`);
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
