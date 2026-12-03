const User = require("../models/User");
const { autoGenerate, generateActiveQuickTrade } = require("../controllers/notificationController");
const { runWeeklyLearningForUser, isSharedLearningDue, runSharedLearning } = require("./learningService");
const { extractSkillKnowledgeFromNews } = require("./newsKnowledgeService");
const pipelineStats = require("./pipelineStats");
const signalOutcomes = require("./signalOutcomes");
const morningBrief = require("./morningBrief");
const newsWarnings = require("./newsWarnings");
const newsCountdown = require("./newsCountdown");

// Checked on every cycle (see below) but only actually fires about once a
// week per user -- same self-throttling pattern as autoGenerate's own
// lastAutoGenAt, chosen over a dedicated weekly cron for the same reason:
// piggybacking on this already-frequent, already-reliable cycle proved
// more dependable than GitHub Actions scheduling on this app's free tier.
const LEARNING_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

// Runs signal generation for everyone, plus the per-cycle upkeep below. Shared by
// server.js's own in-process setInterval (works fine whenever the server
// happens to already be awake) and the external cron endpoint (routes/
// cronRoutes.js) that exists specifically because Render's free tier
// suspends the whole process -- including in-process timers -- after
// ~15 minutes with no incoming request, so that setInterval alone can't
// be relied on to fire on schedule while nothing else is hitting the app.
// A full cycle takes minutes (~3.5 min for 8 users, observed live), and it
// can be started by the in-process interval, the external cron endpoint,
// or both at once -- overlapping runs would just double the Groq calls
// and dedup-race each other. Later callers skip while one is in flight.
let running = false;

async function runAutoGenerateForAllUsers() {
  if (running) {
    console.log("⏭ Auto-generate already running — skipping this trigger");
    return { skipped: true, reason: "already_running" };
  }
  running = true;
  try {
    return await runCycle();
  } finally {
    running = false;
  }
}

function isAutoGenerateRunning() {
  return running;
}

async function runCycle() {
  const users = await User.find({}).select("_id lastLearningAt");
  if (users.length === 0) {
    console.log("No users found — skipping auto-generate");
    return { userCount: 0 };
  }
  console.log(`🔔 Auto-generating for ${users.length} user(s)...`);

  // Global, not per-user -- runs once a cycle regardless of user count.
  // No separate throttle needed here: getTradingSkillNews's own 1h cache
  // bounds the real external cost, so calling this every cycle is safe.
  extractSkillKnowledgeFromNews().catch((err) =>
    console.error("News skill-knowledge extraction failed:", err.message)
  );

  // Signals are generated once and sent to every user (see
  // notificationController's broadcast), then each running Quick Trade
  // session gets its own.
  const startedAt = new Date();
  const reasons = {};
  const { count, reason } = await autoGenerate();
  // Error text is truncated so the health report groups identical failures.
  reasons[count > 0 ? "created" : (reason || "unknown").slice(0, 120)] = 1;
  let created = count || 0;
  try {
    created += await generateActiveQuickTrade();
  } catch (err) {
    console.error("Quick trade generation failed:", err.message);
  }

  // Weekly learning over every user's trades together, for the shared signals.
  try {
    if (await isSharedLearningDue()) {
      runSharedLearning().catch((err) => console.error("Shared learning failed:", err.message));
    }
  } catch (err) {
    console.error("Shared learning check failed:", err.message);
  }

  // Each user's own weekly learning (their Ask AI answers).
  for (const user of users) {
    const dueForLearning = !user.lastLearningAt
      || Date.now() - user.lastLearningAt.getTime() > LEARNING_INTERVAL_MS;
    if (dueForLearning) {
      // Saved before the (unawaited) run so an overlapping cycle within
      // the same window doesn't also see this user as due and double-fire.
      user.lastLearningAt = new Date();
      await user.save();
      runWeeklyLearningForUser(user._id).catch((err) =>
        console.error(`Weekly learning failed for user ${user._id}:`, err.message)
      );
    }
  }
  // Auto-trading robot accounts (services/robot/engine.js).
  try {
    await require("./robot/engine").runAll();
  } catch (err) {
    console.error("Robot run failed:", err.message);
  }

  // Trail the stops of open strategy signals (services/ruleStrategy.js)
  // before scoring, so the score uses the stop the trader was told.
  try {
    const moved = await require("./ruleStrategy").updateTrailingStops();
    if (moved) pipelineStats.inc("strategy.stopsTrailed", moved);
  } catch (err) {
    console.error("Trailing stops failed:", err.message);
  }

  // Score earlier signals against real prices (TP or SL first?).
  try {
    const { resolved } = await signalOutcomes.evaluateOpenSignals();
    if (resolved) console.log(`📊 Scored ${resolved} signal(s) against real prices`);
  } catch (err) {
    console.error("Signal outcome tracking failed:", err.message);
  }

  // Post-mortems of signals that hit TP / SL, and once a day the AI's summary.
  try {
    const research = require("./tradeResearch");
    const n = await research.researchResolved();
    if (n) pipelineStats.inc("research.done", n);
    await research.dailySummary();
  } catch (err) {
    console.error("Trade research failed:", err.message);
  }

  // Trades following a signal (and taken signals not yet recorded): close at TP / SL once the signal hit one.
  try {
    const r = await require("./ongoingTrades").settle();
    pipelineStats.inc("trades.autoClosed", r.closed);
    pipelineStats.inc("trades.autoRecorded", r.recorded);
    if (r.closed || r.recorded || r.reminded) console.log(`🔒 Closed ${r.closed} trade(s), recorded ${r.recorded} taken signal(s), ${r.reminded} expiry reminder(s)`);
  } catch (err) {
    console.error("Ongoing trades settle failed:", err.message);
  }

  // Weekday pre-London plan, once a day (no-op outside 04:00-10:00 UTC).
  try {
    await morningBrief.maybeSendMorningBrief();
  } catch (err) {
    console.error("Morning brief failed:", err.message);
  }

  // End-of-day "no gold setup today — still watching" message.
  try {
    const r = await require("./dailyStatus").maybeSendDailyStatus();
    if (r) pipelineStats.inc("status.sent", r.sent);
  } catch (err) {
    console.error("Daily status failed:", err.message);
  }

  // Heads-up 15-45 min before high-impact news for trades users have on.
  try {
    const { sent } = await newsWarnings.sendPreNewsWarnings();
    if (sent) console.log(`⚠️ Sent ${sent} pre-news warning(s)`);
  } catch (err) {
    console.error("Pre-news warnings failed:", err.message);
  }

  // Hourly countdown alerts for upcoming high-impact news (6h before -> release).
  try {
    const { sent, marks } = await newsCountdown.sendCountdowns();
    if (sent) console.log(`⏰ News countdown sent: ${marks.join(", ")}`);
  } catch (err) {
    console.error("News countdown failed:", err.message);
  }

  pipelineStats.inc("cycles.completed");
  pipelineStats.setLastCycle({ startedAt, finishedAt: new Date(), userCount: users.length, created, reasons });
  console.log("✅ Auto-generate complete");
  return { userCount: users.length };
}

module.exports = { runAutoGenerateForAllUsers, isAutoGenerateRunning };
