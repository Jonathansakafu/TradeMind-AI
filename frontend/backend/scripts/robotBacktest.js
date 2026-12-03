// Backtest every robot strategy (services/robot/strategies.js) on every
// robot symbol and write data/robotBacktests.json -- the results the Robot
// page shows next to each checkbox, and which setups are ticked by default.
//
// Data: Dukascopy 15m bid candles, one JSON file per month per symbol
// (as dukascopy-node writes them: [{ timestamp, open, high, low, close }]):
//   node scripts/robotBacktest.js <dataDir>   (dataDir/<symbol lowercase>/YYYY-MM.json)
//
// Rules of the test (same as the engine): a setup on a closed candle enters
// at the next candle's open, unless that is more than 0.5 ATR from the
// setup close; stop and target from the strategy; the stop is checked
// before the target inside a 15m candle; closed at market after
// maxHoldHours; one open trade per strategy per symbol; spread charged
// once per trade. In-sample = before 2026, unseen = 2026 on.
const fs = require("fs");
const path = require("path");
const { STRATEGIES, prepare, signalAt, TF_MS } = require("../services/robot/strategies");
const { fourHourBuckets } = require("../services/ruleStrategy")._internals;
const { SYMBOLS } = require("../services/robot/symbols");

const HOUR = 3600e3;
const SPLIT = Date.parse("2026-01-01");
const START = Date.parse("2024-06-01"); // earlier candles only warm up the indicators
// A setup passes when it made money in both periods with a profit factor
// of at least PASS_PF and enough trades to mean something.
const PASS_PF = 1.15, MIN_TRADES = 40, MIN_UNSEEN = 12;

function group(bars, ms) {
  const out = [];
  for (const b of bars) {
    const t = Math.floor(b.t / ms) * ms, cur = out[out.length - 1];
    if (!cur || cur.t !== t) out.push({ t, open: b.open, high: b.high, low: b.low, close: b.close });
    else { cur.high = Math.max(cur.high, b.high); cur.low = Math.min(cur.low, b.low); cur.close = b.close; }
  }
  return out;
}

function load(dir) {
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()
    .flatMap((f) => JSON.parse(fs.readFileSync(path.join(dir, f))))
    .map((c) => ({ t: c.timestamp, open: c.open, high: c.high, low: c.low, close: c.close }))
    .filter((b) => b.high > b.low || b.open !== b.close) // flat weekend fillers
    .sort((a, b) => a.t - b.t)
    .filter((b, i, a) => !i || a[i - 1].t !== b.t);
}

// Pure: the trades of strategy s on prepared candles, resolved on m15.
function simulate(s, P, m15, spread) {
  const bars = P.bars, out = [];
  let openUntil = -Infinity, j = 0;
  for (let i = 2; i < bars.length - 1; i++) {
    const t = bars[i].t + TF_MS[s.tf];
    if (t < START || bars[i + 1].t < openUntil) continue;
    const sig = signalAt(s, P, i);
    if (!sig) continue;
    const nb = bars[i + 1];
    if (nb.t - t > 2 * HOUR) continue;            // weekend / gap: the live robot would see a stale candle
    const entry = nb.open;
    if (Math.abs(entry - bars[i].close) > 0.5 * sig.atr) continue;
    const { dir, risk } = sig, sl = entry - dir * risk, tp = entry + dir * s.targetR * risk;
    const end = nb.t + s.maxHoldHours * HOUR;
    while (j < m15.length && m15[j].t < nb.t) j++;
    let k = j, res = null, last = entry, lastT = nb.t;
    for (; k < m15.length && m15[k].t < end; k++) {
      const c = m15[k];
      if (dir === 1 ? c.low <= sl : c.high >= sl) { res = { out: "loss", r: -1, exitT: c.t + TF_MS["15m"] }; break; }
      if (dir === 1 ? c.high >= tp : c.low <= tp) { res = { out: "win", r: s.targetR, exitT: c.t + TF_MS["15m"] }; break; }
      last = c.close; lastT = c.t + TF_MS["15m"];
    }
    if (!res) res = { out: "expired", r: ((last - entry) * dir) / risk, exitT: lastT };
    res.r -= spread / risk;
    out.push({ t: nb.t, dir, ...res });
    openUntil = res.exitT;
  }
  return out;
}

function stats(trades, from, to) {
  const tt = trades.filter((x) => x.t >= from && x.t < to);
  const w = tt.filter((x) => x.out === "win").length, l = tt.filter((x) => x.out === "loss").length;
  const gw = tt.filter((x) => x.r > 0).reduce((a, x) => a + x.r, 0), gl = -tt.filter((x) => x.r < 0).reduce((a, x) => a + x.r, 0);
  let eq = 0, peak = 0, dd = 0;
  for (const x of tt) { eq += x.r; peak = Math.max(peak, eq); dd = Math.max(dd, peak - eq); }
  const weeks = Math.max(1, (to - from) / (7 * 24 * HOUR));
  return {
    trades: tt.length,
    perWeek: +(tt.length / weeks).toFixed(2),
    winRate: w + l ? Math.round((100 * w) / (w + l)) : null,          // TP vs SL
    inProfit: tt.length ? Math.round((100 * tt.filter((x) => x.r > 0).length) / tt.length) : null,
    netR: +eq.toFixed(1),
    avgR: tt.length ? +(eq / tt.length).toFixed(2) : null,
    profitFactor: gl ? +(gw / gl).toFixed(2) : (gw ? 99 : null),
    maxDrawdownR: +dd.toFixed(1),
    // A setup that only made money one way may just have ridden the
    // period's trend (gold rose most of 2024-2026).
    buy: side(tt, 1), sell: side(tt, -1),
  };
}
function side(tt, dir) {
  const s = tt.filter((x) => x.dir === dir);
  return { trades: s.length, netR: +s.reduce((a, x) => a + x.r, 0).toFixed(1) };
}

function main(dataDir) {
  const results = {}, started = Date.now();
  let from = Infinity, to = 0;
  for (const sym of SYMBOLS) {
    const dir = path.join(dataDir, sym.symbol.toLowerCase());
    if (!fs.existsSync(dir)) { console.log(`skip ${sym.symbol}: no data in ${dir}`); continue; }
    const m15 = load(dir);
    const h1 = group(m15, HOUR);
    const h4 = fourHourBuckets(h1).map(({ t, open, high, low, close }) => ({ t, open, high, low, close }));
    const ctx = { h4, h1 };
    const P = { "15m": prepare(m15, ctx), "1h": prepare(h1, ctx), "4h": prepare(h4, ctx) };
    const end = m15[m15.length - 1].t + TF_MS["15m"];
    from = Math.min(from, START); to = Math.max(to, end);
    results[sym.symbol] = {};
    for (const s of STRATEGIES) {
      const trades = simulate(s, P[s.tf], m15, sym.spread);
      const all = stats(trades, START, end), inS = stats(trades, START, SPLIT), out = stats(trades, SPLIT, end);
      const passed = all.trades >= MIN_TRADES && out.trades >= MIN_UNSEEN
        && inS.netR > 0 && out.netR > 0 && inS.profitFactor >= PASS_PF && out.profitFactor >= PASS_PF;
      results[sym.symbol][s.key] = { ...all, inSample: pick(inS), unseen: pick(out), passed };
    }
    const passed = Object.entries(results[sym.symbol]).filter(([, r]) => r.passed).map(([k]) => k);
    console.log(`${sym.symbol}: ${m15.length} 15m candles, passed ${passed.length}: ${passed.join(", ")}`);
  }
  const doc = {
    generatedAt: new Date().toISOString(),
    data: "Dukascopy 15m bid candles",
    period: { from: new Date(from).toISOString().slice(0, 10), split: new Date(SPLIT).toISOString().slice(0, 10), to: new Date(to).toISOString().slice(0, 10) },
    rules: `next-candle entry, stop before target inside a 15m candle, spread charged, one open trade per setup and symbol; passed = profit factor >= ${PASS_PF} and net R > 0 both before and after the split, >= ${MIN_TRADES} trades (>= ${MIN_UNSEEN} after the split)`,
    results,
  };
  const outFile = path.join(__dirname, "..", "data", "robotBacktests.json");
  fs.writeFileSync(outFile, JSON.stringify(doc, null, 1));
  console.log(`wrote ${outFile} in ${((Date.now() - started) / 1000).toFixed(0)} s`);
}
const pick = ({ trades, winRate, netR, profitFactor }) => ({ trades, winRate, netR, profitFactor });

module.exports = { simulate, stats, group, load };
if (require.main === module) main(process.argv[2] || "./backtest-data");
