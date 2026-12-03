// brokers/metaApi.js against a local mock of the MetaApi REST API (request
// and response shapes as documented at metaapi.cloud/docs).
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const calls = [];
let createReplies = [];
let tradeReply = { numericCode: 10009, stringCode: "TRADE_RETCODE_DONE", message: "Request completed", orderId: "47137555", positionId: "46648037" };
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const json = body ? JSON.parse(body) : null;
    calls.push({ method: req.method, url: req.url, headers: req.headers, body: json });
    const send = (status, data, headers = {}) => { res.writeHead(status, { "Content-Type": "application/json", ...headers }); res.end(data === undefined ? "" : JSON.stringify(data)); };
    if (req.headers["auth-token"] !== "test-token") return send(401, { id: 1, error: "UnauthorizedError", message: "bad token" });
    const u = req.url;
    if (req.method === "POST" && u === "/users/current/accounts") {
      const r = createReplies.shift() || [201, { id: "acc-1", state: "DEPLOYED" }];
      return send(...r);
    }
    if (req.method === "POST" && u === "/users/current/accounts/acc-1/deploy") return send(204);
    if (req.method === "GET" && u === "/users/current/accounts/acc-1") return send(200, { _id: "acc-1", state: "DEPLOYED", connectionStatus: "CONNECTED", region: "london" });
    if (req.method === "DELETE" && u === "/users/current/accounts/acc-1") return send(204);
    if (u.startsWith("/users/current/accounts/acc-1/account-information")) return send(200, { platform: "mt5", broker: "Exness", currency: "USD", balance: 1000, equity: 990, leverage: 500, tradeAllowed: true, type: "ACCOUNT_TRADE_MODE_REAL", login: 123 });
    if (u === "/users/current/accounts/acc-1/positions") return send(200, [{ id: 46648037, type: "POSITION_TYPE_SELL", symbol: "XAUUSDm", volume: 0.1, openPrice: 4000, profit: -5, swap: -1, commission: -0.5, clientId: "TMabc", magic: 20261203 }]);
    if (u === "/users/current/accounts/acc-1/symbols") return send(200, ["EURUSDm", "XAUUSDm"]);
    if (u === "/users/current/accounts/acc-1/symbols/XAUUSDm/specification") return send(200, { symbol: "XAUUSDm", tickSize: 0.001, minVolume: 0.01, maxVolume: 200, volumeStep: 0.01, contractSize: 100, digits: 3 });
    if (u === "/users/current/accounts/acc-1/symbols/XAUUSDm/current-price") return send(200, { symbol: "XAUUSDm", bid: 4000, ask: 4000.2, lossTickValue: 0.1, profitTickValue: 0.1 });
    if (req.method === "POST" && u === "/users/current/accounts/acc-1/trade") return send(200, tradeReply);
    if (u.startsWith("/users/current/accounts/acc-1/history-deals/time/")) {
      return send(200, [
        { id: "1", positionId: "46648037", entryType: "DEAL_ENTRY_IN", price: 4000, profit: 0, commission: -0.5, time: "2026-12-03T10:00:00Z" },
        { id: "2", positionId: "46648037", entryType: "DEAL_ENTRY_OUT", price: 3990, profit: 10, swap: -1, time: "2026-12-03T12:00:00Z" },
        { id: "3", positionId: "999", entryType: "DEAL_ENTRY_OUT", price: 1, profit: 500, time: "2026-12-03T12:00:00Z" },
      ]);
    }
    send(404, { id: 7, error: "NotFoundError", message: `no route ${u}` });
  });
});

let metaApi;
test.before(async () => {
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.METAAPI_TOKEN = "test-token";
  process.env.METAAPI_PROVISIONING_URL = base;
  process.env.METAAPI_CLIENT_URL = base;
  metaApi = require("../services/robot/brokers/metaApi");
});
test.after(() => { server.close(); delete process.env.METAAPI_TOKEN; delete process.env.METAAPI_PROVISIONING_URL; delete process.env.METAAPI_CLIENT_URL; });

test("connect: retries 202 with the same transaction-id, deploys, returns id + region; password only sent to MetaApi", async () => {
  calls.length = 0;
  createReplies = [[202, { message: "accepted" }, { "Retry-After": "0" }], [201, { id: "acc-1", state: "DEPLOYED" }]];
  const r = await metaApi.connect({ login: "123456", password: "s3cret", server: "Exness-MT5Real", platform: "mt5" });
  assert.deepEqual(r, { brokerAccountId: "acc-1", region: "london" });
  const creates = calls.filter((c) => c.url === "/users/current/accounts" && c.method === "POST");
  assert.equal(creates.length, 2);
  assert.equal(creates[0].headers["transaction-id"], creates[1].headers["transaction-id"]);
  assert.equal(creates[0].headers["transaction-id"].length, 32);
  assert.equal(creates[0].body.password, "s3cret");
  assert.equal(creates[0].body.magic, metaApi.MAGIC);
  assert.equal(creates[0].body.platform, "mt5");
  assert.ok(calls.some((c) => c.url === "/users/current/accounts/acc-1/deploy"));
});

test("connect: wrong login -> readable E_AUTH error", async () => {
  createReplies = [[400, { id: 1, error: "ValidationError", message: "Authentication failed", details: "E_AUTH" }]];
  await assert.rejects(metaApi.connect({ login: "1", password: "x", server: "s" }), (err) => {
    assert.match(err.message, /rejected the login/);
    assert.equal(err.code, "E_AUTH");
    assert.equal(err.status, 400);
    return true;
  });
  createReplies = [[400, { error: "ValidationError", details: "E_SRV_NOT_FOUND" }]];
  await assert.rejects(metaApi.connect({ login: "1", password: "x", server: "s" }), /server name was not found/);
});

test("status, account info (live detection), symbols, spec, price", async () => {
  const acc = { brokerAccountId: "acc-1", region: "london" };
  const st = await metaApi.status(acc);
  assert.equal(st.connected, true);
  const info = await metaApi.accountInfo(acc);
  assert.equal(info.type, "live");
  assert.equal(info.equity, 990);
  assert.deepEqual(await metaApi.symbols(acc), ["EURUSDm", "XAUUSDm"]);
  assert.equal((await metaApi.symbolSpec(acc, "XAUUSDm")).tickSize, 0.001);
  assert.equal((await metaApi.price(acc, "XAUUSDm")).lossTickValue, 0.1);
});

test("positions: mapped, ids as strings, costs included in profit", async () => {
  const [p] = await metaApi.positions({ brokerAccountId: "acc-1" });
  assert.equal(p.id, "46648037");
  assert.equal(p.dir, -1);
  assert.equal(p.profit, -6.5);
  assert.equal(p.clientId, "TMabc");
});

test("openMarket: body as documented; HTTP 200 broker rejection is not ok", async () => {
  calls.length = 0;
  const acc = { brokerAccountId: "acc-1" };
  let r = await metaApi.openMarket(acc, { symbol: "XAUUSDm", dir: 1, volume: 0.1, stopLoss: 3990, takeProfit: 4020, comment: "TM test", clientId: "TMabc" });
  assert.equal(r.ok, true);
  assert.equal(r.positionId, "46648037");
  const body = calls.find((c) => c.url.endsWith("/trade")).body;
  assert.deepEqual(body, { actionType: "ORDER_TYPE_BUY", symbol: "XAUUSDm", volume: 0.1, stopLoss: 3990, takeProfit: 4020, comment: "TM test", clientId: "TMabc", magic: metaApi.MAGIC });
  tradeReply = { numericCode: 10006, stringCode: "TRADE_RETCODE_REJECT", message: "Request rejected" };
  r = await metaApi.openMarket(acc, { symbol: "XAUUSDm", dir: -1, volume: 0.1, stopLoss: 4010, takeProfit: 3980 });
  assert.equal(r.ok, false);
  assert.equal(r.code, "TRADE_RETCODE_REJECT");
  tradeReply = { numericCode: 10009, stringCode: "TRADE_RETCODE_DONE", message: "ok" };
  r = await metaApi.closePosition(acc, 46648037);
  assert.equal(r.ok, true);
  assert.deepEqual(calls.at(-1).body, { actionType: "POSITION_CLOSE_ID", positionId: "46648037" });
});

test("closedPosition: sums the position's deals only", async () => {
  const c = await metaApi.closedPosition({ brokerAccountId: "acc-1" }, "46648037", "2026-12-03T09:00:00Z");
  assert.equal(c.profit, 8.5);
  assert.equal(c.closePrice, 3990);
  assert.equal(await metaApi.closedPosition({ brokerAccountId: "acc-1" }, "nope", "2026-12-03T09:00:00Z"), null);
});

test("bad token and missing token", async () => {
  process.env.METAAPI_TOKEN = "wrong";
  await assert.rejects(metaApi.accountInfo({ brokerAccountId: "acc-1" }), /API token/);
  delete process.env.METAAPI_TOKEN;
  assert.equal(metaApi.configured(), false);
  await assert.rejects(metaApi.accountInfo({ brokerAccountId: "acc-1" }), (e) => e.code === "NOT_CONFIGURED");
  process.env.METAAPI_TOKEN = "test-token";
});
