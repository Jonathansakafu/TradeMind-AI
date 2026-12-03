// A trading account connected to the auto-trading robot (services/robot/).
// broker "metaapi": a real MT4/MT5 account (live or demo) run by MetaApi's
// cloud terminal -- the login password is passed to MetaApi once and never
// stored here. broker "ea": the trader's own MT5 terminal running the
// TradeMind Robot EA (free; services/robot/brokers/ea.js). broker "paper":
// simulated money, no broker.
const mongoose = require("mongoose");

const robotAccountSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  broker: { type: String, enum: ["metaapi", "ea", "paper"], required: true },
  // EA bridge: the secret the EA authenticates with (only its owner sees it)
  // and the latest snapshot the EA sent (routes/robotEaRoutes.js).
  eaToken: { type: String, default: undefined, select: false, index: { unique: true, sparse: true } },
  ea: { type: mongoose.Schema.Types.Mixed, default: null },
  platform: { type: String, enum: ["mt4", "mt5"], default: "mt5" },
  login: { type: String, default: "" },
  server: { type: String, default: "" },
  label: { type: String, default: "" },
  brokerAccountId: { type: String, default: null }, // MetaApi account id
  region: { type: String, default: null },
  deployRequestedAt: { type: Date, default: null }, // last time the robot asked MetaApi to start the terminal
  // What the broker says: "demo" or "live" (MetaApi account-information type).
  accountType: { type: String, enum: ["demo", "live", "unknown"], default: "unknown" },
  connection: {
    status: { type: String, enum: ["connecting", "connected", "error"], default: "connecting" },
    message: { type: String, default: "" },
    code: { type: String, default: null }, // MetaApi error code (E_AUTH...) when status is error
    checkedAt: Date,
  },
  info: { balance: Number, equity: Number, currency: String, broker: String, leverage: Number, login: String, server: String, hedging: Boolean, updatedAt: Date },
  symbolMap: { type: Map, of: String, default: {} }, // our symbol -> the broker's name for it

  // Robot settings
  running: { type: Boolean, default: false },
  liveConfirmedAt: { type: Date, default: null }, // the trader confirmed real-money trading
  strategies: { type: [String], default: [] },
  symbols: { type: [String], default: [] },
  allowUntested: { type: Boolean, default: false }, // also trade setups that failed the backtest on that symbol
  riskMode: { type: String, enum: ["percent", "fixed"], default: "percent" },
  riskPercent: { type: Number, default: 1, min: 0.01, max: 10 },
  riskAmount: { type: Number, default: 10, min: 0 },
  maxLot: { type: Number, default: 1, min: 0.01 },
  maxOpenTrades: { type: Number, default: 3, min: 1, max: 50 },
  maxTradesPerSymbol: { type: Number, default: 1, min: 1, max: 10 },
  dailyLossLimitPercent: { type: Number, default: 5, min: 0.5, max: 50 },
  avoidNews: { type: Boolean, default: true },

  // Daily loss limit bookkeeping (UTC day).
  day: { key: String, startEquity: Number, halted: { type: Boolean, default: false } },
  paper: { type: mongoose.Schema.Types.Mixed, default: null }, // brokers/paper.js state
  lastRunAt: Date,
}, { timestamps: true, minimize: false });

robotAccountSchema.index({ user: 1, broker: 1, login: 1, server: 1 }, { unique: true });

module.exports = mongoose.model("RobotAccount", robotAccountSchema);
