// EA bridge end to end: an EA-linked account, a simulated EA checking in
// over HTTP (routes/robotEaRoutes.js), the engine queuing an order, the EA
// executing it and reporting back, the close with its profit -- plus
// rejection, expiry, offline and token checks.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");
const jwt = require("jsonwebtoken");
const { startDb, stopDb, clearDb, candles, HOUR } = require("./helpers");
const strategies = require("../services/robot/strategies");
const engine = require("../services/robot/engine");
const eaRoutes = require("../routes/robotEaRoutes");

process.env.JWT_SECRET = "test-secret";
if (!strategies.byKey("ea_test_buy")) {
  strategies.STRATEGIES.push({ key: "ea_test_buy", group: "Test", tf: "1h", label: "EA test buy", description: "t", stopAtr: 2, targetR: 2, maxHoldHours: 48, minBars: 50,
    setup: (P, i) => (i === P.bars.length - 1 ? { dir: 1, detail: "test setup" } : null) });
}

let app, A, RobotAccount, RobotTrade, RobotCommand, RobotEvent, Trade;
test.before(async () => {
  await startDb();
  ({ RobotAccount, RobotTrade, RobotCommand, RobotEvent, Trade } = {
    RobotAccount: require("../models/RobotAccount"), RobotTrade: require("../models/RobotTrade"), RobotCommand: require("../models/RobotCommand"),
    RobotEvent: require("../models/RobotEvent"), Trade: require("../models/Trade"),
  });
  eaRoutes._setKick(async () => {}); // no live market data in tests
  app = express();
  app.use(express.json());
  app.use("/api/robot", require("../routes/robotRoutes"));
  app.use("/api/robot-ea", eaRoutes);
});
test.after(stopDb);
test.beforeEach(async () => {
  await clearDb();
  const User = require("../models/User");
  const u = await User.create({ username: "ea", email: `ea${Date.now()}@example.com`, password: "x".repeat(10) });
  A = { Authorization: `Bearer ${jwt.sign({ id: u._id }, "test-secret")}` };
});

// A market whose last 1H candle closed 5 minutes ago, around 4000.
function market() {
  const end = Date.now() - 5 * 60e3;
  const bars = { "1h": candles({ n: 400, ms: HOUR, end, start: 4000, amp: 8 }), "15m": candles({ n: 400, ms: HOUR / 4, end, start: 4000, amp: 4 }), "4h": candles({ n: 400, ms: 4 * HOUR, end, start: 3800, amp: 30 }) };
  const last = bars["1h"].at(-1).close;
  return { last, closedBars: async (s, tf) => bars[tf], livePrice: async () => last, newsNear: async () => null };
}

const info = { login: "2002338330", server: "Justmarkets-Demo", broker: "JustMarkets", currency: "USD", balance: 1000, equity: 1000, leverage: 500, tradeAllowed: true, type: "demo", hedging: true };
const quote = (px) => ({ "XAUUSD.m": { bid: px - 0.1, ask: px + 0.1, tickSize: 0.01, tickValueLoss: 1, minVolume: 0.01, maxVolume: 100, volumeStep: 0.01, digits: 2, contractSize: 100 } });
const sync = (token, extra = {}) => request(app).post("/api/robot-ea/sync").send({ token, version: "1.0", tzOffset: 0, info, positions: [], deals: [], quotes: {}, ...extra });
const cmdLines = (t) => t.split("\n").filter((l) => l.startsWith("CMD "));

async function eaAccount() {
  const r = await request(app).post("/api/robot/accounts").set(A).send({ broker: "ea", label: "My MT5" });
  assert.equal(r.status, 201);
  assert.equal(r.body.eaToken, undefined, "token not in the account view");
  const setup = await request(app).get(`/api/robot/accounts/${r.body._id}/ea`).set(A);
  assert.equal(setup.body.token.length, 48);
  assert.match(setup.body.url, /\/api\/robot-ea$/);
  return { id: r.body._id, token: setup.body.token };
}

test("EA bridge: connect, queue an order, EA fills it, close recorded with profit", async () => {
  const { id, token } = await eaAccount();
  const m = market();
  // First check-in with the symbol list.
  let r = await sync(token, { symbols: ["XAUUSD.m", "EURUSD.m", "GOLDEUR"] });
  assert.equal(r.status, 200);
  assert.match(r.text, /^OK\nPOLL 5\nWATCH /);
  await RobotAccount.updateOne({ _id: id }, { strategies: ["ea_test_buy"], symbols: ["XAUUSD"], allowUntested: true, running: true });
  r = await sync(token, { quotes: quote(m.last) });
  assert.match(r.text, /WATCH XAUUSD\.m/);
  assert.ok(!r.text.includes("SENDSYMBOLS"));

  await engine.runAll({ market: m, filter: { _id: id } });
  let acc = await RobotAccount.findById(id);
  assert.equal(acc.connection.status, "connected");
  assert.match(acc.connection.message, /EA connected: JustMarkets \(demo account 2002338330/);
  assert.equal(acc.info.login, "2002338330");
  const t = await RobotTrade.findOne({ account: id });
  assert.equal(t.status, "open");
  assert.equal(t.positionId, null);
  assert.ok(t.volume > 0 && t.stopLoss < t.entry);

  // The EA receives the order once.
  r = await sync(token, { quotes: quote(m.last) });
  const lines = cmdLines(r.text);
  assert.equal(lines.length, 1);
  const [cid, kind, sym, dir, vol, sl, tp, comment] = lines[0].slice(4).split("|");
  assert.deepEqual([kind, sym, dir, comment], ["OPEN", "XAUUSD.m", "1", t.clientId]);
  assert.equal(Number(vol), t.volume);
  assert.equal(Number(sl), t.stopLoss);
  assert.equal(Number(tp), t.takeProfit);
  assert.equal(cmdLines((await sync(token)).text).length, 0, "not handed out twice");

  // Filled.
  r = await request(app).post("/api/robot-ea/result").send({ token, id: cid, ok: true, code: "10009", message: "done", positionId: "555", orderId: "555" });
  assert.equal(r.status, 200);
  assert.equal((await RobotTrade.findById(t._id)).positionId, "555");
  await sync(token, { quotes: quote(m.last), positions: [{ id: "555", ticket: "555", symbol: "XAUUSD.m", type: "buy", volume: t.volume, openPrice: t.entry, sl: t.stopLoss, tp: t.takeProfit, profit: 3, comment: t.clientId, magic: 20261203, time: Math.floor(Date.now() / 1000) }] });
  await engine.runAll({ market: m, filter: { _id: id } });
  assert.equal((await RobotTrade.findById(t._id)).status, "open");

  // Take profit hit in MT5: the position is gone and the deals say so.
  const now = Math.floor(Date.now() / 1000);
  await sync(token, { quotes: quote(m.last), deals: [
    { positionId: "555", entry: "in", profit: -0.5, price: t.entry, time: now - 600 },
    { positionId: "555", entry: "out", profit: 40.5, price: t.takeProfit, time: now - 60 },
  ] });
  await engine.runAll({ market: m, filter: { _id: id } });
  const done = await RobotTrade.findById(t._id);
  assert.equal(done.status, "closed");
  assert.equal(done.profit, 40);
  assert.equal(done.closeReason, "take profit");
  assert.ok(await Trade.exists({ pair: "XAUUSD", profitLoss: 40 }), "in the journal");
});

test("EA bridge: MT5 rejects the order -> trade failed with MT5's reason", async () => {
  const { id, token } = await eaAccount();
  const m = market();
  await sync(token, { symbols: ["XAUUSD.m"] });
  await RobotAccount.updateOne({ _id: id }, { strategies: ["ea_test_buy"], symbols: ["XAUUSD"], allowUntested: true, running: true });
  await sync(token, { quotes: quote(m.last) });
  await engine.runAll({ market: m, filter: { _id: id } });
  const [line] = cmdLines((await sync(token, { quotes: quote(m.last) })).text);
  await request(app).post("/api/robot-ea/result").send({ token, id: line.slice(4).split("|")[0], ok: false, code: "10019", message: "No money" });
  await engine.runAll({ market: m, filter: { _id: id } });
  const t = await RobotTrade.findOne({ account: id });
  assert.equal(t.status, "failed");
  assert.match(t.error, /10019 No money/);
});

test("EA bridge: an order not picked up within 90 s expires and the trade fails", async () => {
  const { id, token } = await eaAccount();
  const m = market();
  await sync(token, { symbols: ["XAUUSD.m"] });
  await RobotAccount.updateOne({ _id: id }, { strategies: ["ea_test_buy"], symbols: ["XAUUSD"], allowUntested: true, running: true });
  await sync(token, { quotes: quote(m.last) });
  await engine.runAll({ market: m, filter: { _id: id } });
  await RobotCommand.updateMany({}, { createdAt: new Date(Date.now() - 120e3) });
  const r = await sync(token, { quotes: quote(m.last) });
  assert.equal(cmdLines(r.text).length, 0, "stale order not sent");
  await engine.runAll({ market: m, filter: { _id: id } });
  assert.match((await RobotTrade.findOne({ account: id })).error, /90 seconds/);
});

test("EA bridge: EA goes offline -> account not connected, warning logged, no trades", async () => {
  const { id, token } = await eaAccount();
  const m = market();
  await sync(token, { symbols: ["XAUUSD.m"], quotes: quote(m.last) });
  await engine.runAll({ market: m, filter: { _id: id } });
  assert.equal((await RobotAccount.findById(id)).connection.status, "connected");
  await RobotAccount.updateOne({ _id: id }, { "ea.lastSeenAt": new Date(Date.now() - 5 * 60e3).toISOString(), strategies: ["ea_test_buy"], symbols: ["XAUUSD"], allowUntested: true, running: true });
  await engine.runAll({ market: m, filter: { _id: id } });
  const acc = await RobotAccount.findById(id);
  assert.equal(acc.connection.status, "connecting");
  assert.match(acc.connection.message, /last checked in/);
  assert.equal(await RobotTrade.countDocuments({ account: id }), 0);
  assert.ok(await RobotEvent.exists({ account: id, message: /went offline/ }));
});

test("EA bridge: wrong token refused; new token disables the old EA; tokens are per owner", async () => {
  const { id, token } = await eaAccount();
  assert.equal((await sync("f".repeat(48))).status, 401);
  assert.equal((await sync("not-a-token")).status, 401);
  assert.equal((await sync(token)).status, 200);
  const r = await request(app).post(`/api/robot/accounts/${id}/ea/rotate`).set(A);
  assert.notEqual(r.body.token, token);
  assert.equal((await sync(token)).status, 401);
  assert.equal((await sync(r.body.token)).status, 200);
  const other = { Authorization: `Bearer ${jwt.sign({ id: "64b000000000000000000000" }, "test-secret")}` };
  assert.equal((await request(app).get(`/api/robot/accounts/${id}/ea`).set(other)).status, 401);
});

test("EA snapshot: server time converted to UTC, sizes capped", () => {
  const s = eaRoutes._snapshot({ tzOffset: 7190, info, positions: [{ id: 1, type: "sell", time: 1764756000 }], deals: [], quotes: {} });
  assert.equal(s.positions[0].time, "2025-12-03T08:00:00.000Z");
  assert.equal(s.positions[0].dir, -1);
  assert.equal(eaRoutes._snapshot({ symbols: Array(3000).fill("X") }).symbols.length, 1500);
});
