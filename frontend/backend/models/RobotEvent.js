// The robot's activity log, per account: what it did and why it didn't
// (setup skipped by a risk rule, order rejected, connection lost...).
const mongoose = require("mongoose");

const robotEventSchema = new mongoose.Schema({
  account: { type: mongoose.Schema.Types.ObjectId, ref: "RobotAccount", required: true },
  level: { type: String, enum: ["info", "trade", "warn", "error"], default: "info" },
  message: { type: String, required: true },
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 30 }, // kept 30 days
});
robotEventSchema.index({ account: 1, createdAt: -1 });

module.exports = mongoose.model("RobotEvent", robotEventSchema);
