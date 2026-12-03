// EA bridge (free): the trader's own MT5 terminal runs the TradeMind Robot
// EA (frontend/src/data/robotEa.js), logged in to their account. Every few
// seconds the EA checks in (routes/robotEaRoutes.js) with the account's
// balance, positions, recent robot deals and the prices / contract specs
// of the symbols the robot watches, and gets back the orders the robot
// queued (models/RobotCommand.js). This adapter serves the engine from that
// snapshot (account.ea) and queues orders instead of sending them: an open
// or close answers { ok: true, pending: true } and the engine sees the
// result on a later run, through the positions and deals the EA reports.
const RobotCommand = require("../../../models/RobotCommand");

const ONLINE_MS = 90e3;    // the EA counts as online if it checked in this recently
const QUOTE_MS = 120e3;    // prices older than this aren't traded on

const state = (acc) => acc.ea || {};
const online = (acc) => Date.now() - new Date(state(acc).lastSeenAt || 0).getTime() < ONLINE_MS;
const offline = () => new Error("Your MT5 terminal is not connected: open MT5 with the TradeMind Robot EA running on a chart.");

async function status(acc) {
  const s = state(acc);
  if (!s.lastSeenAt) return { connected: false, state: "WAITING", message: "Waiting for the EA: download it below, add it to a chart in MT5, and allow WebRequest for the TradeMind URL." };
  if (!online(acc)) return { connected: false, state: "OFFLINE", message: `MT5 / the EA last checked in ${new Date(s.lastSeenAt).toISOString().slice(0, 16).replace("T", " ")} UTC -- open MT5 and keep the EA running.` };
  if (s.info && s.info.tradeAllowed === false) return { connected: true, state: "ONLINE", message: "EA connected, but trading is switched off in MT5 (enable Algo Trading)." };
  return { connected: true, state: "ONLINE", message: "EA connected" };
}

async function accountInfo(acc) {
  if (!online(acc)) throw offline();
  const i = state(acc).info || {};
  return {
    balance: i.balance, equity: i.equity, currency: i.currency, broker: i.broker, server: i.server, login: i.login,
    leverage: i.leverage, tradeAllowed: i.tradeAllowed !== false, type: i.type === "live" ? "live" : "demo", hedging: i.hedging,
  };
}

async function symbols(acc) { return state(acc).symbols || []; }

function quote(acc, symbol) {
  const q = state(acc).quotes?.[symbol];
  if (!q || Date.now() - new Date(q.at || 0).getTime() > QUOTE_MS) {
    throw new Error(`MT5 hasn't sent a fresh price for ${symbol} yet (is it in Market Watch?)`);
  }
  return q;
}
async function price(acc, symbol) {
  if (!online(acc)) throw offline();
  const q = quote(acc, symbol);
  return { bid: q.bid, ask: q.ask, lossTickValue: q.tickValueLoss, profitTickValue: q.tickValueLoss, time: q.at };
}
async function symbolSpec(acc, symbol) {
  const q = quote(acc, symbol);
  return { tickSize: q.tickSize, minVolume: q.minVolume, maxVolume: q.maxVolume, volumeStep: q.volumeStep, contractSize: q.contractSize, digits: q.digits };
}

async function positions(acc) {
  // An offline EA's snapshot is stale: report nothing so no trade is
  // judged closed from it (the engine then waits).
  if (!online(acc)) throw offline();
  return (state(acc).positions || []).map((p) => ({ ...p, id: String(p.id), clientId: p.comment || null }));
}

async function openMarket(acc, { symbol, dir, volume, stopLoss, takeProfit, clientId }) {
  if (!online(acc)) return { ok: false, code: "EA_OFFLINE", message: offline().message };
  await RobotCommand.create({ account: acc._id, type: "open", clientId, symbol, dir, volume, stopLoss, takeProfit });
  return { ok: true, pending: true, message: "sent to your MT5", positionId: null, orderId: null };
}

async function closePosition(acc, positionId) {
  const p = (state(acc).positions || []).find((x) => String(x.id) === String(positionId));
  if (!p) return { ok: false, code: "NOT_FOUND", message: "position not found in MT5" };
  // One close order per position at a time.
  const recent = await RobotCommand.exists({ account: acc._id, type: "close", positionId: String(positionId), status: { $in: ["pending", "sent"] }, createdAt: { $gte: new Date(Date.now() - 5 * 60e3) } });
  if (!recent) await RobotCommand.create({ account: acc._id, type: "close", positionId: String(positionId), ticket: String(p.ticket || p.id), symbol: p.symbol });
  return { ok: true, pending: true, message: "close sent to your MT5" };
}

// From the deals the EA reports (robot magic number, last days).
async function closedPosition(acc, positionId) {
  const deals = (state(acc).deals || []).filter((d) => String(d.positionId) === String(positionId));
  const outs = deals.filter((d) => d.entry !== "in");
  if (!outs.length) return null;
  const last = outs.reduce((a, d) => (new Date(d.time) > new Date(a.time) ? d : a));
  return { profit: deals.reduce((a, d) => a + (Number(d.profit) || 0), 0), closePrice: last.price, closedAt: new Date(last.time) };
}

// The fate of a queued open order: { failed, message } once MT5 rejected
// it or it expired; null while it's pending or after it was filled.
async function pendingResult(acc, clientId) {
  const c = await RobotCommand.findOne({ account: acc._id, clientId }).lean();
  if (!c) return null;
  if (c.status === "failed") return { failed: true, message: `MT5 rejected the order: ${c.result?.code ? `${c.result.code} ` : ""}${c.result?.message || ""}`.trim() };
  if (c.status === "expired") return { failed: true, message: "MT5 didn't pick the order up within 90 seconds (was the terminal online?)" };
  return null;
}

module.exports = { kind: "ea", ONLINE_MS, configured: () => true, status, accountInfo, symbols, price, symbolSpec, positions, openMarket, closePosition, closedPosition, pendingResult, remove: async () => {} };
