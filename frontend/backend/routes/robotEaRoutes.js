// Endpoints the TradeMind Robot EA calls from the trader's MT5 terminal
// (EA bridge, services/robot/brokers/ea.js). No JWT: each robot account has
// its own secret EA token (RobotAccount.eaToken), shown only to its owner
// and built into the EA they download. Mounted at /api/robot-ea, apart from
// /api/robot (whose router requires a login for every route).
//
// POST /sync    the EA's check-in: account info, positions, robot deals,
//               quotes; answers in plain text lines that MQL5 can parse:
//                 OK
//                 POLL <seconds>
//                 WATCH <broker symbol>,<broker symbol>,...
//                 SENDSYMBOLS                       (send the symbol list next time)
//                 CMD <id>|OPEN|<symbol>|<1 buy / -1 sell>|<lots>|<sl>|<tp>|<comment>
//                 CMD <id>|CLOSE|<ticket>
// POST /result  the outcome of one command.
const router = require("express").Router();
const mongoose = require("mongoose");
const RobotAccount = require("../models/RobotAccount");
const RobotCommand = require("../models/RobotCommand");
const RobotTrade = require("../models/RobotTrade");
const { mapBrokerSymbols } = require("../services/robot/symbols");

const POLL_SECONDS = 5;
const OPEN_EXPIRY_MS = 90e3;
const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : null);
const str = (x, n = 64) => (x == null ? "" : String(x).slice(0, n));
// MT5 times are the broker server's clock; tzOffset = server minus UTC, in
// seconds (rounded to 15 min, at most +-14 h).
const offsetOf = (body) => Math.max(-14 * 3600, Math.min(14 * 3600, Math.round((Number(body.tzOffset) || 0) / 900) * 900));
const isoFromEpoch = (s, off = 0) => (Number(s) > 0 ? new Date((Number(s) - off) * 1000).toISOString() : null);
const text = (res, status, lines) => res.status(status).type("text/plain").send(`${lines.join("\n")}\n`);

async function byToken(token) {
  if (typeof token !== "string" || !/^[a-f0-9]{48}$/.test(token)) return null;
  return RobotAccount.findOne({ broker: "ea", eaToken: token }).select("+eaToken");
}

// Pure: the account snapshot from an EA check-in (sizes capped, numbers checked).
function snapshot(body, prev = {}) {
  const i = body.info || {};
  const off = offsetOf(body);
  const quotes = {};
  for (const [sym, q] of Object.entries(body.quotes || {}).slice(0, 30)) {
    quotes[str(sym, 32)] = {
      bid: num(q.bid), ask: num(q.ask), tickSize: num(q.tickSize), tickValueLoss: num(q.tickValueLoss),
      minVolume: num(q.minVolume), maxVolume: num(q.maxVolume), volumeStep: num(q.volumeStep), digits: num(q.digits), contractSize: num(q.contractSize),
      at: new Date().toISOString(),
    };
  }
  return {
    lastSeenAt: new Date().toISOString(),
    version: str(body.version, 16),
    info: {
      login: str(i.login, 20), server: str(i.server, 100), broker: str(i.broker, 100), currency: str(i.currency, 8),
      balance: num(i.balance), equity: num(i.equity), leverage: num(i.leverage), tradeAllowed: i.tradeAllowed !== false && i.tradeAllowed !== 0,
      type: i.type === "live" || i.type === "real" ? "live" : "demo", hedging: i.hedging !== false && i.hedging !== 0,
    },
    positions: (Array.isArray(body.positions) ? body.positions : []).slice(0, 500).map((p) => ({
      id: str(p.id, 24), ticket: str(p.ticket || p.id, 24), symbol: str(p.symbol, 32), dir: p.type === "sell" ? -1 : 1,
      volume: num(p.volume), openPrice: num(p.openPrice), stopLoss: num(p.sl), takeProfit: num(p.tp), profit: num(p.profit),
      comment: str(p.comment, 32), magic: num(p.magic), time: isoFromEpoch(p.time, off),
    })),
    deals: (Array.isArray(body.deals) ? body.deals : []).slice(0, 500).map((d) => ({
      positionId: str(d.positionId, 24), entry: d.entry === "in" ? "in" : "out", profit: num(d.profit), price: num(d.price), time: isoFromEpoch(d.time, off),
    })),
    quotes: { ...(prev.quotes || {}), ...quotes },
    // The symbol list comes on the first check-in and when asked for.
    symbols: Array.isArray(body.symbols) ? body.symbols.slice(0, 1500).map((s) => str(s, 32)).filter(Boolean) : prev.symbols || [],
  };
}

const lastKick = new Map();
// What a new / reconnecting EA's check-in triggers (tests swap it).
let kick = (accountId) => require("../services/robot/engine").runAll({ filter: { _id: accountId } });
router.post("/sync", async (req, res) => {
  try {
    const acc = await byToken(req.body?.token);
    if (!acc) return text(res, 401, ["ERROR wrong or old EA token -- download the EA again from the Robot page"]);
    const firstContact = !acc.ea?.lastSeenAt;
    acc.ea = snapshot(req.body, acc.ea || {});
    if (acc.ea.symbols.length) {
      const map = mapBrokerSymbols(acc.ea.symbols);
      if (JSON.stringify(map) !== JSON.stringify(Object.fromEntries(acc.symbolMap || []))) acc.symbolMap = map;
    }
    acc.markModified("ea");
    // The symbols the robot trades on this account, by the broker's names.
    const watch = (acc.symbols || []).map((s) => acc.symbolMap?.get?.(s)).filter(Boolean);

    // Expire stale opens, then hand out what's pending (once).
    await RobotCommand.updateMany({ account: acc._id, type: "open", status: "pending", createdAt: { $lt: new Date(Date.now() - OPEN_EXPIRY_MS) } }, { status: "expired" });
    const cmds = await RobotCommand.find({ account: acc._id, status: "pending" }).sort({ createdAt: 1 }).limit(20);
    if (cmds.length) await RobotCommand.updateMany({ _id: { $in: cmds.map((c) => c._id) } }, { status: "sent", sentAt: new Date() });
    await acc.save();

    // A new or reconnecting EA: let the engine pick it up now, not in 2 min.
    if (acc.connection?.status !== "connected" || firstContact) {
      const k = String(acc._id);
      if (Date.now() - (lastKick.get(k) || 0) > 30e3) {
        lastKick.set(k, Date.now());
        Promise.resolve().then(() => kick(acc._id)).catch(() => {});
      }
    }
    const lines = ["OK", `POLL ${POLL_SECONDS}`, `WATCH ${watch.join(",")}`];
    if (!acc.ea.symbols.length) lines.push("SENDSYMBOLS");
    for (const c of cmds) {
      lines.push(c.type === "open"
        ? `CMD ${c._id}|OPEN|${c.symbol}|${c.dir}|${c.volume}|${c.stopLoss}|${c.takeProfit}|${c.clientId}`
        : `CMD ${c._id}|CLOSE|${c.ticket}`);
    }
    text(res, 200, lines);
  } catch (err) {
    console.error("Robot EA sync failed:", err.message);
    text(res, 500, ["ERROR server error, retrying"]);
  }
});

router.post("/result", async (req, res) => {
  try {
    const acc = await byToken(req.body?.token);
    if (!acc) return text(res, 401, ["ERROR wrong EA token"]);
    const id = req.body?.id;
    if (!mongoose.Types.ObjectId.isValid(String(id))) return text(res, 400, ["ERROR bad id"]);
    const ok = req.body.ok === true || req.body.ok === 1 || req.body.ok === "true";
    const c = await RobotCommand.findOneAndUpdate(
      { _id: id, account: acc._id },
      { status: ok ? "done" : "failed", doneAt: new Date(), result: { code: str(req.body.code), message: str(req.body.message, 200), positionId: str(req.body.positionId, 24), orderId: str(req.body.orderId, 24) } },
      { new: true },
    );
    if (!c) return text(res, 404, ["ERROR unknown command"]);
    if (ok && c.type === "open" && c.clientId && req.body.positionId) {
      await RobotTrade.updateOne({ account: acc._id, clientId: c.clientId, positionId: null }, { positionId: str(req.body.positionId, 24) });
    }
    text(res, 200, ["OK"]);
  } catch (err) {
    console.error("Robot EA result failed:", err.message);
    text(res, 500, ["ERROR server error"]);
  }
});

module.exports = router;
module.exports._snapshot = snapshot;
module.exports._setKick = (fn) => { kick = fn; };
