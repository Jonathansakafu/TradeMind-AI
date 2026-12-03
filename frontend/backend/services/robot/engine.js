// The auto-trading robot. Every run (every 2 min in-process, plus each cron
// cycle) and for every connected account:
//   1. connection: a new MetaApi account is polled until its cloud terminal
//      is logged in, then its demo/live type and broker symbol names are read
//   2. sync: robot trades that the broker closed (stop, target, by hand) are
//      recorded with their profit, written to the trade journal, and the
//      trader is notified; trades past their strategy's time limit are closed
//   3. risk: the daily loss limit (equity down X% from the day's start, UTC)
//      halts new trades until tomorrow; a live (real money) account trades
//      only after the trader confirmed it on the Robot page
//   4. signals: each ticked strategy x ticked symbol (only pairs that passed
//      the backtest unless "allow untested" is on) is evaluated on its last
//      closed candle -- the same code the backtest ran -- and a setup becomes
//      a market order with stop and target, sized so the stop loses the
//      chosen risk, unless a rule says no: max open trades, max per symbol,
//      high-impact news nearby, price already moved 0.5 ATR, lot too small.
// Every decision is kept (RobotTrade "skipped"/"failed" rows and RobotEvent
// log lines) so the Robot page can say why it did or didn't trade.
const crypto = require("crypto");
const RobotAccount = require("../../models/RobotAccount");
const RobotTrade = require("../../models/RobotTrade");
const RobotEvent = require("../../models/RobotEvent");
const strategies = require("./strategies");
const { bySymbol, mapBrokerSymbols } = require("./symbols");
const metaApi = require("./brokers/metaApi");
const { makePaperBroker } = require("./brokers/paper");
const eaBroker = require("./brokers/ea");

const HOUR = 3600e3;
const { TF_MS } = strategies;

// ---------------- pure helpers (tested in test/robot.test.js) ----------------

// Lots so that hitting the stop loses at most riskMoney: from the broker's
// tick size and loss-per-tick value of one lot, rounded DOWN to the volume
// step, capped by the broker's and the trader's maximum.
function sizeVolume({ riskMoney, stopDist, spec, price, maxLot }) {
  const tickSize = Number(spec?.tickSize), tickValue = Number(price?.lossTickValue);
  if (!(riskMoney > 0) || !(stopDist > 0) || !(tickSize > 0) || !(tickValue > 0)) return { volume: 0, reason: "could not size the trade (missing tick value)" };
  const lossPerLot = (stopDist / tickSize) * tickValue;
  const step = Number(spec.volumeStep) || 0.01, min = Number(spec.minVolume) || step;
  const decimals = Math.max(0, Math.ceil(-Math.log10(step) - 1e-9));
  let volume = Math.floor(riskMoney / lossPerLot / step + 1e-9) * step;
  volume = Math.min(volume, Number(spec.maxVolume) || Infinity, Number(maxLot) || Infinity);
  volume = Math.floor(volume / step + 1e-9) * step;
  volume = Number(volume.toFixed(decimals));
  if (volume < min - 1e-12) {
    return { volume: 0, reason: `risk ${riskMoney.toFixed(2)} is too small: the minimum ${min} lot would risk ${(min * lossPerLot).toFixed(2)}` };
  }
  return { volume, risk: volume * lossPerLot, lossPerLot };
}

const roundTo = (x, digits) => Number(Number(x).toFixed(digits ?? 5));
const dayKeyUtc = (t) => new Date(t).toISOString().slice(0, 10);

// The backtest results (scripts/robotBacktest.js); reloaded on change.
let backtests = null;
function loadBacktests() {
  if (!backtests) {
    try { backtests = require("../../data/robotBacktests.json"); } catch { backtests = { results: {} }; }
  }
  return backtests;
}
const passed = (strategyKey, symbol) => !!loadBacktests().results?.[symbol]?.[strategyKey]?.passed;

// The [strategy, symbol] pairs the account trades.
function tradablePairs(acc) {
  const out = [];
  for (const k of acc.strategies || []) {
    const s = strategies.byKey(k);
    if (!s) continue;
    for (const sym of acc.symbols || []) {
      if (!bySymbol(sym)) continue;
      if (acc.allowUntested || passed(k, sym)) out.push([s, sym]);
    }
  }
  return out;
}

// The daily loss limit: { day, halted, newlyHalted }.
function dailyLimit(acc, equity, now) {
  const key = dayKeyUtc(now);
  const day = acc.day?.key === key ? { ...acc.day } : { key, startEquity: equity, halted: false };
  let newlyHalted = false;
  if (!day.halted && day.startEquity > 0 && equity <= day.startEquity * (1 - acc.dailyLossLimitPercent / 100)) {
    day.halted = true; newlyHalted = true;
  }
  return { day, newlyHalted };
}

// ---------------- market data ----------------

function defaultMarket() {
  const rule = require("../ruleStrategy");
  const marketService = require("../marketService");
  return {
    closedBars: (symbol, tf, now) => rule.closedBars(symbol, tf, now),
    livePrice: async (symbol) => (await marketService.getLivePrice(symbol))?.price || null,
    newsNear: async (symbol, now) => {
      const cal = require("../economicCalendar");
      const events = await cal.getHighImpactEvents().catch(() => null);
      const ccys = cal.currenciesFor(symbol);
      return (events || []).find((e) => ccys.includes(e.currency) && e.time - now <= cal.QUIET_BEFORE_MS && now - e.time <= cal.quietAfterMs(e)) || null;
    },
  };
}

// One run's shared signal cache: every account trading EURUSD with the same
// strategy sees the same evaluation.
function signalSource(market, now) {
  const prepared = new Map(), cache = new Map();
  async function prep(symbol, tf) {
    const key = `${symbol}:${tf}`;
    if (!prepared.has(key)) {
      prepared.set(key, (async () => {
        const [bars, h4, h1] = await Promise.all([market.closedBars(symbol, tf, now), market.closedBars(symbol, "4h", now), market.closedBars(symbol, "1h", now)]);
        return { bars, P: strategies.prepare(bars, { h4, h1 }) };
      })());
    }
    return prepared.get(key);
  }
  return async (s, symbol) => {
    const key = `${s.key}:${symbol}`;
    if (!cache.has(key)) {
      cache.set(key, (async () => {
        const { bars, P } = await prep(symbol, s.tf);
        const i = bars.length - 1;
        if (i < s.minBars) return { none: `not enough ${s.tf} history (${bars.length})` };
        if (now - (bars[i].t + TF_MS[s.tf]) > Math.min(50 * 60e3, TF_MS[s.tf])) return { none: "no fresh candle" };
        const sig = strategies.signalAt(s, P, i);
        return sig ? { ...sig, barTime: new Date(bars[i].t), close: bars[i].close } : { none: "no setup" };
      })().catch((err) => ({ none: `data error: ${err.message}` })));
    }
    return cache.get(key);
  };
}

// ---------------- the run ----------------

function brokerFor(acc, market, now = Date.now()) {
  if (acc.broker === "paper") {
    return makePaperBroker({ livePrice: market.livePrice, candles: (sym) => market.closedBars(sym, "15m", now), now: () => now });
  }
  if (acc.broker === "ea") return eaBroker;
  return metaApi;
}

// A repeated warning/error (broker down, trading disabled...) is logged
// once an hour, not every run.
async function log(acc, level, message) {
  try {
    if (level === "error" || level === "warn") {
      const last = await RobotEvent.findOne({ account: acc._id }).sort({ createdAt: -1 }).lean();
      if (last?.message === message && Date.now() - new Date(last.createdAt).getTime() < 3600e3) return;
    }
    await RobotEvent.create({ account: acc._id, level, message });
  } catch { /* the log is best effort */ }
}

async function notify(acc, title, body, id) {
  try {
    const { dispatchMessage } = require("../notifyDispatcher");
    await dispatchMessage(acc.user, { title, body, url: "/robot", id, email: false, pref: "signalResults" });
  } catch { /* notifications are best effort */ }
}

// A closed robot trade in the trade journal (Trade model), like the EA's
// reported trades -- so Performance, Analytics and the weekly learning
// see the robot's results.
async function journal(t, strategyLabel) {
  try {
    const Trade = require("../../models/Trade");
    const { sessionForTime } = require("../../utils/tradingSession");
    const profit = Number(t.profit) || 0;
    await Trade.create({
      user: t.user, pair: t.symbol, direction: t.dir === 1 ? "buy" : "sell", type: "forex",
      entryPrice: t.entry, exitPrice: t.closePrice, stopLoss: t.stopLoss, takeProfit: t.takeProfit,
      lotSize: t.volume || 0.01, session: sessionForTime(t.closedAt || new Date()), setup: `Robot: ${strategyLabel}`,
      status: "closed", outcome: profit > 0 ? "win" : profit < 0 ? "loss" : "breakeven", profitLoss: profit,
      openedAt: t.openedAt, closedAt: t.closedAt,
      notes: `Placed by the TradeMind auto-trading robot (${strategyLabel}${t.detail ? `: ${t.detail}` : ""}). Closed by ${t.closeReason || "the broker"}.`,
    });
  } catch (err) { console.error("Robot journal entry failed:", err.message); }
}

async function syncConnection(acc, broker) {
  if (acc.broker === "ea") {
    // The EA can go offline any time (MT5 closed, PC asleep): check every run.
    const st = await broker.status(acc);
    const was = acc.connection?.status === "connected";
    if (!st.connected) {
      acc.connection = { status: "connecting", message: st.message, checkedAt: new Date() };
      if (was) await log(acc, "warn", "Your MT5 terminal went offline; the robot pauses new trades until it's back (open trades keep their stops at the broker).");
      return false;
    }
    if (was) { acc.connection.message = st.message; return true; }
  } else if (acc.connection?.status === "connected") return true;
  if (acc.broker === "metaapi" && !acc.brokerAccountId) {
    // Still being created (robotController.finishConnect). If that never
    // finished (server restarted mid-login), the password is gone: ask again.
    if (Date.now() - new Date(acc.connection?.checkedAt || acc.updatedAt || 0).getTime() > 10 * 60e3) {
      acc.connection = { status: "error", message: "The login did not finish (the server restarted). Enter the password again to connect.", checkedAt: new Date() };
    }
    return false;
  }
  const st = await broker.status(acc);
  if (!st.connected) {
    // A stopped terminal (never started, stopped from MetaApi's dashboard or
    // by MetaApi) can't log in: start it -- at most every 10 minutes, so a
    // terminal that fails to start isn't hammered. Also retried after a
    // failed start.
    if (["UNDEPLOYED", "CREATED", "DEPLOY_FAILED"].includes(st.state) && broker.deploy
      && Date.now() - new Date(acc.deployRequestedAt || 0).getTime() > 10 * 60e3) {
      try {
        await broker.deploy(acc);
        acc.deployRequestedAt = new Date();
        acc.connection = { status: "connecting", message: "Starting the cloud terminal and logging in -- this can take a few minutes.", checkedAt: new Date() };
        await log(acc, "info", "The MetaApi cloud terminal was stopped; starting it.");
      } catch (err) {
        acc.deployRequestedAt = new Date();
        acc.connection = { status: "error", message: `Could not start the cloud terminal: ${err.message}`, code: err.code || null, checkedAt: new Date() };
      }
      return false;
    }
    const failed = st.state === "DEPLOY_FAILED";
    acc.connection = { status: failed ? "error" : "connecting", message: st.message, checkedAt: new Date() };
    return false;
  }
  if (st.region) acc.region = st.region;
  const info = await broker.accountInfo(acc);
  acc.accountType = info.type;
  if (info.investorMode) {
    acc.connection = { status: "error", message: "This is an investor (read-only) password. Connect with the master password to trade.", checkedAt: new Date() };
    return false;
  }
  const names = await broker.symbols(acc).catch(() => []);
  const map = mapBrokerSymbols(names);
  acc.symbolMap = map;
  acc.connection = { status: "connected", message: `${acc.broker === "ea" ? "EA connected: " : "Connected to "}${info.broker || "the broker"} (${info.type === "live" ? "LIVE money" : "demo"} account${info.login ? ` ${info.login}` : ""}, ${Object.keys(map).length} robot symbols found)`, checkedAt: new Date() };
  await log(acc, "info", acc.connection.message);
  return true;
}

async function syncTrades(acc, broker, now) {
  const open = await RobotTrade.find({ account: acc._id, status: "open" });
  if (!open.length) return;
  const positions = await broker.positions(acc);
  for (const t of open) {
    const pos = positions.find((p) => (t.positionId && p.id === t.positionId) || (t.clientId && p.clientId === t.clientId));
    if (pos) {
      if (!t.positionId) { t.positionId = pos.id; await t.save(); }
      const s = strategies.byKey(t.strategy);
      const hold = (t.maxHoldHours || s?.maxHoldHours || 48) * HOUR;
      if (now - t.openedAt.getTime() > hold) {
        const r = await broker.closePosition(acc, pos.id);
        if (!r.ok) { await log(acc, "error", `Could not close ${t.symbol} after its ${hold / HOUR} h time limit: ${r.message || r.code}`); continue; }
        t.closeReason = "time limit";
        await t.save();
        if (r.pending) continue; // the EA closes it; recorded on a later run
      } else continue;
    }
    if (!t.positionId) {
      // A queued order (EA bridge) that MT5 rejected or never picked up.
      const pr = broker.pendingResult ? await broker.pendingResult(acc, t.clientId).catch(() => null) : null;
      if (pr?.failed) {
        t.status = "failed"; t.error = pr.message;
        await t.save();
        await log(acc, "error", `${t.symbol} ${t.dir === 1 ? "BUY" : "SELL"}: ${pr.message}`);
        continue;
      }
      // Never confirmed and not among the open positions.
      if (now - t.openedAt.getTime() > 10 * 60e3) {
        t.status = "failed"; t.error = `${t.error ? `${t.error}; ` : ""}no position found at the broker`;
        await t.save();
        await log(acc, "error", `${t.symbol} ${t.dir === 1 ? "BUY" : "SELL"}: the broker never confirmed the order and no position was found.`);
      }
      continue;
    }
    const closed = await broker.closedPosition(acc, t.positionId, t.openedAt).catch(() => null);
    if (!closed) {
      if (now - t.openedAt.getTime() > 3 * 24 * HOUR) { t.status = "closed"; t.closeReason = "not found at the broker"; t.closedAt = new Date(now); await t.save(); }
      continue;
    }
    t.status = "closed";
    t.profit = Math.round(closed.profit * 100) / 100;
    t.closePrice = closed.closePrice;
    t.closedAt = closed.closedAt || new Date(now);
    if (!t.closeReason) {
      const tol = Math.abs(t.entry - t.stopLoss) * 0.15;
      t.closeReason = closed.reason || (Math.abs(closed.closePrice - t.stopLoss) <= tol ? "stop loss" : t.takeProfit && Math.abs(closed.closePrice - t.takeProfit) <= tol ? "take profit" : "closed in the terminal");
    }
    t.r = t.riskAmount ? Math.round((t.profit / t.riskAmount) * 100) / 100 : null;
    await t.save();
    const s = strategies.byKey(t.strategy);
    const ccy = acc.info?.currency || "";
    await log(acc, "trade", `${t.symbol} ${t.dir === 1 ? "BUY" : "SELL"} (${s?.label || t.strategy}) closed by ${t.closeReason}: ${t.profit >= 0 ? "+" : ""}${t.profit} ${ccy}${t.r != null ? ` (${t.r >= 0 ? "+" : ""}${t.r}R)` : ""}`);
    await notify(acc, `${t.profit >= 0 ? "✅" : "🛑"} Robot: ${t.symbol} ${t.dir === 1 ? "BUY" : "SELL"} closed ${t.profit >= 0 ? "+" : ""}${t.profit} ${ccy}`, `${s?.label || t.strategy} — ${t.closeReason}.`, `robot-close-${t._id}`);
    await journal(t, s?.label || t.strategy);
  }
}

async function record(acc, s, symbol, sig, status, error) {
  try {
    await RobotTrade.create({ account: acc._id, user: acc.user, strategy: s.key, symbol, dir: sig.dir, barTime: sig.barTime, detail: sig.detail, status, error });
  } catch (err) { if (err.code !== 11000) throw err; return false; }
  await log(acc, status === "failed" ? "error" : "warn", `${symbol} ${sig.dir === 1 ? "BUY" : "SELL"} (${s.label}) not placed: ${error}`);
  return true;
}

async function tradeSignals(acc, broker, info, signal, market, now) {
  const pairs = tradablePairs(acc);
  if (!pairs.length) return;
  let open = await RobotTrade.find({ account: acc._id, status: "open" }).select("symbol").lean();
  for (const [s, symbol] of pairs) {
    const sig = await signal(s, symbol);
    if (!sig || sig.none) continue;
    if (await RobotTrade.exists({ account: acc._id, strategy: s.key, symbol, barTime: sig.barTime })) continue;
    const brokerSymbol = acc.broker === "paper" ? symbol : acc.symbolMap?.get?.(symbol) || acc.symbolMap?.[symbol];
    if (!brokerSymbol) { await record(acc, s, symbol, sig, "skipped", `${symbol} was not found at this broker`); continue; }
    if (open.length >= acc.maxOpenTrades) { await record(acc, s, symbol, sig, "skipped", `already ${open.length} open trades (max ${acc.maxOpenTrades})`); continue; }
    if (open.filter((t) => t.symbol === symbol).length >= acc.maxTradesPerSymbol) { await record(acc, s, symbol, sig, "skipped", `already ${acc.maxTradesPerSymbol} open on ${symbol}`); continue; }
    if (acc.avoidNews) {
      const near = await market.newsNear(symbol, now).catch(() => null);
      if (near) { await record(acc, s, symbol, sig, "skipped", `high-impact news: ${near.currency} ${near.title} at ${new Date(near.time).toISOString().slice(11, 16)} UTC`); continue; }
    }
    let px, spec;
    try { [px, spec] = await Promise.all([broker.price(acc, brokerSymbol), broker.symbolSpec(acc, brokerSymbol)]); }
    catch (err) { await record(acc, s, symbol, sig, "failed", `no price from the broker: ${err.message}`); continue; }
    const entry = sig.dir === 1 ? px.ask : px.bid;
    if (Math.abs(entry - sig.close) > 0.5 * sig.atr) { await record(acc, s, symbol, sig, "skipped", "price moved more than 0.5 ATR since the setup"); continue; }
    const digits = spec.digits ?? 5;
    const stopLoss = roundTo(entry - sig.dir * sig.risk, digits), takeProfit = roundTo(entry + sig.dir * s.targetR * sig.risk, digits);
    const riskMoney = acc.riskMode === "fixed" ? acc.riskAmount : (info.equity * acc.riskPercent) / 100;
    const size = sizeVolume({ riskMoney, stopDist: Math.abs(entry - stopLoss), spec, price: px, maxLot: acc.maxLot });
    if (!size.volume) { await record(acc, s, symbol, sig, "skipped", size.reason); continue; }
    const clientId = `TM${crypto.randomBytes(5).toString("hex")}`; // 12 chars; + comment <= 26
    const comment = `TM ${s.key}`.slice(0, 14);
    let t;
    try {
      t = await RobotTrade.create({
        account: acc._id, user: acc.user, strategy: s.key, symbol, brokerSymbol, dir: sig.dir, barTime: sig.barTime,
        volume: size.volume, entry, stopLoss, takeProfit, riskAmount: Math.round(size.risk * 100) / 100, detail: sig.detail,
        clientId, status: "open", maxHoldHours: s.maxHoldHours, openedAt: new Date(now),
      });
    } catch (err) { if (err.code === 11000) continue; throw err; }
    let res;
    try { res = await broker.openMarket(acc, { symbol: brokerSymbol, dir: sig.dir, volume: size.volume, stopLoss, takeProfit, comment, clientId }); }
    catch (err) {
      // No answer (timeout, network): the order may still have been filled.
      // Keep the trade open without a position id; syncTrades finds it by
      // its clientId, or marks it failed after 10 minutes.
      t.error = `no confirmation from the broker yet (${err.message})`;
      await t.save();
      await log(acc, "warn", `${symbol} ${sig.dir === 1 ? "BUY" : "SELL"} (${s.label}): sent, waiting for the broker to confirm (${err.message})`);
      open = [...open, { symbol }];
      continue;
    }
    if (!res.ok) {
      t.status = "failed"; t.error = `${res.code ? `${res.code}: ` : ""}${res.message || "rejected"}`;
      await t.save();
      await log(acc, "error", `${symbol} ${sig.dir === 1 ? "BUY" : "SELL"} (${s.label}) rejected by the broker: ${t.error}`);
      continue;
    }
    t.positionId = res.positionId; t.orderId = res.orderId;
    if (!t.positionId && !res.pending) {
      // Some brokers answer with the order id only: look the position up now.
      const pos = (await broker.positions(acc).catch(() => [])).find((p) => p.clientId === clientId);
      if (pos) t.positionId = pos.id;
    }
    await t.save();
    open = [...open, { symbol }];
    const ccy = info.currency || "";
    await log(acc, "trade", `${res.pending ? "Sent to your MT5:" : "Opened"} ${symbol} ${sig.dir === 1 ? "BUY" : "SELL"} ${size.volume} lot at ${roundTo(entry, digits)}, SL ${stopLoss}, TP ${takeProfit}, risk ${t.riskAmount} ${ccy} — ${s.label}: ${sig.detail}`);
    await notify(acc, `🤖 Robot ${acc.accountType === "live" ? "(LIVE)" : "(demo)"}: ${symbol} ${sig.dir === 1 ? "BUY" : "SELL"} ${size.volume} lot`, `${s.label}: ${sig.detail}. SL ${stopLoss}, TP ${takeProfit}, risk ${t.riskAmount} ${ccy}.`, `robot-open-${t._id}`);
  }
}

async function runAccount(acc, { market, signal, now, brokers = brokerFor }) {
  const broker = brokers(acc, market, now);
  try {
    if (!(await syncConnection(acc, broker))) return;
    if (broker.tick) await broker.tick(acc);
    const info = await broker.accountInfo(acc);
    acc.info = { balance: info.balance, equity: info.equity, currency: info.currency, broker: info.broker, leverage: info.leverage, login: info.login, server: info.server, hedging: info.hedging, updatedAt: new Date() };
    if (info.type && info.type !== acc.accountType) {
      acc.accountType = info.type;
      if (info.type === "live") acc.liveConfirmedAt = null;
    }
    await syncTrades(acc, broker, now);
    if (!acc.running) return;
    if (acc.accountType === "live" && !acc.liveConfirmedAt) return;
    if (info.tradeAllowed === false) { await log(acc, "warn", "The broker does not allow trading on this account right now."); return; }
    const { day, newlyHalted } = dailyLimit(acc, info.equity, now);
    acc.day = day;
    if (newlyHalted) {
      await log(acc, "warn", `Daily loss limit reached (equity ${info.equity} vs ${day.startEquity} at the start of the day, limit ${acc.dailyLossLimitPercent}%). No new trades until tomorrow (UTC).`);
      await notify(acc, "⛔ Robot paused for today", `Daily loss limit of ${acc.dailyLossLimitPercent}% reached. Open trades keep their stops; new trades resume tomorrow.`, `robot-halt-${acc._id}-${day.key}`);
    }
    if (day.halted) return;
    await tradeSignals(acc, broker, info, signal, market, now);
  } catch (err) {
    const msg = err.message || String(err);
    if (err.status === 404 && acc.broker === "metaapi") acc.connection = { status: "connecting", message: "MetaApi account not ready yet", checkedAt: new Date() };
    await log(acc, "error", `Robot run failed: ${msg}`);
  } finally {
    acc.lastRunAt = new Date(now);
    if (acc.paper) acc.markModified("paper");
    await acc.save().catch((err) => console.error("Robot account save failed:", err.message));
  }
}

let busy = false;
// market / brokers are swappable for tests.
async function runAll({ now = Date.now(), market = defaultMarket(), filter = {}, brokers } = {}) {
  if (busy) return { skipped: true };
  busy = true;
  try {
    const accounts = await RobotAccount.find({ ...filter, $or: [{ running: true }, { "connection.status": "connecting" }, { "connection.status": "connected" }] });
    const signal = signalSource(market, now);
    for (const acc of accounts) await runAccount(acc, { market, signal, now, brokers });
    return { accounts: accounts.length };
  } finally { busy = false; }
}

function start(intervalMs = 2 * 60e3) {
  const tick = () => runAll().catch((err) => console.error("Robot run failed:", err.message));
  setTimeout(tick, 30e3);
  return setInterval(tick, intervalMs);
}

module.exports = { runAll, runAccount, start, brokerFor, defaultMarket, sizeVolume, tradablePairs, dailyLimit, passed, loadBacktests, signalSource, _reset: () => { backtests = null; } };
