// Strategy catalog for the auto-trading robot. Every setup is a pure
// function of closed candles: setup(P, i) looks at candle i (just closed)
// and returns { dir: 1 buy / -1 sell, detail } or null. The engine enters
// at the next price, stop = stopAtr x ATR(14) of the strategy's timeframe
// (or the setup's own `risk`), target = targetR x the stop distance, and
// closes the trade after maxHoldHours. The backtest (scripts/robotBacktest.js)
// runs these same functions, so the tested rules are the live rules; its
// results per symbol are in data/robotBacktests.json.
//
// "With the trend" = the 4H trend of services/ruleStrategy.js: 4H EMA50
// above EMA200 and the last closed 4H close above EMA50 = up (mirror down),
// read from the last 4H candle that had closed before candle i started.
const I = require("./indicators");
const rule = require("../ruleStrategy");

const HOUR = 3600e3;
const TF_MS = { "15m": HOUR / 4, "1h": HOUR, "4h": 4 * HOUR };

// Context for one symbol + timeframe: the candles, the 4H and 1H history
// (for the trend and filters), and memoised indicators.
function prepare(bars, { h4, h1 }) {
  const memo = new Map();
  const P = {
    bars, h4, h1,
    closes: bars.map((b) => b.close),
    ind(key, fn) { if (!memo.has(key)) memo.set(key, fn()); return memo.get(key); },
  };
  P.atr = P.ind("atr14", () => I.atr(bars, 14));
  P.trend = rule._internals.trendFnFrom4h(bars, h4);
  return P;
}

const crossUp = (a, b, i) => a[i - 1] != null && b[i - 1] != null && a[i - 1] <= b[i - 1] && a[i] > b[i];
const crossDown = (a, b, i) => a[i - 1] != null && b[i - 1] != null && a[i - 1] >= b[i - 1] && a[i] < b[i];
const crossDir = (a, b, i) => (crossUp(a, b, i) ? 1 : crossDown(a, b, i) ? -1 : 0);
const level = (a, lv, i) => (a[i - 1] != null && a[i - 1] <= lv && a[i] > lv ? 1 : a[i - 1] != null && a[i - 1] >= lv && a[i] < lv ? -1 : 0);
const fx = (n) => (Math.abs(n) >= 100 ? n.toFixed(2) : Math.abs(n) >= 10 ? n.toFixed(3) : n.toFixed(5));
const hourUtc = (t) => new Date(t).getUTCHours() + new Date(t).getUTCMinutes() / 60;
const dayKey = (t) => Math.floor(t / (24 * HOUR));
const body = (b) => Math.abs(b.close - b.open);
const bull = (b) => b.close > b.open;
const bear = (b) => b.close < b.open;
// Only when the 4H trend agrees with dir.
const withTrend = (P, i, dir) => (dir && P.trend(i) === dir ? dir : 0);

// One of the live TradeMind gold rules (services/ruleStrategy.js), run on
// any symbol through its own setupAt -- filters included.
function fromRule(ruleKey) {
  const def = rule.STRATEGIES.XAUUSD.find((s) => s.key === ruleKey);
  return (P, i) => {
    const X = P.ind(`ruleX:${def.tf}`, () => {
      const X = rule._internals.indicators(P.bars);
      if (def.tf === "15m") X.trendFn = P.trend;
      X.ctxFn = rule._internals.contextFrom(P.h4, P.h1);
      return X;
    });
    const st = rule._internals.setupAt(P.bars, X, i, def);
    return st ? { dir: st.dir, risk: st.risk, detail: st.detail } : null;
  };
}

const S = [];
const add = (s) => S.push({ stopAtr: 2, targetR: 2, maxHoldHours: 48, minBars: 300, ...s });

// ---------------- TradeMind's own (live signal) rules ----------------
add({ key: "tm_gold_4h_breakout", group: "TradeMind rules", tf: "4h", label: "4-day breakout (TradeMind)",
  description: "4H close beyond the last 24 4H candles' high/low, with the 4H trend, 1H RSI not stretched. The live gold signal rule.",
  stopAtr: 1.5, setup: fromRule("gold_4h_breakout") });
add({ key: "tm_gold_15m_breakout", group: "TradeMind rules", tf: "15m", label: "1-day breakout, 15m (TradeMind)",
  description: "15m close beyond the last 24 hours' high/low, with the 4H trend and the 4H EMA50 sloping its way. The live gold signal rule.",
  stopAtr: 2.5, setup: fromRule("gold_15m_day_breakout") });
add({ key: "tm_gold_pin_bar", group: "TradeMind rules", tf: "4h", label: "4H pin bar (TradeMind)",
  description: "Hammer in an uptrend / shooting star in a downtrend, within 3 ATR of the 4H EMA50. The live gold signal rule.",
  stopAtr: 2.5, setup: fromRule("gold_4h_pin_bar") });
add({ key: "tm_rsi2_pullback", group: "TradeMind rules", tf: "1h", label: "RSI(2) trend pullback (TradeMind)",
  description: "1H RSI(2) under 10 in an uptrend (over 90 in a downtrend), 07-17 UTC, on the trend side of the 1H EMA200. Switched off for gold signals in Dec 2026.",
  stopAtr: 2.5, minBars: 1200, setup: fromRule("gold_trend_pullback") });

// ---------------- Trend following ----------------
add({ key: "ema_9_21_cross", group: "Trend following", tf: "1h", label: "EMA 9/21 crossover",
  description: "EMA9 crosses EMA21, in the 4H trend's direction.",
  setup: (P, i) => {
    const a = P.ind("ema9", () => I.ema(P.closes, 9)), b = P.ind("ema21", () => I.ema(P.closes, 21));
    const d = withTrend(P, i, crossDir(a, b, i));
    return d ? { dir: d, detail: `EMA9 crossed ${d === 1 ? "above" : "below"} EMA21` } : null;
  } });
add({ key: "ema_50_200_cross", group: "Trend following", tf: "4h", label: "Golden / death cross (EMA 50/200)",
  description: "4H EMA50 crosses EMA200: golden cross buy, death cross sell.", stopAtr: 3, maxHoldHours: 168,
  setup: (P, i) => {
    const a = P.ind("ema50", () => I.ema(P.closes, 50)), b = P.ind("ema200", () => I.ema(P.closes, 200));
    const d = i > 200 ? crossDir(a, b, i) : 0;
    return d ? { dir: d, detail: d === 1 ? "golden cross" : "death cross" } : null;
  } });
add({ key: "macd_signal_cross", group: "Trend following", tf: "1h", label: "MACD signal-line cross",
  description: "MACD(12,26,9) crosses its signal line on the trend side of zero, with the 4H trend.",
  setup: (P, i) => {
    const m = P.ind("macd", () => I.macd(P.closes));
    let d = crossDir(m.line, m.signal, i);
    if (d && m.line[i] * d <= 0) d = 0;
    d = withTrend(P, i, d);
    return d ? { dir: d, detail: `MACD crossed ${d === 1 ? "above" : "below"} its signal line` } : null;
  } });
add({ key: "macd_zero_cross", group: "Trend following", tf: "4h", label: "MACD zero-line cross",
  description: "4H MACD line crosses zero.", stopAtr: 2.5, maxHoldHours: 96,
  setup: (P, i) => {
    const m = P.ind("macd", () => I.macd(P.closes));
    const d = level(m.line, 0, i);
    return d ? { dir: d, detail: `MACD crossed ${d === 1 ? "above" : "below"} zero` } : null;
  } });
add({ key: "adx_di_cross", group: "Trend following", tf: "1h", label: "ADX / DI cross",
  description: "+DI crosses -DI (or back) while ADX(14) is above 25 -- a strong trend starting.",
  setup: (P, i) => {
    const a = P.ind("adx", () => I.adx(P.bars));
    const d = a.adx[i] > 25 ? crossDir(a.plus, a.minus, i) : 0;
    return d ? { dir: d, detail: `${d === 1 ? "+DI" : "-DI"} on top, ADX ${a.adx[i].toFixed(0)}` } : null;
  } });
add({ key: "supertrend_flip", group: "Trend following", tf: "1h", label: "Supertrend flip",
  description: "Supertrend(10, 3) flips, in the 4H trend's direction.",
  setup: (P, i) => {
    const st = P.ind("st", () => I.supertrend(P.bars));
    const d = withTrend(P, i, st.dir[i] !== st.dir[i - 1] ? st.dir[i] : 0);
    return d ? { dir: d, detail: `Supertrend turned ${d === 1 ? "up" : "down"}` } : null;
  } });
add({ key: "psar_flip", group: "Trend following", tf: "1h", label: "Parabolic SAR flip",
  description: "Parabolic SAR (0.02 / 0.2) flips sides, in the 4H trend's direction.",
  setup: (P, i) => {
    const s = P.ind("psar", () => I.psar(P.bars));
    const d = withTrend(P, i, s.dir[i] !== s.dir[i - 1] ? s.dir[i] : 0);
    return d ? { dir: d, detail: `SAR flipped ${d === 1 ? "below" : "above"} price` } : null;
  } });
add({ key: "ichimoku_tk_cross", group: "Trend following", tf: "4h", label: "Ichimoku TK cross",
  description: "Tenkan crosses Kijun with price outside the cloud on the same side.", stopAtr: 2.5, maxHoldHours: 96,
  setup: (P, i) => {
    const k = P.ind("ichi", () => I.ichimoku(P.bars));
    let d = crossDir(k.tenkan, k.kijun, i);
    const c = P.bars[i].close;
    if (d === 1 && !(k.cloudTop[i] != null && c > k.cloudTop[i])) d = 0;
    if (d === -1 && !(k.cloudBottom[i] != null && c < k.cloudBottom[i])) d = 0;
    return d ? { dir: d, detail: `TK cross ${d === 1 ? "above" : "below"} the cloud` } : null;
  } });
add({ key: "ema20_pullback", group: "Trend following", tf: "1h", label: "EMA20 pullback",
  description: "In the 4H trend, a candle dips to the 1H EMA20 and closes back on the trend side.",
  setup: (P, i) => {
    const e = P.ind("ema20", () => I.ema(P.closes, 20)), b = P.bars[i], t = P.trend(i);
    const d = t === 1 && b.low <= e[i] && b.close > e[i] && P.bars[i - 1].close > e[i - 1] ? 1
      : t === -1 && b.high >= e[i] && b.close < e[i] && P.bars[i - 1].close < e[i - 1] ? -1 : 0;
    return d ? { dir: d, detail: `bounced off the EMA20 (${fx(e[i])})` } : null;
  } });
add({ key: "stoch_trend_pullback", group: "Trend following", tf: "1h", label: "Stochastic pullback in trend",
  description: "In the 4H trend, Stochastic(14,3,3) %K crosses %D from oversold (under 20) for a buy / overbought (over 80) for a sell.",
  setup: (P, i) => {
    const s = P.ind("stoch", () => I.stochastic(P.bars)), x = crossDir(s.k, s.d, i);
    const d = withTrend(P, i, x === 1 && s.k[i - 1] < 20 ? 1 : x === -1 && s.k[i - 1] > 80 ? -1 : 0);
    return d ? { dir: d, detail: `Stochastic turned from ${d === 1 ? "oversold" : "overbought"}` } : null;
  } });

// ---------------- Breakouts ----------------
add({ key: "donchian_20", group: "Breakouts", tf: "1h", label: "Donchian 20 breakout (Turtle)",
  description: "1H close beyond the previous 20 candles' high/low, with the 4H trend.",
  setup: (P, i) => {
    const dc = P.ind("dc20", () => I.donchian(P.bars, 20)), b = P.bars[i], p = P.bars[i - 1];
    const d = withTrend(P, i, b.close > dc.hi[i] && p.close <= dc.hi[i - 1] ? 1 : b.close < dc.lo[i] && p.close >= dc.lo[i - 1] ? -1 : 0);
    return d ? { dir: d, detail: `closed ${d === 1 ? "above" : "below"} the 20-candle ${d === 1 ? "high" : "low"}` } : null;
  } });
add({ key: "london_breakout", group: "Breakouts", tf: "15m", label: "London breakout (Asian range)",
  description: "First 15m close beyond the 00:00-07:00 UTC (Asian session) range between 07:00 and 10:00 UTC. One trade a day.", maxHoldHours: 24,
  setup: (P, i) => asianRangeBreak(P, i, [0, 7], [7, 10], "Asian range") });
add({ key: "ny_opening_range", group: "Breakouts", tf: "15m", label: "New York opening-range breakout",
  description: "First 15m close beyond the 13:30-14:30 UTC range between 14:30 and 17:00 UTC. One trade a day.", maxHoldHours: 24,
  setup: (P, i) => asianRangeBreak(P, i, [13.5, 14.5], [14.5, 17], "New York opening range") });
add({ key: "bollinger_squeeze", group: "Breakouts", tf: "1h", label: "Bollinger squeeze breakout",
  description: "Bollinger Band width at its lowest 10% of the last 120 candles, then a close outside the bands.",
  setup: (P, i) => {
    const bb = P.ind("bb", () => I.bollinger(P.closes)), c = P.closes[i];
    if (i < 140 || bb.width[i - 1] == null) return null;
    const w = bb.width.slice(i - 120, i).filter((x) => x != null).sort((a, b) => a - b);
    if (bb.width[i - 1] > w[Math.floor(w.length * 0.1)]) return null;
    const d = c > bb.upper[i] ? 1 : c < bb.lower[i] ? -1 : 0;
    return d ? { dir: d, detail: `broke ${d === 1 ? "above" : "below"} tight Bollinger Bands` } : null;
  } });
add({ key: "inside_bar_breakout", group: "Breakouts", tf: "4h", label: "Inside bar breakout",
  description: "4H inside bar, then a close beyond the mother candle's range, with the 4H trend.", stopAtr: 2.5,
  setup: (P, i) => {
    if (i < 3) return null;
    const m = P.bars[i - 2], ib = P.bars[i - 1], b = P.bars[i];
    if (!(ib.high <= m.high && ib.low >= m.low)) return null;
    const d = withTrend(P, i, b.close > m.high ? 1 : b.close < m.low ? -1 : 0);
    return d ? { dir: d, detail: `broke the inside bar's mother ${d === 1 ? "high" : "low"} ${fx(d === 1 ? m.high : m.low)}` } : null;
  } });
add({ key: "keltner_breakout", group: "Breakouts", tf: "1h", label: "Keltner channel breakout",
  description: "1H close outside the Keltner channel (EMA20 +/- 2 ATR), with the 4H trend.",
  setup: (P, i) => {
    const k = P.ind("kc", () => I.keltner(P.bars)), c = P.closes[i], pc = P.closes[i - 1];
    const d = withTrend(P, i, c > k.upper[i] && pc <= k.upper[i - 1] ? 1 : c < k.lower[i] && pc >= k.lower[i - 1] ? -1 : 0);
    return d ? { dir: d, detail: `closed outside the Keltner channel` } : null;
  } });
add({ key: "prev_day_breakout", group: "Breakouts", tf: "1h", label: "Previous day high/low breakout",
  description: "First 1H close of the day beyond yesterday's high/low, with the 4H trend.",
  setup: (P, i) => {
    const pd = P.ind("pd", () => prevDay(P.bars)), b = P.bars[i];
    if (!pd[i]) return null;
    let d = b.close > pd[i].high ? 1 : b.close < pd[i].low ? -1 : 0;
    // only the first close beyond it today
    for (let j = i - 1; d && j >= 0 && dayKey(P.bars[j].t) === dayKey(b.t); j--) {
      if ((d === 1 && P.bars[j].close > pd[i].high) || (d === -1 && P.bars[j].close < pd[i].low)) d = 0;
    }
    d = withTrend(P, i, d);
    return d ? { dir: d, detail: `closed ${d === 1 ? "above yesterday's high" : "below yesterday's low"} ${fx(d === 1 ? pd[i].high : pd[i].low)}` } : null;
  } });

// ---------------- Mean reversion (against the move) ----------------
add({ key: "rsi_30_70", group: "Mean reversion", tf: "1h", label: "RSI 30/70 reversal",
  description: "RSI(14) climbs back above 30 (buy) or falls back below 70 (sell).", targetR: 1.5, maxHoldHours: 24,
  setup: (P, i) => {
    const r = P.ind("rsi14", () => I.rsi(P.closes, 14));
    const d = level(r, 30, i) === 1 ? 1 : level(r, 70, i) === -1 ? -1 : 0;
    return d ? { dir: d, detail: `RSI(14) back ${d === 1 ? "above 30" : "below 70"}` } : null;
  } });
add({ key: "bollinger_reversal", group: "Mean reversion", tf: "1h", label: "Bollinger band reversal",
  description: "After a close outside the Bollinger Bands (20, 2), a close back inside.", targetR: 1.5, maxHoldHours: 24,
  setup: (P, i) => {
    const bb = P.ind("bb", () => I.bollinger(P.closes)), c = P.closes, j = i - 1;
    if (bb.lower[j] == null) return null;
    const d = c[j] < bb.lower[j] && c[i] > bb.lower[i] ? 1 : c[j] > bb.upper[j] && c[i] < bb.upper[i] ? -1 : 0;
    return d ? { dir: d, detail: `closed back inside the ${d === 1 ? "lower" : "upper"} band` } : null;
  } });
add({ key: "cci_reversal", group: "Mean reversion", tf: "1h", label: "CCI +/-100 reversal",
  description: "CCI(20) crosses back above -100 (buy) or below +100 (sell).", targetR: 1.5, maxHoldHours: 24,
  setup: (P, i) => {
    const c = P.ind("cci", () => I.cci(P.bars));
    const d = level(c, -100, i) === 1 ? 1 : level(c, 100, i) === -1 ? -1 : 0;
    return d ? { dir: d, detail: `CCI back ${d === 1 ? "above -100" : "below +100"}` } : null;
  } });
add({ key: "stoch_reversal", group: "Mean reversion", tf: "1h", label: "Stochastic overbought/oversold",
  description: "Stochastic(14,3,3) %K crosses %D under 20 (buy) or over 80 (sell), no trend filter.", targetR: 1.5, maxHoldHours: 24,
  setup: (P, i) => {
    const s = P.ind("stoch", () => I.stochastic(P.bars)), x = crossDir(s.k, s.d, i);
    const d = x === 1 && s.k[i - 1] < 20 ? 1 : x === -1 && s.k[i - 1] > 80 ? -1 : 0;
    return d ? { dir: d, detail: `Stochastic crossed in the ${d === 1 ? "oversold" : "overbought"} zone` } : null;
  } });

// ---------------- Price action ----------------
add({ key: "engulfing_1h", group: "Price action", tf: "1h", label: "Engulfing candle (1H)",
  description: "A 1H candle whose body engulfs the previous opposite candle's body, with the 4H trend.",
  setup: (P, i) => engulf(P, i) });
add({ key: "engulfing_4h", group: "Price action", tf: "4h", label: "Engulfing candle (4H)",
  description: "A 4H candle whose body engulfs the previous opposite candle's body, with the 4H trend.", stopAtr: 2.5,
  setup: (P, i) => engulf(P, i) });
add({ key: "morning_evening_star", group: "Price action", tf: "4h", label: "Morning / evening star",
  description: "Three 4H candles: a strong candle, a small one, then a strong opposite candle closing past the first's midpoint.", stopAtr: 2.5,
  setup: (P, i) => {
    if (i < 3) return null;
    const a = P.bars[i - 2], b = P.bars[i - 1], c = P.bars[i], A = P.atr[i];
    const small = body(b) < 0.3 * A, big = (x) => body(x) > 0.6 * A, mid = (a.open + a.close) / 2;
    const d = bear(a) && big(a) && small && bull(c) && big(c) && c.close > mid ? 1
      : bull(a) && big(a) && small && bear(c) && big(c) && c.close < mid ? -1 : 0;
    return d ? { dir: d, detail: d === 1 ? "morning star" : "evening star" } : null;
  } });
add({ key: "three_soldiers_crows", group: "Price action", tf: "1h", label: "Three white soldiers / black crows",
  description: "Three strong 1H candles in a row the same way, each closing near its extreme, with the 4H trend.",
  setup: (P, i) => {
    if (i < 4) return null;
    const c = [P.bars[i - 2], P.bars[i - 1], P.bars[i]], A = P.atr[i];
    const strong = (x, up) => (up ? bull(x) : bear(x)) && body(x) > 0.5 * A && body(x) > 0.6 * (x.high - x.low);
    const d = withTrend(P, i, c.every((x) => strong(x, true)) && c[2].close > c[1].close && c[1].close > c[0].close ? 1
      : c.every((x) => strong(x, false)) && c[2].close < c[1].close && c[1].close < c[0].close ? -1 : 0);
    return d ? { dir: d, detail: d === 1 ? "three white soldiers" : "three black crows" } : null;
  } });
add({ key: "pin_bar_1h", group: "Price action", tf: "1h", label: "Pin bar (1H)",
  description: "1H hammer in an uptrend / shooting star in a downtrend (wick at least 2/3 of the range, body at most 1/3).",
  setup: (P, i) => {
    const b = P.bars[i], r = b.high - b.low;
    if (r <= 0 || r < 0.8 * P.atr[i]) return null;
    const d = withTrend(P, i, Math.min(b.open, b.close) - b.low >= (2 / 3) * r && body(b) <= r / 3 ? 1
      : b.high - Math.max(b.open, b.close) >= (2 / 3) * r && body(b) <= r / 3 ? -1 : 0);
    return d ? { dir: d, detail: d === 1 ? "hammer" : "shooting star" } : null;
  } });

// ---------------- Smart money concepts ----------------
add({ key: "fair_value_gap", group: "Smart money (SMC)", tf: "1h", label: "Fair value gap retest",
  description: "With the 4H trend, price returns into a 1H fair value gap (3-candle imbalance) from the last 24 candles and closes beyond it.",
  setup: (P, i) => {
    const t = P.trend(i);
    if (!t || i < 30) return null;
    const b = P.bars[i];
    for (let j = i - 2; j >= i - 24; j--) {
      const a = P.bars[j - 1], c = P.bars[j + 1];
      if (t === 1 && c.low > a.high) { // bullish gap a.high..c.low
        if (b.low <= c.low && b.low >= a.high - 0.1 * P.atr[i] && b.close > c.low && !touchedBetween(P, j + 2, i - 1, a.high, c.low)) return { dir: 1, detail: `retested the gap ${fx(a.high)}-${fx(c.low)}` };
      }
      if (t === -1 && c.high < a.low) { // bearish gap c.high..a.low
        if (b.high >= c.high && b.high <= a.low + 0.1 * P.atr[i] && b.close < c.high && !touchedBetween(P, j + 2, i - 1, c.high, a.low)) return { dir: -1, detail: `retested the gap ${fx(c.high)}-${fx(a.low)}` };
      }
    }
    return null;
  } });
add({ key: "order_block", group: "Smart money (SMC)", tf: "1h", label: "Order block retest",
  description: "With the 4H trend, the last opposite candle before a move that broke the 20-candle high/low; enter when price comes back into it and closes out of it (within 48 candles).",
  setup: (P, i) => {
    const t = P.trend(i);
    if (!t || i < 80) return null;
    const ob = P.ind("ob", () => orderBlocks(P.bars));
    const z = ob[i - 1]?.[t === 1 ? "bull" : "bear"];
    if (!z || i - z.at > 48) return null;
    const b = P.bars[i];
    if (t === 1 && b.low <= z.high && b.low >= z.low && b.close > z.high) return { dir: 1, detail: `bounced from the order block ${fx(z.low)}-${fx(z.high)}` };
    if (t === -1 && b.high >= z.low && b.high <= z.high && b.close < z.low) return { dir: -1, detail: `rejected the order block ${fx(z.low)}-${fx(z.high)}` };
    return null;
  } });
add({ key: "break_of_structure", group: "Smart money (SMC)", tf: "1h", label: "Break of structure (BOS)",
  description: "1H close beyond the last swing high/low (5-candle fractal), with the 4H trend.",
  setup: (P, i) => {
    const sw = P.ind("sw", () => I.swings(P.bars, 2)), c = P.closes[i], pc = P.closes[i - 1];
    const hi = sw.lastHigh[i - 1], lo = sw.lastLow[i - 1];
    const d = withTrend(P, i, hi != null && c > hi && pc <= hi ? 1 : lo != null && c < lo && pc >= lo ? -1 : 0);
    return d ? { dir: d, detail: `broke the swing ${d === 1 ? "high" : "low"} ${fx(d === 1 ? hi : lo)}` } : null;
  } });
add({ key: "liquidity_sweep", group: "Smart money (SMC)", tf: "1h", label: "Liquidity sweep (stop hunt)",
  description: "A 1H candle runs past yesterday's low (high) and closes back inside -- the stops were taken, then rejected.", targetR: 1.5,
  setup: (P, i) => {
    const pd = P.ind("pd", () => prevDay(P.bars)), b = P.bars[i];
    if (!pd[i]) return null;
    const d = b.low < pd[i].low && b.close > pd[i].low ? 1 : b.high > pd[i].high && b.close < pd[i].high ? -1 : 0;
    return d ? { dir: d, detail: `swept yesterday's ${d === 1 ? "low" : "high"} ${fx(d === 1 ? pd[i].low : pd[i].high)}` } : null;
  } });
add({ key: "supply_demand_zone", group: "Smart money (SMC)", tf: "4h", label: "Supply / demand zone",
  description: "A 4H base (1-3 small candles) followed by a strong move away; enter on the first return to the base, with the trend.", stopAtr: 2.5,
  setup: (P, i) => {
    const t = P.trend(i);
    if (!t || i < 60) return null;
    const b = P.bars[i], A = P.atr[i];
    for (let j = i - 3; j >= i - 30; j--) {
      const leg = P.bars[j + 1], base = P.bars[j];
      if (body(base) > 0.5 * A || body(leg) < 1.5 * A) continue;
      if (t === 1 && bull(leg) && b.low <= base.high && b.low >= base.low && b.close > base.high && !touchedBetween(P, j + 2, i - 1, base.low, base.high)) return { dir: 1, detail: `returned to the demand zone ${fx(base.low)}-${fx(base.high)}` };
      if (t === -1 && bear(leg) && b.high >= base.low && b.high <= base.high && b.close < base.low && !touchedBetween(P, j + 2, i - 1, base.low, base.high)) return { dir: -1, detail: `returned to the supply zone ${fx(base.low)}-${fx(base.high)}` };
    }
    return null;
  } });

// ---------------- helpers ----------------
// Range of [from, to) UTC hours of the candle's day, broken in the
// [w0, w1) window; the first close beyond it only.
function asianRangeBreak(P, i, [r0, r1], [w0, w1], name) {
  const b = P.bars[i], h = hourUtc(b.t + TF_MS["15m"]);
  if (h <= w0 || h > w1) return null;
  const day = dayKey(b.t);
  let hi = -Infinity, lo = Infinity, n = 0, j = i;
  const inDay = [];
  while (j >= 0 && dayKey(P.bars[j].t) === day) { inDay.push(j); j--; }
  for (const k of inDay) { const hk = hourUtc(P.bars[k].t); if (hk >= r0 && hk < r1) { hi = Math.max(hi, P.bars[k].high); lo = Math.min(lo, P.bars[k].low); n++; } }
  if (n < 2) return null;
  for (const k of inDay) { // an earlier break today -> already traded
    if (k === i) continue;
    const hk = hourUtc(P.bars[k].t + TF_MS["15m"]);
    if (hk > w0 && (P.bars[k].close > hi || P.bars[k].close < lo)) return null;
  }
  const d = b.close > hi ? 1 : b.close < lo ? -1 : 0;
  return d ? { dir: d, detail: `broke ${d === 1 ? "above" : "below"} the ${name} ${fx(d === 1 ? hi : lo)}` } : null;
}

// Yesterday's (previous UTC day with candles) high/low for every candle.
function prevDay(bars) {
  const out = [];
  let curDay = null, cur = null, prev = null;
  for (const b of bars) {
    const d = dayKey(b.t);
    if (d !== curDay) { if (cur) prev = cur; cur = { high: b.high, low: b.low }; curDay = d; }
    else { cur.high = Math.max(cur.high, b.high); cur.low = Math.min(cur.low, b.low); }
    out.push(prev);
  }
  return out;
}

function engulf(P, i) {
  const p = P.bars[i - 1], b = P.bars[i];
  if (body(b) < 0.5 * P.atr[i]) return null;
  const d = withTrend(P, i, bear(p) && bull(b) && b.close >= p.open && b.open <= p.close ? 1
    : bull(p) && bear(b) && b.close <= p.open && b.open >= p.close ? -1 : 0);
  return d ? { dir: d, detail: d === 1 ? "bullish engulfing" : "bearish engulfing" } : null;
}

// Did any candle in [from, to] trade into [lo, hi]?
function touchedBetween(P, from, to, lo, hi) {
  for (let k = from; k <= to; k++) if (P.bars[k].low <= hi && P.bars[k].high >= lo) return true;
  return false;
}

// Latest bullish / bearish order block known at each candle.
function orderBlocks(bars) {
  const dc = I.donchian(bars, 20), out = [];
  let bullZ = null, bearZ = null;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    if (dc.hi[i] != null && b.close > dc.hi[i]) {
      for (let j = i - 1; j >= Math.max(0, i - 10); j--) if (bear(bars[j])) { bullZ = { low: bars[j].low, high: Math.max(bars[j].open, bars[j].close), at: i }; break; }
    }
    if (dc.lo[i] != null && b.close < dc.lo[i]) {
      for (let j = i - 1; j >= Math.max(0, i - 10); j--) if (bull(bars[j])) { bearZ = { low: Math.min(bars[j].open, bars[j].close), high: bars[j].high, at: i }; break; }
    }
    out.push({ bull: bullZ, bear: bearZ });
  }
  return out;
}

const STRATEGIES = S;
const byKey = (k) => S.find((s) => s.key === k);

// The setup on candle i with its prices: { dir, risk, detail } where risk
// is the stop distance -- or null.
function signalAt(s, P, i) {
  if (i < s.minBars || i < 2) return null;
  const st = s.setup(P, i);
  if (!st) return null;
  const risk = st.risk ?? s.stopAtr * P.atr[i];
  if (!(risk > 0)) return null;
  return { dir: st.dir, risk, atr: P.atr[i], detail: st.detail };
}

// The catalog as the app shows it (no functions).
const describe = () => S.map(({ key, group, tf, label, description, stopAtr, targetR, maxHoldHours }) => ({ key, group, tf, label, description, stopAtr, targetR, maxHoldHours }));

module.exports = { STRATEGIES, byKey, prepare, signalAt, describe, TF_MS };
