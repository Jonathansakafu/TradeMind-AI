const router = require("express").Router();
const MT5Signal = require("../models/MT5Signal");
const mongoose = require("mongoose");
const User = require("../models/User");
const { reportClosedTrade } = require("../controllers/mt5Controller");

// The EA's identity: userId plus the user's EA key (User.eaKey). Until a
// user has a key (they haven't opened the MT5 page since 2026-12-03), the
// user id alone still works so their installed EA keeps running.
async function eaUser(userId, key) {
  if (!userId || !mongoose.Types.ObjectId.isValid(String(userId))) return null;
  const user = await User.findById(userId).select("+eaKey");
  if (!user) return null;
  if (user.eaKey && user.eaKey !== key) return null;
  return user;
}

// MT5 EA inapata signals zinazongoja — bila JWT auth
router.get("/pending", async (req, res) => {
  try {
    // Fixed 2026-12-03: without a userId this listed every user's pending
    // signals (with their tokens).
    const { userId, key } = req.query;
    const user = await eaUser(userId, key);
    if (!user) return res.status(401).json({ message: "Unknown user or wrong EA key -- download the EA again from the MT5 page" });
    const filter = {
      user: user._id,
      status: "sent",
      createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
    };

    const signals = await MT5Signal.find(filter)
      .sort({ createdAt: -1 })
      .limit(10);

    res.json(signals);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// MT5 EA inarudisha status baada ya kuexecute
router.post("/executed", async (req, res) => {
  try {
    const { signalId, token, status, mt5Response } = req.body;

    const signal = await MT5Signal.findById(signalId);
    if (!signal) return res.status(404).json({ message: "Signal not found" });
    if (signal.token !== token) return res.status(401).json({ message: "Invalid token" });

    await MT5Signal.findByIdAndUpdate(signalId, {
      status: status || "executed",
      mt5Response,
      executedAt: new Date(),
    });

    res.json({ success: true, message: "Signal status updated" });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// MT5 EA inaripoti closed positions zote -- si tu zile zilizotumwa na
// TradeMind (angalia mt5Controller.reportClosedTrade)
router.post("/report-trade", async (req, res, next) => {
  const user = await eaUser(req.body?.userId, req.body?.key).catch(() => null);
  if (!user) return res.status(401).json({ message: "Unknown user or wrong EA key -- download the EA again from the MT5 page" });
  next();
}, reportClosedTrade);

module.exports = router;