// Auto-trading robot API (routes/robotRoutes.js, all behind `protect`):
// connect an MT4/MT5 account with its login, password and server (through
// MetaApi, services/robot/brokers/metaApi.js) or a paper account, choose
// strategies / symbols / risk, start and stop, see trades and the log.
// Every route only ever touches the signed-in user's own accounts.
const mongoose = require("mongoose");
const crypto = require("crypto");
const RobotAccount = require("../models/RobotAccount");
const RobotTrade = require("../models/RobotTrade");
const RobotEvent = require("../models/RobotEvent");
const strategies = require("../services/robot/strategies");
const { SYMBOLS, bySymbol } = require("../services/robot/symbols");
const engine = require("../services/robot/engine");
const metaApi = require("../services/robot/brokers/metaApi");
const paper = require("../services/robot/brokers/paper");

const fail = (res, status, message, extra = {}) => res.status(status).json({ message, ...extra });

// MetaApi charges for repeated failed broker logins: at most 5 connect
// attempts per user per hour.
const attempts = new Map();
function allowAttempt(userId) {
  const now = Date.now(), list = (attempts.get(String(userId)) || []).filter((t) => now - t < 3600e3);
  if (list.length >= 5) return false;
  list.push(now); attempts.set(String(userId), list);
  return true;
}

// Strategies ticked for a new account: the ones that passed the backtest on
// at least one of the default symbols; default symbols: those where at
// least one strategy passed.
function defaults() {
  const bt = engine.loadBacktests().results || {};
  const syms = SYMBOLS.map((s) => s.symbol).filter((sym) => Object.values(bt[sym] || {}).some((r) => r.passed));
  const strats = strategies.STRATEGIES.map((s) => s.key).filter((k) => syms.some((sym) => bt[sym]?.[k]?.passed));
  return { symbols: syms.length ? syms : ["XAUUSD"], strategies: strats };
}

function view(acc) {
  const o = acc.toObject({ flattenMaps: true });
  delete o.paper;
  delete o.__v;
  delete o.eaToken; // only from GET /accounts/:id/ea
  if (o.ea) o.ea = { lastSeenAt: o.ea.lastSeenAt, version: o.ea.version }; // the full EA snapshot stays server-side
  o.liveConfirmed = !!o.liveConfirmedAt;
  return o;
}

async function own(req, res) {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) { fail(res, 404, "Account not found"); return null; }
  const acc = await RobotAccount.findOne({ _id: req.params.id, user: req.user._id });
  if (!acc) fail(res, 404, "Account not found");
  return acc;
}

exports.catalog = async (req, res) => {
  const bt = engine.loadBacktests();
  res.json({
    strategies: strategies.describe().map((s) => ({
      ...s,
      results: Object.fromEntries(SYMBOLS.map((x) => [x.symbol, bt.results?.[x.symbol]?.[s.key] || null])),
    })),
    symbols: SYMBOLS.map(({ symbol, label }) => ({ symbol, label })),
    backtest: { generatedAt: bt.generatedAt, period: bt.period, rules: bt.rules, data: bt.data },
    metaApiConfigured: metaApi.configured(),
    defaults: defaults(),
  });
};

exports.listAccounts = async (req, res) => {
  const accounts = await RobotAccount.find({ user: req.user._id }).sort({ createdAt: 1 });
  res.json(accounts.map(view));
};

exports.connect = async (req, res) => {
  const { broker = "metaapi", platform = "mt5", login, password, server, label, balance } = req.body || {};
  const d = defaults();
  try {
    if (broker === "paper") {
      const start = Math.min(Math.max(Number(balance) || 10000, 100), 10000000);
      const n = await RobotAccount.countDocuments({ user: req.user._id, broker: "paper" });
      if (n >= 3) return fail(res, 400, "You can have up to 3 paper accounts.");
      const acc = await RobotAccount.create({
        user: req.user._id, broker: "paper", login: `paper-${Date.now().toString(36)}`, server: "Simulated", label: label || "Paper account",
        accountType: "demo", connection: { status: "connected", message: "Paper trading (simulated money)", checkedAt: new Date() },
        paper: paper.create(start), ...d,
      });
      await RobotEvent.create({ account: acc._id, message: `Paper account created with ${start} USD of simulated money.` });
      return res.status(201).json(view(acc));
    }
    if (broker === "ea") {
      const n = await RobotAccount.countDocuments({ user: req.user._id, broker: "ea" });
      if (n >= 5) return fail(res, 400, "You can have up to 5 EA-linked accounts.");
      const acc = await RobotAccount.create({
        user: req.user._id, broker: "ea", platform: "mt5", login: `ea-${crypto.randomBytes(4).toString("hex")}`, server: "MT5 (EA bridge)",
        label: label || "My MT5 (EA)", eaToken: crypto.randomBytes(24).toString("hex"),
        connection: { status: "connecting", message: "Waiting for the EA: download it below, add it to a chart in MT5, and allow WebRequest for the TradeMind URL.", checkedAt: new Date() },
        ...d,
      });
      await RobotEvent.create({ account: acc._id, message: "EA-linked account created. Download the EA and run it in MT5 to connect." });
      return res.status(201).json(view(acc));
    }
    if (broker !== "metaapi") return fail(res, 400, "Unknown broker type");
    if (!["mt4", "mt5"].includes(platform)) return fail(res, 400, "Platform must be MT4 or MT5");
    if (!/^\d{3,20}$/.test(String(login || "").trim())) return fail(res, 400, "The login is your MT4/MT5 account number (digits only).");
    if (typeof password !== "string" || !password || password.length > 100) return fail(res, 400, "Enter the account's password.");
    if (typeof server !== "string" || !server.trim() || server.length > 100) return fail(res, 400, "Enter the broker server exactly as MT5 shows it (e.g. Exness-MT5Trial8).");
    if (!metaApi.configured()) return fail(res, 503, "Live broker connections are not set up on this server yet (MetaApi token missing). Use a paper account meanwhile.");
    const key = { user: req.user._id, broker: "metaapi", login: String(login).trim(), server: server.trim() };
    let acc = await RobotAccount.findOne(key);
    // A failed attempt (wrong password...) can be retried in place.
    if (acc && acc.connection?.status !== "error") return fail(res, 409, "This account is already connected (or still connecting).");
    if (!allowAttempt(req.user._id)) return fail(res, 429, "Too many connection attempts. Wait an hour and check the login details before trying again.");

    const pending = { status: "connecting", message: "Logging in to the broker through MetaApi -- this can take a few minutes.", checkedAt: new Date() };
    if (acc) {
      Object.assign(acc, { platform, label: label || acc.label, connection: pending });
      await acc.save();
    } else {
      acc = await RobotAccount.create({ ...key, platform, label: label || "", connection: pending, ...d });
    }
    await RobotEvent.create({ account: acc._id, message: `Account ${acc.login} on ${acc.server}: logging in through MetaApi.` });
    // MetaApi checks the login with the broker while it creates the cloud
    // terminal, which can take over a minute -- longer than the browser
    // waits. So answer now and finish in the background; the page polls the
    // account's connection status. The password lives only in this closure.
    finishConnect(acc._id, { login, password, server, platform, name: label });
    res.status(201).json(view(acc));
  } catch (err) {
    if (err.code === 11000) return fail(res, 409, "This account is already connected.");
    // Never echo the request (it holds the password).
    fail(res, err instanceof metaApi.BrokerError && err.status && err.status < 500 ? 400 : 502, err.message || "Could not connect the account", { code: err.code });
  }
};

async function finishConnect(accountId, creds) {
  let acc;
  try {
    const found = await metaApi.findAccount(creds).catch(() => null);
    const r = found || await metaApi.connect(creds);
    if (found) await metaApi.deploy(found).catch(() => {});
    acc = await RobotAccount.findById(accountId);
    if (!acc) return; // removed meanwhile
    acc.brokerAccountId = r.brokerAccountId;
    acc.region = r.region || acc.region;
    acc.connection = { status: "connecting", message: "Starting the cloud terminal and logging in -- this can take a few minutes.", checkedAt: new Date() };
    await acc.save();
    await RobotEvent.create({ account: acc._id, message: found ? "Reusing the MetaApi terminal already set up for this account." : "MetaApi accepted the login; starting the cloud terminal." });
    engine.runAll({ filter: { _id: acc._id } }).catch(() => {});
  } catch (err) {
    acc = await RobotAccount.findById(accountId);
    if (!acc) return;
    acc.connection = { status: "error", message: err.message || "Could not connect the account", code: err.code || null, checkedAt: new Date() };
    await acc.save();
    await RobotEvent.create({ account: acc._id, level: "error", message: `Login failed: ${acc.connection.message}` });
  }
}

const NUM = {
  riskPercent: [0.01, 10], riskAmount: [0.01, 1000000], maxLot: [0.01, 1000],
  maxOpenTrades: [1, 50], maxTradesPerSymbol: [1, 10], dailyLossLimitPercent: [0.5, 50],
};
exports.updateSettings = async (req, res) => {
  const acc = await own(req, res);
  if (!acc) return;
  const b = req.body || {};
  if (b.strategies !== undefined) {
    if (!Array.isArray(b.strategies)) return fail(res, 400, "strategies must be a list");
    acc.strategies = [...new Set(b.strategies.filter((k) => strategies.byKey(k)))];
  }
  if (b.symbols !== undefined) {
    if (!Array.isArray(b.symbols)) return fail(res, 400, "symbols must be a list");
    acc.symbols = [...new Set(b.symbols.filter((s) => bySymbol(s)))];
  }
  if (b.allowUntested !== undefined) acc.allowUntested = !!b.allowUntested;
  if (b.avoidNews !== undefined) acc.avoidNews = !!b.avoidNews;
  if (b.riskMode !== undefined) {
    if (!["percent", "fixed"].includes(b.riskMode)) return fail(res, 400, "riskMode must be percent or fixed");
    acc.riskMode = b.riskMode;
  }
  for (const [k, [lo, hi]] of Object.entries(NUM)) {
    if (b[k] === undefined) continue;
    const v = Number(b[k]);
    if (!Number.isFinite(v) || v < lo || v > hi) return fail(res, 400, `${k} must be between ${lo} and ${hi}`);
    acc[k] = ["maxOpenTrades", "maxTradesPerSymbol"].includes(k) ? Math.round(v) : v;
  }
  if (b.label !== undefined) acc.label = String(b.label).slice(0, 60);
  await acc.save();
  res.json(view(acc));
};

exports.start = async (req, res) => {
  const acc = await own(req, res);
  if (!acc) return;
  if (acc.connection?.status !== "connected") return fail(res, 400, "The account is not connected to the broker yet.");
  if (!engine.tradablePairs(acc).length) {
    return fail(res, 400, acc.strategies.length && acc.symbols.length
      ? "None of the ticked strategies passed the backtest on the ticked symbols. Tick tested ones, or turn on \"Allow untested\"."
      : "Tick at least one strategy and one symbol.");
  }
  if (acc.accountType === "live") {
    if (req.body?.confirmLive !== true) return fail(res, 400, "This is a LIVE (real money) account. Confirm to let the robot trade it.", { needsLiveConfirm: true });
    acc.liveConfirmedAt = new Date();
  }
  acc.running = true;
  await acc.save();
  await RobotEvent.create({ account: acc._id, message: `Robot started (${engine.tradablePairs(acc).length} strategy/symbol pairs${acc.accountType === "live" ? ", LIVE money confirmed" : ""}).` });
  engine.runAll({ filter: { _id: acc._id } }).catch(() => {});
  res.json(view(acc));
};

exports.stop = async (req, res) => {
  const acc = await own(req, res);
  if (!acc) return;
  acc.running = false;
  await acc.save();
  await RobotEvent.create({ account: acc._id, message: "Robot stopped. Open trades keep their stop loss and take profit; the robot still records how they close." });
  res.json(view(acc));
};

// Emergency: close every open robot trade on the account now.
exports.closeAll = async (req, res) => {
  const acc = await own(req, res);
  if (!acc) return;
  const broker = engine.brokerFor(acc, engine.defaultMarket());
  const open = await RobotTrade.find({ account: acc._id, status: "open" });
  const results = [];
  for (const t of open) {
    if (!t.positionId) { results.push({ symbol: t.symbol, ok: false, message: "no position id yet" }); continue; }
    const r = await broker.closePosition(acc, t.positionId).catch((err) => ({ ok: false, message: err.message }));
    if (r.ok) { t.closeReason = "closed by you (close all)"; await t.save(); }
    results.push({ symbol: t.symbol, ok: r.ok, message: r.message });
  }
  if (acc.paper) { acc.markModified("paper"); await acc.save(); }
  await RobotEvent.create({ account: acc._id, level: "warn", message: `Close all: ${results.filter((r) => r.ok).length} of ${results.length} trades closed.` });
  engine.runAll({ filter: { _id: acc._id } }).catch(() => {});
  res.json({ results });
};

exports.reconnect = async (req, res) => {
  const acc = await own(req, res);
  if (!acc) return;
  if (acc.broker === "metaapi" && !acc.brokerAccountId) return fail(res, 400, "Enter the password again in Add account to connect this account.");
  if (acc.broker === "metaapi") acc.connection = { status: "connecting", message: "Checking the connection...", checkedAt: new Date() };
  await acc.save();
  await engine.runAll({ filter: { _id: acc._id } }).catch(() => {});
  res.json(view(await RobotAccount.findById(acc._id)));
};

const lastManualRun = new Map();
exports.runNow = async (req, res) => {
  const acc = await own(req, res);
  if (!acc) return;
  const last = lastManualRun.get(String(acc._id)) || 0;
  if (Date.now() - last < 30e3) return fail(res, 429, "The robot just ran; try again in 30 seconds.");
  lastManualRun.set(String(acc._id), Date.now());
  const r = await engine.runAll({ filter: { _id: acc._id } });
  if (r.skipped) return fail(res, 409, "The robot is already running a check; try again in a moment.");
  res.json(view(await RobotAccount.findById(acc._id)));
};

exports.remove = async (req, res) => {
  const acc = await own(req, res);
  if (!acc) return;
  const open = await RobotTrade.countDocuments({ account: acc._id, status: "open" });
  if (open && req.query.force !== "1") return fail(res, 400, `${open} robot trade(s) are still open. Close them first, or remove anyway (they keep their stop loss and take profit at the broker).`, { openTrades: open });
  if (acc.broker === "metaapi" && acc.brokerAccountId) {
    try { await metaApi.remove(acc); } catch (err) { return fail(res, 502, `Could not remove the MetaApi account: ${err.message}`); }
  }
  await Promise.all([RobotTrade.deleteMany({ account: acc._id, status: { $in: ["skipped", "failed"] } }), RobotEvent.deleteMany({ account: acc._id })]);
  await acc.deleteOne();
  res.json({ success: true });
};

exports.trades = async (req, res) => {
  const acc = await own(req, res);
  if (!acc) return;
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const [open, recent, closedStats] = await Promise.all([
    RobotTrade.find({ account: acc._id, status: "open" }).sort({ openedAt: -1 }).lean(),
    RobotTrade.find({ account: acc._id, status: { $ne: "open" } }).sort({ updatedAt: -1 }).limit(limit).lean(),
    RobotTrade.aggregate([
      { $match: { account: acc._id, status: "closed" } },
      { $group: { _id: "$strategy", trades: { $sum: 1 }, wins: { $sum: { $cond: [{ $gt: ["$profit", 0] }, 1, 0] } }, profit: { $sum: "$profit" }, r: { $sum: "$r" } } },
    ]),
  ]);
  const total = closedStats.reduce((a, s) => ({ trades: a.trades + s.trades, wins: a.wins + s.wins, profit: a.profit + s.profit, r: a.r + (s.r || 0) }), { trades: 0, wins: 0, profit: 0, r: 0 });
  // Floating profit of open trades, from the paper state or the last info.
  let floating = null;
  if (acc.paper?.positions) floating = Object.fromEntries(acc.paper.positions.map((p) => [p.id, p.profit]));
  res.json({
    open: open.map((t) => ({ ...t, floating: floating?.[t.positionId] ?? null })),
    recent,
    stats: { ...total, profit: Math.round(total.profit * 100) / 100, r: Math.round(total.r * 100) / 100, byStrategy: closedStats },
  });
};

exports.events = async (req, res) => {
  const acc = await own(req, res);
  if (!acc) return;
  res.json(await RobotEvent.find({ account: acc._id }).sort({ createdAt: -1 }).limit(Math.min(Number(req.query.limit) || 100, 300)).lean());
};

// The EA bridge's secret and URL, for the EA the owner downloads.
exports.eaSetup = async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) return fail(res, 404, "Account not found");
  const acc = await RobotAccount.findOne({ _id: req.params.id, user: req.user._id, broker: "ea" }).select("+eaToken");
  if (!acc) return fail(res, 404, "Account not found");
  if (req.method === "POST") { // new token: the old EA stops working
    acc.eaToken = crypto.randomBytes(24).toString("hex");
    await acc.save();
    await RobotEvent.create({ account: acc._id, level: "warn", message: "EA token changed: download the EA again and replace it in MT5." });
  }
  // Render sits behind a proxy: the public scheme is in x-forwarded-proto.
  const proto = String(req.get("x-forwarded-proto") || req.protocol).split(",")[0].trim();
  const base = (process.env.ROBOT_EA_BASE_URL || process.env.SERVER_URL || `${proto}://${req.get("host")}`).replace(/\/$/, "");
  res.json({ token: acc.eaToken, url: `${base}/api/robot-ea`, magic: 20261203 });
};

exports._allowAttempt = allowAttempt;
