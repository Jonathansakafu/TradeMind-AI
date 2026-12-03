// The robot engine end to end on an in-memory MongoDB: a paper account
// trades a setup, the target is hit, the result lands in the journal;
// and every risk rule (max open, news, daily loss limit, live
// confirmation, time limit, broker rejection, no duplicates).
const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { startDb, stopDb, clearDb, candles, HOUR } = require("./helpers");
const strategies = require("../services/robot/strategies");
const engine = require("../services/robot/engine");
const RobotAccount = require("../models/RobotAccount");
const RobotTrade = require("../models/RobotTrade");
const RobotEvent = require("../models/RobotEvent");
const Trade = require("../models/Trade");
const paper = require("../services/robot/brokers/paper");

// Test-only strategies: a BUY on whatever candle is the last one.
const lastCandle = (dir) => (P, i) => (i === P.bars.length - 1 ? { dir, detail: "test setup" } : null);
strategies.STRATEGIES.push(
  { key: "test_buy", group: "Test", tf: "1h", label: "Test buy", description: "t", stopAtr: 2, targetR: 2, maxHoldHours: 48, minBars: 50, setup: lastCandle(1) },
  { key: "test_sell", group: "Test", tf: "1h", label: "Test sell", description: "t", stopAtr: 2, targetR: 2, maxHoldHours: 48, minBars: 50, setup: lastCandle(-1) },
);

const END = Date.UTC(2026, 11, 2, 12); // last 1H candle closes here
const NOW = END + 5 * 60e3;

// A market whose last candle closed at `end`; livePrice = last close.
function market({ end = END, news = null } = {}) {
  const h1 = candles({ n: 400, ms: HOUR, end, start: 4000, amp: 8 });
  const m15 = candles({ n: 400, ms: HOUR / 4, end, start: 4000, amp: 4 });
  const h4 = candles({ n: 400, ms: 4 * HOUR, end: Math.floor(end / (4 * HOUR)) * 4 * HOUR, start: 3800, amp: 30 });
  const m = {
    bars: { "1h": h1, "15m": m15, "4h": h4 },
    price: h1[h1.length - 1].close,
    extra15m: [],
    closedBars: async (symbol, tf) => (tf === "15m" ? [...m.bars["15m"], ...m.extra15m] : m.bars[tf]),
    livePrice: async () => m.price,
    newsNear: async () => news,
  };
  return m;
}

async function paperAccount(over = {}) {
  return RobotAccount.create({
    user: new mongoose.Types.ObjectId(), broker: "paper", login: `p${Math.random()}`, server: "Simulated", accountType: "demo",
    connection: { status: "connected" }, paper: paper.create(10000), running: true, allowUntested: true,
    strategies: ["test_buy"], symbols: ["XAUUSD"], riskPercent: 1, maxLot: 50, ...over,
  });
}

test.before(startDb);
test.after(stopDb);
test.beforeEach(clearDb);

test("paper: opens a sized BUY with stop and target, no duplicate on the same candle", async () => {
  const m = market();
  const acc = await paperAccount();
  await engine.runAll({ now: NOW, market: m });
  const trades = await RobotTrade.find({ account: acc._id });
  assert.equal(trades.length, 1);
  const t = trades[0];
  assert.equal(t.status, "open");
  assert.equal(t.dir, 1);
  assert.ok(t.stopLoss < t.entry && t.takeProfit > t.entry);
  assert.ok(Math.abs((t.takeProfit - t.entry) - 2 * (t.entry - t.stopLoss)) < 0.02, "target = 2R");
  assert.ok(t.riskAmount <= 100 && t.riskAmount > 90, `risk ${t.riskAmount} ~ 1% of 10,000`);
  const saved = await RobotAccount.findById(acc._id);
  assert.equal(saved.paper.positions.length, 1);
  assert.ok((await RobotEvent.find({ account: acc._id, level: "trade" })).length === 1);
  await engine.runAll({ now: NOW + 60e3, market: m });
  assert.equal(await RobotTrade.countDocuments({ account: acc._id }), 1, "no second trade from the same candle");
});

test("paper: target hit -> closed with profit ~ +2R, balance up, trade in the journal", async () => {
  const m = market();
  const acc = await paperAccount();
  await engine.runAll({ now: NOW, market: m });
  const t = await RobotTrade.findOne({ account: acc._id });
  // A 15m candle after the entry that reaches the target.
  m.extra15m = [{ t: NOW + 60e3, open: t.entry, high: t.takeProfit + 1, low: t.entry - 0.1, close: t.takeProfit }];
  await engine.runAll({ now: NOW + 20 * 60e3, market: m });
  const done = await RobotTrade.findById(t._id);
  assert.equal(done.status, "closed");
  assert.equal(done.closeReason, "take profit");
  assert.ok(done.r > 1.9 && done.r <= 2.01, `r ${done.r}`);
  const saved = await RobotAccount.findById(acc._id);
  assert.ok(saved.paper.balance > 10000 + 180);
  const j = await Trade.findOne({ user: acc.user });
  assert.ok(j, "journal entry");
  assert.equal(j.outcome, "win");
  assert.match(j.setup, /Robot: Test buy/);
});

test("paper: stop checked before target when one candle touches both", async () => {
  const m = market();
  const acc = await paperAccount();
  await engine.runAll({ now: NOW, market: m });
  const t = await RobotTrade.findOne({ account: acc._id });
  m.extra15m = [{ t: NOW + 60e3, open: t.entry, high: t.takeProfit + 1, low: t.stopLoss - 1, close: t.entry }];
  await engine.runAll({ now: NOW + 20 * 60e3, market: m });
  const done = await RobotTrade.findById(t._id);
  assert.equal(done.closeReason, "stop loss");
  assert.ok(done.r < -0.95 && done.r > -1.1, `r ${done.r}`);
});

test("risk: max open trades and max per symbol skip with a reason", async () => {
  const m = market();
  const acc = await paperAccount({ strategies: ["test_buy", "test_sell"], maxOpenTrades: 1 });
  await engine.runAll({ now: NOW, market: m });
  const rows = await RobotTrade.find({ account: acc._id }).sort({ createdAt: 1 });
  assert.deepEqual(rows.map((r) => r.status).sort(), ["open", "skipped"]);
  assert.match(rows.find((r) => r.status === "skipped").error, /max 1|already 1 open/);
});

test("risk: high-impact news nearby -> skipped", async () => {
  const m = market({ news: { currency: "USD", title: "Non-Farm Payrolls", time: new Date(NOW + 10 * 60e3) } });
  const acc = await paperAccount();
  await engine.runAll({ now: NOW, market: m });
  const r = await RobotTrade.findOne({ account: acc._id });
  assert.equal(r.status, "skipped");
  assert.match(r.error, /Non-Farm Payrolls/);
  acc.avoidNews = false; await acc.save();
  await RobotTrade.deleteMany({});
  await engine.runAll({ now: NOW, market: m });
  assert.equal((await RobotTrade.findOne({ account: acc._id })).status, "open");
});

test("risk: price already moved more than 0.5 ATR -> skipped; stale candle -> nothing", async () => {
  const m = market();
  const acc = await paperAccount();
  m.price += 500;
  await engine.runAll({ now: NOW, market: m });
  assert.match((await RobotTrade.findOne({ account: acc._id })).error, /price moved/);
  await RobotTrade.deleteMany({});
  await engine.runAll({ now: NOW + 3 * HOUR, market: market() });
  assert.equal(await RobotTrade.countDocuments({}), 0);
});

test("risk: untested pairs are not traded unless allowed; stopped robot doesn't trade", async () => {
  const m = market();
  const acc = await paperAccount({ allowUntested: false });
  await engine.runAll({ now: NOW, market: m });
  assert.equal(await RobotTrade.countDocuments({}), 0);
  acc.allowUntested = true; acc.running = false; await acc.save();
  await engine.runAll({ now: NOW, market: m });
  assert.equal(await RobotTrade.countDocuments({}), 0);
});

// A fake MetaApi-like broker to control account type, equity and replies.
function fakeBroker({ type = "demo", equity = 10000, reject = false } = {}) {
  const st = { opened: [], closed: [], positions: [], equity };
  return {
    st,
    kind: "fake",
    status: async () => ({ connected: true }),
    accountInfo: async () => ({ balance: 10000, equity: st.equity, currency: "USD", type, tradeAllowed: true }),
    symbols: async () => ["XAUUSDm"],
    positions: async () => st.positions,
    price: async () => ({ bid: 3999.9, ask: 4000.1, lossTickValue: 1 }),
    symbolSpec: async () => ({ tickSize: 0.01, minVolume: 0.01, maxVolume: 100, volumeStep: 0.01, digits: 2 }),
    openMarket: async (acc, o) => {
      if (reject) return { ok: false, code: "TRADE_RETCODE_NO_MONEY", message: "Not enough money" };
      st.opened.push(o); st.positions.push({ id: `p${st.opened.length}`, symbol: o.symbol, clientId: o.clientId });
      return { ok: true, positionId: `p${st.opened.length}` };
    },
    closePosition: async (acc, id) => { st.closed.push(id); st.positions = st.positions.filter((p) => p.id !== id); return { ok: true }; },
    closedPosition: async (acc, id) => (st.closed.includes(id) ? { profit: -12.5, closePrice: 3990, closedAt: new Date() } : null),
  };
}
async function liveAccount(over = {}) {
  return RobotAccount.create({
    user: new mongoose.Types.ObjectId(), broker: "metaapi", login: "777", server: "Broker-Live", brokerAccountId: "x", accountType: "live",
    connection: { status: "connected" }, symbolMap: { XAUUSD: "XAUUSDm" }, running: true, allowUntested: true,
    strategies: ["test_buy"], symbols: ["XAUUSD"], ...over,
  });
}
// The setups need a price near the last close: fake prices around 4000 vs
// synthetic candles around 4000 + drift -- use a market whose last close is the fake ask.
function marketAt(price) {
  const m = market();
  const last = m.bars["1h"][m.bars["1h"].length - 1];
  const shift = price - last.close;
  for (const tf of ["1h", "15m", "4h"]) m.bars[tf] = m.bars[tf].map((b) => ({ ...b, open: b.open + shift, high: b.high + shift, low: b.low + shift, close: b.close + shift }));
  return m;
}

test("live: no trades until the trader confirmed live trading; then uses the broker's symbol name", async () => {
  const b = fakeBroker({ type: "live" });
  const acc = await liveAccount();
  await engine.runAll({ now: NOW, market: marketAt(4000), brokers: () => b });
  assert.equal(b.st.opened.length, 0);
  acc.liveConfirmedAt = new Date(); await acc.save();
  await engine.runAll({ now: NOW, market: marketAt(4000), brokers: () => b });
  assert.equal(b.st.opened.length, 1);
  assert.equal(b.st.opened[0].symbol, "XAUUSDm");
  assert.ok(b.st.opened[0].clientId.length + b.st.opened[0].comment.length <= 26);
});

test("live: an account that turns live loses its confirmation", async () => {
  const b = fakeBroker({ type: "live" });
  const acc = await liveAccount({ accountType: "demo", liveConfirmedAt: null });
  await engine.runAll({ now: NOW, market: marketAt(4000), brokers: () => b });
  assert.equal(b.st.opened.length, 0);
  assert.equal((await RobotAccount.findById(acc._id)).accountType, "live");
});

test("daily loss limit halts new trades and logs it", async () => {
  const b = fakeBroker({ equity: 10000 });
  const acc = await liveAccount({ accountType: "demo", strategies: [] });
  await engine.runAll({ now: NOW, market: marketAt(4000), brokers: () => b }); // sets the day's start equity
  b.st.equity = 9400; // -6% with a 5% limit
  acc.strategies = ["test_buy"]; acc.accountType = "demo";
  await RobotAccount.updateOne({ _id: acc._id }, { strategies: ["test_buy"] });
  await engine.runAll({ now: NOW + 60e3, market: marketAt(4000), brokers: () => b });
  assert.equal(b.st.opened.length, 0);
  const saved = await RobotAccount.findById(acc._id);
  assert.equal(saved.day.halted, true);
  assert.ok(await RobotEvent.exists({ account: acc._id, message: /Daily loss limit/ }));
});

test("broker rejection -> failed trade with the broker's reason", async () => {
  const b = fakeBroker({ type: "demo", reject: true });
  const acc = await liveAccount({ accountType: "demo" });
  await engine.runAll({ now: NOW, market: marketAt(4000), brokers: () => b });
  const t = await RobotTrade.findOne({ account: acc._id });
  assert.equal(t.status, "failed");
  assert.match(t.error, /NO_MONEY/);
});

test("time limit: a trade past its strategy's hold time is closed and recorded", async () => {
  const b = fakeBroker({ type: "demo" });
  const acc = await liveAccount({ accountType: "demo" });
  await engine.runAll({ now: NOW, market: marketAt(4000), brokers: () => b });
  assert.equal(b.st.opened.length, 1);
  await engine.runAll({ now: NOW + 49 * HOUR, market: marketAt(4000), brokers: () => b });
  const t = await RobotTrade.findOne({ account: acc._id, status: "closed" });
  assert.ok(t, "closed");
  assert.equal(t.closeReason, "time limit");
  assert.equal(t.profit, -12.5);
});

test("connecting account: polled until connected, then symbol map and account type are read", async () => {
  let connected = false;
  const b = { ...fakeBroker({ type: "demo" }), status: async () => (connected ? { connected: true, region: "london" } : { connected: false, state: "DEPLOYING", message: "starting" }) };
  b.symbols = async () => ["XAUUSD.pro", "EURUSD.pro"];
  const acc = await liveAccount({ connection: { status: "connecting" }, symbolMap: {}, running: false, accountType: "unknown" });
  await engine.runAll({ now: NOW, market: marketAt(4000), brokers: () => b });
  let saved = await RobotAccount.findById(acc._id);
  assert.equal(saved.connection.status, "connecting");
  connected = true;
  await engine.runAll({ now: NOW, market: marketAt(4000), brokers: () => b });
  saved = await RobotAccount.findById(acc._id);
  assert.equal(saved.connection.status, "connected");
  assert.equal(saved.symbolMap.get("XAUUSD"), "XAUUSD.pro");
  assert.equal(saved.region, "london");
  assert.equal(saved.accountType, "demo");
});

test("no answer from the broker: trade kept open, found by clientId; never found -> failed after 10 min", async () => {
  const b = fakeBroker({ type: "demo" });
  const realOpen = b.openMarket;
  b.openMarket = async (acc, o) => { await realOpen(acc, o); b.st.positions[0].id = "late"; throw new Error("MetaApi did not answer in time."); };
  const acc = await liveAccount({ accountType: "demo" });
  await engine.runAll({ now: NOW, market: marketAt(4000), brokers: () => b });
  let t = await RobotTrade.findOne({ account: acc._id });
  assert.equal(t.status, "open");
  assert.equal(t.positionId, null);
  await engine.runAll({ now: NOW + 60e3, market: marketAt(4000), brokers: () => b });
  t = await RobotTrade.findById(t._id);
  assert.equal(t.positionId, "late", "matched by clientId");

  const b2 = fakeBroker({ type: "demo" });
  b2.openMarket = async () => { throw new Error("timeout"); };
  const acc2 = await liveAccount({ accountType: "demo", login: "778" });
  await engine.runAll({ now: NOW, market: marketAt(4000), brokers: () => b2, filter: { _id: acc2._id } });
  await engine.runAll({ now: NOW + 11 * 60e3, market: marketAt(4000), brokers: () => b2, filter: { _id: acc2._id } });
  const t2 = await RobotTrade.findOne({ account: acc2._id });
  assert.equal(t2.status, "failed");
  assert.match(t2.error, /no position found/);
});

test("repeated errors are logged once an hour", async () => {
  const b = fakeBroker({ type: "demo" });
  b.accountInfo = async () => { throw new Error("MetaApi is down"); };
  const acc = await liveAccount({ accountType: "demo" });
  for (let k = 0; k < 4; k++) await engine.runAll({ now: NOW + k * 120e3, market: marketAt(4000), brokers: () => b });
  assert.equal(await RobotEvent.countDocuments({ account: acc._id, message: /MetaApi is down/ }), 1);
});

test("a stopped (UNDEPLOYED) MetaApi terminal is started again, at most every 10 minutes", async () => {
  let deploys = 0, state = "UNDEPLOYED";
  const b = { ...fakeBroker({ type: "demo" }), status: async () => (state === "CONNECTED" ? { connected: true } : { connected: false, state, message: "stopped" }), deploy: async () => { deploys++; } };
  const acc = await liveAccount({ connection: { status: "connecting" }, running: false, accountType: "unknown" });
  await engine.runAll({ now: NOW, market: marketAt(4000), brokers: () => b });
  assert.equal(deploys, 1);
  let saved = await RobotAccount.findById(acc._id);
  assert.equal(saved.connection.status, "connecting");
  assert.ok(saved.deployRequestedAt);
  await engine.runAll({ now: NOW + 60e3, market: marketAt(4000), brokers: () => b });
  assert.equal(deploys, 1, "not again within 10 minutes");
  state = "CONNECTED";
  await engine.runAll({ now: NOW + 120e3, market: marketAt(4000), brokers: () => b });
  saved = await RobotAccount.findById(acc._id);
  assert.equal(saved.connection.status, "connected");
});
