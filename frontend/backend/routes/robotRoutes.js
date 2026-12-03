const router = require("express").Router();
const c = require("../controllers/robotController");
const { protect } = require("../middleware/authMiddleware");

// Express 5 forwards rejected promises to the error handler; wrap anyway so
// a robot error is a JSON 500 with its message.
const h = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => {
  console.error("Robot API error:", err.message);
  if (!res.headersSent) res.status(500).json({ message: err.message });
});

router.use(protect);
router.get("/catalog", h(c.catalog));
router.get("/accounts", h(c.listAccounts));
router.post("/accounts", h(c.connect));
router.put("/accounts/:id/settings", h(c.updateSettings));
router.post("/accounts/:id/start", h(c.start));
router.post("/accounts/:id/stop", h(c.stop));
router.post("/accounts/:id/close-all", h(c.closeAll));
router.post("/accounts/:id/reconnect", h(c.reconnect));
router.post("/accounts/:id/run", h(c.runNow));
router.delete("/accounts/:id", h(c.remove));
router.get("/accounts/:id/trades", h(c.trades));
router.get("/accounts/:id/events", h(c.events));
router.get("/accounts/:id/ea", h(c.eaSetup));
router.post("/accounts/:id/ea/rotate", h(c.eaSetup));

module.exports = router;
