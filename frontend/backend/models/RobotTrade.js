// A trade the auto-trading robot placed (services/robot/engine.js).
const mongoose = require("mongoose");

const robotTradeSchema = new mongoose.Schema({
  account: { type: mongoose.Schema.Types.ObjectId, ref: "RobotAccount", required: true, index: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  strategy: { type: String, required: true },
  symbol: { type: String, required: true },      // our name (XAUUSD)
  brokerSymbol: { type: String },                // the broker's (XAUUSDm)
  dir: { type: Number, enum: [1, -1], required: true },
  barTime: { type: Date, required: true },       // the setup candle -- one trade per setup candle
  volume: Number,
  entry: Number,
  stopLoss: Number,
  takeProfit: Number,
  riskAmount: Number,                            // account currency lost if the stop is hit
  detail: String,
  clientId: { type: String, index: true },
  positionId: { type: String, default: null },
  orderId: { type: String, default: null },
  // skipped = a setup a risk rule held back (error says which); failed = the
  // broker rejected the order.
  status: { type: String, enum: ["open", "closed", "failed", "skipped"], required: true, index: true },
  error: String,
  maxHoldHours: Number,
  openedAt: Date,
  closedAt: Date,
  closePrice: Number,
  closeReason: String,
  profit: Number,
  r: Number,                                     // profit / riskAmount
}, { timestamps: true });

robotTradeSchema.index({ account: 1, strategy: 1, symbol: 1, barTime: 1 }, { unique: true });

module.exports = mongoose.model("RobotTrade", robotTradeSchema);
