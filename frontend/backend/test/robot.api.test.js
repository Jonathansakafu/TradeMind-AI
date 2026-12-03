// HTTP API: /api/robot (behind JWT auth) and the EA-key fix on the public
// /api/mt5 routes.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const request = require("supertest");
const jwt = require("jsonwebtoken");
const { startDb, stopDb, clearDb } = require("./helpers");
const User = require("../models/User");
const RobotAccount = require("../models/RobotAccount");
const MT5Signal = require("../models/MT5Signal");
const Trade = require("../models/Trade");

process.env.JWT_SECRET = "test-secret";
delete process.env.METAAPI_TOKEN;

const app = express();
app.use(express.json());
app.use("/api/robot", require("../routes/robotRoutes"));
app.use("/api/mt5", require("../routes/mt5Routes"));
app.use("/api/mt5", require("../routes/mt5PublicRoutes"));

let alice, bob, A, B;
test.before(startDb);
test.after(stopDb);
test.beforeEach(async () => {
  await clearDb();
  alice = await User.create({ username: "alice", email: "a@example.com", password: "x".repeat(10) });
  bob = await User.create({ username: "bob", email: "b@example.com", password: "x".repeat(10) });
  A = { Authorization: `Bearer ${jwt.sign({ id: alice._id }, "test-secret")}` };
  B = { Authorization: `Bearer ${jwt.sign({ id: bob._id }, "test-secret")}` };
});

test("auth required", async () => {
  const r = await request(app).get("/api/robot/catalog");
  assert.equal(r.status, 401);
});

test("catalog: all strategies with per-symbol backtest results, symbols, defaults", async () => {
  const r = await request(app).get("/api/robot/catalog").set(A);
  assert.equal(r.status, 200);
  assert.ok(r.body.strategies.length >= 30);
  assert.ok(r.body.strategies[0].results);
  assert.equal(r.body.symbols.length, 8);
  assert.equal(r.body.metaApiConfigured, false);
  assert.ok(Array.isArray(r.body.defaults.strategies));
});

test("paper account: create, settings validation, start/stop, ownership", async () => {
  let r = await request(app).post("/api/robot/accounts").set(A).send({ broker: "paper", balance: 5000 });
  assert.equal(r.status, 201);
  const id = r.body._id;
  assert.equal(r.body.paper, undefined, "paper state not exposed");
  assert.equal(r.body.connection.status, "connected");

  r = await request(app).put(`/api/robot/accounts/${id}/settings`).set(A).send({ riskPercent: 50 });
  assert.equal(r.status, 400);
  r = await request(app).put(`/api/robot/accounts/${id}/settings`).set(A).send({ strategies: ["ema_9_21_cross", "bogus"], symbols: ["EURUSD", "BTC"], riskPercent: 0.5, maxOpenTrades: 2.7 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.strategies, ["ema_9_21_cross"]);
  assert.deepEqual(r.body.symbols, ["EURUSD"]);
  assert.equal(r.body.maxOpenTrades, 3);

  await request(app).put(`/api/robot/accounts/${id}/settings`).set(A).send({ strategies: [] });
  r = await request(app).post(`/api/robot/accounts/${id}/start`).set(A).send({});
  assert.equal(r.status, 400, "nothing ticked");
  await request(app).put(`/api/robot/accounts/${id}/settings`).set(A).send({ strategies: ["ema_9_21_cross"], allowUntested: true });
  r = await request(app).post(`/api/robot/accounts/${id}/start`).set(A).send({});
  assert.equal(r.status, 200);
  assert.equal(r.body.running, true);

  // Bob can't see or touch it.
  assert.equal((await request(app).get(`/api/robot/accounts/${id}/trades`).set(B)).status, 404);
  assert.equal((await request(app).post(`/api/robot/accounts/${id}/stop`).set(B)).status, 404);
  assert.equal((await request(app).delete(`/api/robot/accounts/${id}`).set(B)).status, 404);
  assert.equal((await request(app).get("/api/robot/accounts").set(B)).body.length, 0);
  assert.equal((await request(app).get("/api/robot/accounts/not-an-id/trades").set(A)).status, 404);

  r = await request(app).post(`/api/robot/accounts/${id}/stop`).set(A);
  assert.equal(r.body.running, false);
  r = await request(app).get(`/api/robot/accounts/${id}/events`).set(A);
  assert.ok(r.body.length >= 2);
  r = await request(app).delete(`/api/robot/accounts/${id}`).set(A);
  assert.equal(r.status, 200);
});

test("live account: start needs explicit confirmation", async () => {
  const acc = await RobotAccount.create({ user: alice._id, broker: "metaapi", login: "1", server: "S", accountType: "live", connection: { status: "connected" }, strategies: ["ema_9_21_cross"], symbols: ["XAUUSD"], allowUntested: true });
  let r = await request(app).post(`/api/robot/accounts/${acc._id}/start`).set(A).send({});
  assert.equal(r.status, 400);
  assert.equal(r.body.needsLiveConfirm, true);
  r = await request(app).post(`/api/robot/accounts/${acc._id}/start`).set(A).send({ confirmLive: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.liveConfirmed, true);
});

test("MT5 connect: validation, and a clear 503 while MetaApi isn't configured; password never echoed", async () => {
  let r = await request(app).post("/api/robot/accounts").set(A).send({ login: "abc", password: "p", server: "S" });
  assert.equal(r.status, 400);
  r = await request(app).post("/api/robot/accounts").set(A).send({ login: "12345", password: "", server: "S" });
  assert.equal(r.status, 400);
  r = await request(app).post("/api/robot/accounts").set(A).send({ login: "12345", password: "hunter2", server: "Exness-MT5Trial8", platform: "mt5" });
  assert.equal(r.status, 503);
  assert.ok(!JSON.stringify(r.body).includes("hunter2"));
});

test("connect attempts are rate limited per user", () => {
  const { _allowAttempt } = require("../controllers/robotController");
  const u = "rate-test-user";
  for (let i = 0; i < 5; i++) assert.equal(_allowAttempt(u), true);
  assert.equal(_allowAttempt(u), false);
  assert.equal(_allowAttempt("someone-else"), true);
});

test("EA endpoints: /pending needs a user, and the EA key once the user has one", async () => {
  await MT5Signal.create({ user: alice._id, pair: "XAUUSD", action: "buy", entry: 1, status: "sent", token: "t1" });
  await MT5Signal.create({ user: bob._id, pair: "EURUSD", action: "sell", entry: 1, status: "sent", token: "t2" });
  let r = await request(app).get("/api/mt5/pending");
  assert.equal(r.status, 401, "no more listing of everyone's signals");
  r = await request(app).get(`/api/mt5/pending?userId=${alice._id}`);
  assert.equal(r.status, 200, "old EA without a key still works until the user gets a key");
  assert.deepEqual(r.body.map((s) => s.pair), ["XAUUSD"]);
  const key = (await request(app).get("/api/mt5/ea-key").set(A)).body.key;
  assert.equal(key.length, 48);
  assert.equal((await request(app).get("/api/mt5/ea-key").set(A)).body.key, key, "stable");
  assert.equal((await request(app).get(`/api/mt5/pending?userId=${alice._id}`)).status, 401);
  assert.equal((await request(app).get(`/api/mt5/pending?userId=${alice._id}&key=wrong`)).status, 401);
  assert.equal((await request(app).get(`/api/mt5/pending?userId=${alice._id}&key=${key}`)).status, 200);
});

test("EA endpoints: report-trade needs the key once set; signal status only by its owner", async () => {
  const key = (await request(app).get("/api/mt5/ea-key").set(A)).body.key;
  const trade = { userId: String(alice._id), ticket: 42, symbol: "XAUUSD", direction: "buy", entryPrice: 1, exitPrice: 2, profitLoss: 5 };
  assert.equal((await request(app).post("/api/mt5/report-trade").send(trade)).status, 401);
  assert.equal((await request(app).post("/api/mt5/report-trade").send({ ...trade, key })).status, 200);
  assert.equal(await Trade.countDocuments({ user: alice._id }), 1);
  const sig = await MT5Signal.create({ user: alice._id, pair: "XAUUSD", action: "buy", entry: 1, status: "sent", token: "t" });
  await request(app).put(`/api/mt5/signal/${sig._id}/status`).set(B).send({ status: "executed" });
  assert.equal((await MT5Signal.findById(sig._id)).status, "sent", "bob can't change alice's signal");
});
