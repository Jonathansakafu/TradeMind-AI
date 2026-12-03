// Pure parts of the robot: indicators, strategy catalog, sizing, symbol
// mapping, daily limit, MetaApi result codes.
const test = require("node:test");
const assert = require("node:assert/strict");
const I = require("../services/robot/indicators");
const strategies = require("../services/robot/strategies");
const { mapBrokerSymbols } = require("../services/robot/symbols");
const engine = require("../services/robot/engine");
const metaApi = require("../services/robot/brokers/metaApi");
const { usdValue } = require("../services/robot/brokers/paper");
const { candles, HOUR } = require("./helpers");
const { fourHourBuckets } = require("../services/ruleStrategy")._internals;

test("indicators: known values", () => {
  assert.deepEqual(I.sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
  const e = I.ema([10, 10, 10, 20], 3);
  assert.equal(e[3], 15); // k = 0.5
  const r = I.rsi([1, 2, 3, 4, 5], 14);
  assert.equal(r[4], 100); // only gains
  const flat = I.atr([{ high: 2, low: 1, close: 1.5 }, { high: 2, low: 1, close: 1.5 }], 14);
  assert.equal(flat[1], 1);
  const bb = I.bollinger([1, 1, 1, 1], 2);
  assert.equal(bb.upper[3], 1);
  const dc = I.donchian([{ high: 1, low: 0 }, { high: 3, low: 1 }, { high: 2, low: 1 }], 2);
  assert.deepEqual([dc.hi[2], dc.lo[2]], [3, 0]);
});

test("indicators: no lookahead in swing points", () => {
  const bars = candles({ n: 200 });
  const full = I.swings(bars, 2), cut = I.swings(bars.slice(0, 120), 2);
  for (let i = 0; i < 120; i++) {
    assert.equal(full.lastHigh[i], cut.lastHigh[i]);
    assert.equal(full.lastLow[i], cut.lastLow[i]);
  }
});

test("catalog: 30+ strategies with unique keys, valid fields", () => {
  const S = strategies.STRATEGIES;
  assert.ok(S.length >= 30, `only ${S.length} strategies`);
  assert.equal(new Set(S.map((s) => s.key)).size, S.length);
  for (const s of S) {
    assert.ok(["15m", "1h", "4h"].includes(s.tf), s.key);
    assert.ok(s.stopAtr > 0 && s.targetR > 0 && s.maxHoldHours > 0, s.key);
    assert.ok(s.label && s.description && s.group, s.key);
  }
  assert.equal(strategies.describe().length, S.length);
});

// Every strategy on synthetic candles of its timeframe: never throws, and a
// setup is always { dir: +-1, risk > 0, detail }. Also: the result on candle
// i doesn't change when later candles are added (no lookahead).
test("catalog: every setup runs, has a valid shape and no lookahead", () => {
  const end = Date.UTC(2026, 11, 2, 12);
  const m15 = candles({ n: 4 * 24 * 90, ms: HOUR / 4, end, amp: 6, drift: 0.02 });
  const group = (bars, ms) => require("../scripts/robotBacktest").group(bars, ms);
  const h1 = group(m15, HOUR);
  const h4 = fourHourBuckets(h1).map(({ t, open, high, low, close }) => ({ t, open, high, low, close }));
  const byTf = { "15m": m15, "1h": h1, "4h": h4 };
  let fired = 0;
  for (const s of strategies.STRATEGIES) {
    const bars = byTf[s.tf];
    const P = strategies.prepare(bars, { h4, h1 });
    const from = Math.max(s.minBars, 2);
    const cutAt = bars.length - 40;
    const Pcut = strategies.prepare(bars.slice(0, cutAt), { h4: h4.filter((b) => b.t + 4 * HOUR <= bars[cutAt - 1].t + strategies.TF_MS[s.tf]), h1: h1.filter((b) => b.t + HOUR <= bars[cutAt - 1].t + strategies.TF_MS[s.tf]) });
    for (let i = from; i < bars.length; i++) {
      const sig = strategies.signalAt(s, P, i);
      if (!sig) continue;
      fired++;
      assert.ok(sig.dir === 1 || sig.dir === -1, s.key);
      assert.ok(sig.risk > 0 && typeof sig.detail === "string", s.key);
      if (i < cutAt) {
        const again = strategies.signalAt(s, Pcut, i);
        assert.deepEqual(again && again.dir, sig.dir, `${s.key} changed at ${i} with later candles`);
      }
    }
  }
  assert.ok(fired > 0);
});

test("sizeVolume: risk-based lots, rounded down, min/max respected", () => {
  // Gold: tick 0.01, $1 per tick per lot -> a $10 stop = $1000 per lot.
  const spec = { tickSize: 0.01, minVolume: 0.01, maxVolume: 50, volumeStep: 0.01 };
  let r = engine.sizeVolume({ riskMoney: 100, stopDist: 10, spec, price: { lossTickValue: 1 }, maxLot: 5 });
  assert.equal(r.volume, 0.1);
  assert.ok(Math.abs(r.risk - 100) < 1e-9);
  r = engine.sizeVolume({ riskMoney: 105, stopDist: 10, spec, price: { lossTickValue: 1 }, maxLot: 5 });
  assert.equal(r.volume, 0.1); // never more than the chosen risk
  r = engine.sizeVolume({ riskMoney: 5, stopDist: 10, spec, price: { lossTickValue: 1 }, maxLot: 5 });
  assert.equal(r.volume, 0);
  assert.match(r.reason, /too small/);
  r = engine.sizeVolume({ riskMoney: 1e6, stopDist: 10, spec, price: { lossTickValue: 1 }, maxLot: 2 });
  assert.equal(r.volume, 2);
  r = engine.sizeVolume({ riskMoney: 1e6, stopDist: 10, spec: { ...spec, volumeStep: 0.1, minVolume: 0.1 }, price: { lossTickValue: 1 }, maxLot: 1.25 });
  assert.equal(r.volume, 1.2);
  assert.equal(engine.sizeVolume({ riskMoney: 10, stopDist: 1, spec, price: {} }).volume, 0);
});

test("paper usdValue: USD-quoted and USD-based pairs", () => {
  assert.equal(usdValue("EURUSD", 0.001, 1, 1.1), 100);   // 10 pips x $10
  assert.equal(usdValue("XAUUSD", 1, 1, 4000), 100);      // $1 x 100 oz
  assert.ok(Math.abs(usdValue("USDJPY", 0.1, 1, 150) - 66.6667) < 1e-3); // 10 pips = 10,000 JPY
});

test("mapBrokerSymbols: suffixes, prefixes and aliases, no false matches", () => {
  assert.deepEqual(mapBrokerSymbols(["EURUSD", "XAUUSD", "GBPUSD"]).XAUUSD, "XAUUSD");
  const m = mapBrokerSymbols(["EURUSDm", "XAUUSDm", "GBPUSD.pro", "USDJPY#", "GOLDEUR", "AUDUSD.PRO", "m.NZDUSD", "USDCADX"]);
  assert.equal(m.EURUSD, "EURUSDm");
  assert.equal(m.XAUUSD, "XAUUSDm");
  assert.equal(m.GBPUSD, "GBPUSD.pro");
  assert.equal(m.USDJPY, "USDJPY#");
  assert.equal(m.AUDUSD, "AUDUSD.PRO");
  assert.equal(m.NZDUSD, "m.NZDUSD");
  assert.equal(m.USDCAD, undefined);
  assert.equal(mapBrokerSymbols(["GOLD", "GOLDEUR"]).XAUUSD, "GOLD");
  assert.equal(mapBrokerSymbols(["GOLDEUR"]).XAUUSD, undefined);
});

test("dailyLimit: halts once equity falls X% below the day's start, resets next day", () => {
  const acc = { dailyLossLimitPercent: 5, day: null };
  const d1 = Date.UTC(2026, 11, 3, 8);
  let r = engine.dailyLimit(acc, 1000, d1);
  assert.equal(r.day.startEquity, 1000);
  acc.day = r.day;
  r = engine.dailyLimit(acc, 960, d1 + HOUR);
  assert.equal(r.day.halted, false);
  r = engine.dailyLimit(acc, 950, d1 + 2 * HOUR);
  assert.ok(r.day.halted && r.newlyHalted);
  acc.day = r.day;
  r = engine.dailyLimit(acc, 900, d1 + 3 * HOUR);
  assert.ok(r.day.halted && !r.newlyHalted);
  r = engine.dailyLimit(acc, 900, d1 + 24 * HOUR);
  assert.equal(r.day.halted, false);
  assert.equal(r.day.startEquity, 900);
});

test("tradablePairs: only backtest-passed pairs unless allowUntested", () => {
  const bt = engine.loadBacktests().results;
  const sym = Object.keys(bt).find((s) => Object.values(bt[s]).some((r) => r.passed)) || "XAUUSD";
  const pass = Object.keys(bt[sym] || {}).find((k) => bt[sym][k].passed);
  const fail = strategies.STRATEGIES.map((s) => s.key).find((k) => !bt[sym]?.[k]?.passed);
  const acc = { strategies: [pass, fail, "nope"].filter(Boolean), symbols: [sym, "BTCUSD"], allowUntested: false };
  assert.deepEqual(engine.tradablePairs(acc).map(([s, y]) => `${s.key}:${y}`), pass ? [`${pass}:${sym}`] : []);
  acc.allowUntested = true;
  assert.equal(engine.tradablePairs(acc).length, [pass, fail].filter(Boolean).length);
});

test("MetaApi trade result: success by numericCode, HTTP 200 rejection is a failure", () => {
  assert.equal(metaApi._tradeResult({ numericCode: 10009, stringCode: "TRADE_RETCODE_DONE", orderId: "1" }).ok, true);
  assert.equal(metaApi._tradeResult({ numericCode: 10006, stringCode: "TRADE_RETCODE_REJECT", message: "Request rejected" }).ok, false);
  assert.equal(metaApi._tradeResult({ numericCode: 10008, positionId: 46648037 }).positionId, "46648037");
});
