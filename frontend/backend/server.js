require("dotenv").config();
const dns = require("dns");
// Some hosts (observed on Render) have incomplete outbound IPv6 routing --
// Node's fetch tries AAAA records first by default, which then hangs for
// tens of seconds before ever falling back to IPv4. Only affected calls
// using global fetch (e.g. the Gemini SDK); axios-based calls elsewhere
// in this app were unaffected, which is what pointed at DNS ordering
// rather than a broader outbound network problem.
dns.setDefaultResultOrder("ipv4first");

const express = require("express");
const cors = require("cors");
const connectDB = require("./config/db");

const app = express();

connectDB();

const allowedOrigins = (process.env.FRONTEND_URL || "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim());

app.use(cors({
  origin: (origin, callback) => {
    // A missing Origin header (most non-browser HTTP clients, e.g. the
    // MT5 EA, or an external cron ping) was already allowed. A Chrome
    // extension's fetch IS a real browser context though, and Chrome
    // sends a genuine Origin: chrome-extension://<id> header with it --
    // confirmed live, this was silently rejecting every one of the
    // browser extension's backend calls (poll and report alike) with a
    // generic "Failed to fetch" client-side, no error visible server-side
    // at all. Restricting cross-origin browser access only matters for
    // this app's own cookie/JWT-based routes; the extension talks only to
    // token-protected public routes (bot token, cron secret) where Origin
    // was never the real access control to begin with.
    if (!origin || allowedOrigins.includes(origin) || origin.startsWith("chrome-extension://")) {
      return callback(null, true);
    }
    callback(new Error("Not allowed by CORS"));
  },
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
// Trade screenshots now live on Cloudinary (see tradeRoutes.js) with their
// own real, persistent URLs -- this used to serve the local "uploads/"
// folder, but that only ever held aiRoutes.js's own transient book/
// screenshot-analysis uploads, which are read and deleted within the same
// request and never linked to from anywhere, so nothing actually needs
// this route.

app.use("/api/auth", require("./routes/authRoutes"));
app.use("/api/trades", require("./routes/tradeRoutes"));
app.use("/api/ai", require("./routes/aiRoutes"));
app.use("/api/market", require("./routes/marketRoutes"));
app.use("/api/notifications", require("./routes/notificationRoutes"));
app.use("/api/mt5", require("./routes/mt5Routes"));
app.use("/api/mt5", require("./routes/mt5PublicRoutes"));
app.use("/api/sessions", require("./routes/sessionRoutes"));
app.use("/api/quick-trade-bot", require("./routes/quickTradeBotRoutes"));
app.use("/api/cron", require("./routes/cronRoutes"));
app.use("/api/robot", require("./routes/robotRoutes"));
app.use("/api/robot-ea", require("./routes/robotEaRoutes"));
app.use("/api/tradingview", require("./routes/tradingviewRoutes"));
app.use("/api/push", require("./routes/pushRoutes"));

app.get("/api/health", (req, res) =>
  res.json({ status: "ok", app: "TradeMind AI" })
);

// Without this, an error thrown in middleware BEFORE a route's own
// try/catch runs (e.g. multer/CloudinaryStorage failing to upload a file --
// credentials wrong/missing, network issue) fell through to Express's
// default error handler, which returns a generic HTML page, not JSON.
// Every frontend catch block reads err.response?.data?.message and falls
// back to a generic "failed" string when that's missing/not JSON -- which
// is exactly what silently swallowed the real reason a trade with a
// screenshot failed to save (a Cloudinary upload error) behind "Failed to
// save trade" with no way to tell what actually went wrong.
// Express only treats a middleware as an error handler if it declares all
// four arguments, so `next` must stay even though it's unused.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error("Unhandled error:", err);
  res.status(err.status || 500).json({ message: err.message || "Something went wrong" });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, async () => {
  console.log(`🚀 Server running on port ${PORT}`);

  // Subiri MongoDB iwe tayari kwanza
  await new Promise((resolve) => setTimeout(resolve, 3000));

  const { ensureVectorIndex } = require("./scripts/createVectorIndex");
  ensureVectorIndex().catch((err) => console.warn("Vector index setup skipped:", err.message));

  const ragService = require("./services/ragService");
  const { getFullGuideText } = require("./data/userGuide");
  const GUIDE_ID = "000000000000000000000001";
  ragService.indexGuideChunks(GUIDE_ID, getFullGuideText())
    .then((count) => console.log(`📘 User guide indexed (${count} chunks)`))
    .catch((err) => console.warn("Guide indexing skipped:", err.message));

  const { runAutoGenerateForAllUsers } = require("./services/cronJobs");
  const runAutoGenerate = () =>
    runAutoGenerateForAllUsers().catch((err) => console.error("Auto-generate error:", err.message));

  // Anza mara moja baada ya sekunde 30
  setTimeout(runAutoGenerate, 30 * 1000);

  // Kisha kila dakika 15 — shortened from 2h while there's a single user
  // (testing the Quick Trade auto-execute extension). Revisit before this
  // app has multiple users: every-15-min generation for every user
  // multiplies AI (Groq) and market-data (Twelve Data/CoinGecko) API calls
  // accordingly and could hit rate limits or run up costs at real scale.
  //
  // This alone is NOT reliable on Render's free tier: the whole process
  // (this timer included) suspends after ~15 minutes with no incoming
  // HTTP request, so it only actually fires while something else happens
  // to be keeping the server awake. routes/cronRoutes.js's external-
  // triggerable endpoint (see .github/workflows/cron-generate.yml) is
  // what makes generation reliable when nobody's actively using the app --
  // this interval is left in place as a harmless bonus for whenever the
  // server is already awake between those external pings.
  setInterval(runAutoGenerate, 15 * 60 * 1000);

  // Auto-trading robot (services/robot/engine.js): every 2 minutes while
  // the server is awake; each cron cycle runs it too (services/cronJobs.js).
  require("./services/robot/engine").start();
});