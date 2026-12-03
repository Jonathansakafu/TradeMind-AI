// An order the robot queued for a trader's own MT5 terminal (EA bridge,
// services/robot/brokers/ea.js). The EA fetches pending commands on each
// check-in, executes them and reports the result. A command is handed out
// once (status "sent"), never twice; an open command not picked up within
// 90 seconds expires (the price it was sized for is stale).
const mongoose = require("mongoose");

const robotCommandSchema = new mongoose.Schema({
  account: { type: mongoose.Schema.Types.ObjectId, ref: "RobotAccount", required: true },
  type: { type: String, enum: ["open", "close"], required: true },
  clientId: { type: String, default: null }, // the RobotTrade's clientId (open) -- also the order comment
  symbol: String,
  dir: Number,
  volume: Number,
  stopLoss: Number,
  takeProfit: Number,
  positionId: String, // close: the position to close
  ticket: String,     // close: its MT5 ticket
  status: { type: String, enum: ["pending", "sent", "done", "failed", "expired"], default: "pending" },
  result: { code: String, message: String, positionId: String, orderId: String },
  sentAt: Date,
  doneAt: Date,
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 14 },
});
robotCommandSchema.index({ account: 1, status: 1, createdAt: 1 });
robotCommandSchema.index({ account: 1, clientId: 1 });

module.exports = mongoose.model("RobotCommand", robotCommandSchema);
