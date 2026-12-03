// Connecting an MT4/MT5 account through a (mock) MetaApi: the API answers
// at once and the login finishes in the background, a wrong password shows
// on the account, an existing MetaApi account is reused, and the health
// check reports the token.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const request = require("supertest");
const jwt = require("jsonwebtoken");
const { startDb, stopDb, clearDb } = require("./helpers");

const mock = { accounts: [], creates: 0, delayMs: 0, authFail: false };
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", async () => {
    const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(data === undefined ? "" : JSON.stringify(data)); };
    if (req.headers["auth-token"] !== "tok") return send(401, { error: "UnauthorizedError", message: "bad token" });
    const u = req.url;
    if (req.method === "GET" && u.startsWith("/users/current/accounts?")) return send(200, mock.accounts);
    if (req.method === "POST" && u === "/users/current/accounts") {
      await new Promise((r) => setTimeout(r, mock.delayMs));
      if (mock.authFail) return send(400, { error: "ValidationError", message: "auth", details: "E_AUTH" });
      const b = JSON.parse(body);
      mock.creates++;
      const id = `acc-${mock.creates}`;
      mock.accounts.push({ _id: id, login: b.login, server: b.server, state: "DEPLOYED", connectionStatus: "CONNECTED", region: "new-york" });
      return send(201, { id, state: "DEPLOYED" });
    }
    const m = u.match(/^\/users\/current\/accounts\/([^/?]+)(\/deploy)?$/);
    if (m && m[2]) return send(204);
    if (m && req.method === "GET") {
      const a = mock.accounts.find((x) => x._id === m[1]);
      return a ? send(200, a) : send(404, { error: "NotFoundError", message: "nf" });
    }
    if (u.includes("/account-information")) return send(200, { platform: "mt5", broker: "JustMarkets", currency: "USD", balance: 1000, equity: 1000, type: "ACCOUNT_TRADE_MODE_DEMO", tradeAllowed: true });
    if (u.endsWith("/symbols")) return send(200, ["XAUUSD.m", "EURUSD.m"]);
    if (u.endsWith("/positions")) return send(200, []);
    send(404, { error: "NotFoundError", message: u });
  });
});

let app, A, RobotAccount;
const waitFor = async (fn, ms = 5000) => {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error("timed out waiting"); await new Promise((r) => setTimeout(r, 50)); }
};

test.before(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, { METAAPI_TOKEN: "tok", METAAPI_PROVISIONING_URL: base, METAAPI_CLIENT_URL: base, JWT_SECRET: "test-secret" });
  await startDb();
  RobotAccount = require("../models/RobotAccount");
  app = express();
  app.use(express.json());
  app.use("/api/robot", require("../routes/robotRoutes"));
});
test.after(async () => { server.close(); await stopDb(); for (const k of ["METAAPI_TOKEN", "METAAPI_PROVISIONING_URL", "METAAPI_CLIENT_URL"]) delete process.env[k]; });
test.beforeEach(async () => {
  await clearDb();
  Object.assign(mock, { accounts: [], creates: 0, delayMs: 0, authFail: false });
  const User = require("../models/User");
  const u = await User.create({ username: "jo", email: `jo${Date.now()}@example.com`, password: "x".repeat(10) });
  A = { Authorization: `Bearer ${jwt.sign({ id: u._id }, "test-secret")}` };
});

const creds = { broker: "metaapi", platform: "mt5", login: "2002338330", password: "pw-not-real", server: "Justmarkets-Demo", label: "Demo" };

test("connect answers at once even when MetaApi is slow, then finishes in the background", async () => {
  mock.delayMs = 1500; // a slow broker login
  const t0 = Date.now();
  const r = await request(app).post("/api/robot/accounts").set(A).send(creds);
  assert.equal(r.status, 201);
  assert.ok(Date.now() - t0 < 1000, "did not wait for MetaApi");
  assert.equal(r.body.connection.status, "connecting");
  assert.ok(!JSON.stringify(r.body).includes("pw-not-real"));
  const acc = await waitFor(async () => { const a = await RobotAccount.findById(r.body._id); return a?.connection.status === "connected" && a; });
  assert.equal(acc.brokerAccountId, "acc-1");
  assert.equal(acc.accountType, "demo");
  assert.equal(acc.symbolMap.get("XAUUSD"), "XAUUSD.m");
  assert.ok(!JSON.stringify(acc.toObject()).includes("pw-not-real"), "password not stored");
});

test("wrong password: the account shows the broker's reason and can be retried in place", async () => {
  mock.authFail = true;
  const r = await request(app).post("/api/robot/accounts").set(A).send(creds);
  assert.equal(r.status, 201);
  const acc = await waitFor(async () => { const a = await RobotAccount.findById(r.body._id); return a?.connection.status === "error" && a; });
  assert.match(acc.connection.message, /rejected the login/);
  assert.equal(acc.connection.code, "E_AUTH");
  mock.authFail = false;
  const again = await request(app).post("/api/robot/accounts").set(A).send(creds);
  assert.equal(again.status, 201);
  assert.equal(again.body._id, r.body._id, "same account retried");
  await waitFor(async () => (await RobotAccount.findById(r.body._id))?.connection.status === "connected");
  assert.equal(await RobotAccount.countDocuments({}), 1);
});

test("an existing MetaApi account for the same login is reused, not created again", async () => {
  mock.accounts.push({ _id: "old-1", login: "2002338330", server: "Justmarkets-Demo", state: "DEPLOYED", connectionStatus: "CONNECTED", region: "london" });
  const r = await request(app).post("/api/robot/accounts").set(A).send(creds);
  const acc = await waitFor(async () => { const a = await RobotAccount.findById(r.body._id); return a?.connection.status === "connected" && a; });
  assert.equal(acc.brokerAccountId, "old-1");
  assert.equal(acc.region, "london");
  assert.equal(mock.creates, 0);
});

test("a second connect while one is in progress is refused", async () => {
  mock.delayMs = 800;
  const r1 = await request(app).post("/api/robot/accounts").set(A).send(creds);
  const r2 = await request(app).post("/api/robot/accounts").set(A).send(creds);
  assert.equal(r1.status, 201);
  assert.equal(r2.status, 409);
  await waitFor(async () => (await RobotAccount.findById(r1.body._id))?.connection.status === "connected");
});

test("MetaApi ping for the health report: accepted, rejected, not set", async () => {
  const metaApi = require("../services/robot/brokers/metaApi");
  assert.deepEqual(await metaApi.ping(), { configured: true, accepted: true });
  process.env.METAAPI_TOKEN = "wrong";
  assert.equal((await metaApi.ping()).accepted, false);
  delete process.env.METAAPI_TOKEN;
  assert.deepEqual(await metaApi.ping(), { configured: false, accepted: false });
  process.env.METAAPI_TOKEN = "tok";
});
