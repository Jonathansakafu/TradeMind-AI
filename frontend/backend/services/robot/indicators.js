// Pure indicator library for the auto-trading robot (services/robot/).
// Every function takes candles ({ t ms, open, high, low, close }, oldest
// first) or a number series and returns an array aligned with the input
// (null where the indicator has no value yet). Wilder smoothing for ATR /
// RSI / ADX, the same formulas as services/ruleStrategy.js.

function ema(xs, n) {
  const k = 2 / (n + 1), out = [];
  let e = null;
  for (const x of xs) { e = e == null ? x : e + k * (x - e); out.push(e); }
  return out;
}

function sma(xs, n) {
  const out = [];
  let sum = 0;
  for (let i = 0; i < xs.length; i++) {
    sum += xs[i];
    if (i >= n) sum -= xs[i - n];
    out.push(i >= n - 1 ? sum / n : null);
  }
  return out;
}

function stdev(xs, n) {
  const m = sma(xs, n);
  return xs.map((_, i) => {
    if (m[i] == null) return null;
    let s = 0;
    for (let j = i - n + 1; j <= i; j++) s += (xs[j] - m[i]) ** 2;
    return Math.sqrt(s / n);
  });
}

const trueRange = (bars) => bars.map((b, i) => (i === 0 ? b.high - b.low
  : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close))));

function atr(bars, n = 14) {
  const out = [];
  let a = null;
  for (const tr of trueRange(bars)) { a = a == null ? tr : a + (tr - a) / n; out.push(a); }
  return out;
}

function rsi(closes, n = 14) {
  const out = [null];
  let ag = null, al = null;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1], g = Math.max(d, 0), l = Math.max(-d, 0);
    if (ag == null) { ag = g; al = l; } else { ag += (g - ag) / n; al += (l - al) / n; }
    out.push(al === 0 ? 100 : 100 - 100 / (1 + ag / al));
  }
  return out;
}

function macd(closes, fast = 12, slow = 26, signal = 9) {
  const f = ema(closes, fast), s = ema(closes, slow);
  const line = closes.map((_, i) => f[i] - s[i]);
  const sig = ema(line, signal);
  return { line, signal: sig, hist: line.map((x, i) => x - sig[i]) };
}

// ADX with +DI / -DI.
function adx(bars, n = 14) {
  const plus = [null], minus = [null], out = [null];
  let tr = null, pdm = null, mdm = null, ad = null;
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i], p = bars[i - 1];
    const up = b.high - p.high, dn = p.low - b.low;
    const t = Math.max(b.high - b.low, Math.abs(b.high - p.close), Math.abs(b.low - p.close));
    const pd = up > dn && up > 0 ? up : 0, md = dn > up && dn > 0 ? dn : 0;
    if (tr == null) { tr = t; pdm = pd; mdm = md; } else { tr += (t - tr) / n; pdm += (pd - pdm) / n; mdm += (md - mdm) / n; }
    const pdi = tr ? (100 * pdm) / tr : 0, mdi = tr ? (100 * mdm) / tr : 0;
    const dx = pdi + mdi ? (100 * Math.abs(pdi - mdi)) / (pdi + mdi) : 0;
    ad = ad == null ? dx : ad + (dx - ad) / n;
    plus.push(pdi); minus.push(mdi); out.push(ad);
  }
  return { adx: out, plus, minus };
}

function bollinger(closes, n = 20, k = 2) {
  const mid = sma(closes, n), sd = stdev(closes, n);
  return {
    mid,
    upper: mid.map((m, i) => (m == null ? null : m + k * sd[i])),
    lower: mid.map((m, i) => (m == null ? null : m - k * sd[i])),
    width: mid.map((m, i) => (m == null || !m ? null : (2 * k * sd[i]) / m)),
  };
}

function keltner(bars, n = 20, k = 2) {
  const mid = ema(bars.map((b) => b.close), n), a = atr(bars, n);
  return { mid, upper: mid.map((m, i) => m + k * a[i]), lower: mid.map((m, i) => m - k * a[i]) };
}

// Stochastic %K (smoothed by `smooth`) and %D.
function stochastic(bars, n = 14, smooth = 3, dN = 3) {
  const raw = bars.map((b, i) => {
    if (i < n - 1) return null;
    let hi = -Infinity, lo = Infinity;
    for (let j = i - n + 1; j <= i; j++) { hi = Math.max(hi, bars[j].high); lo = Math.min(lo, bars[j].low); }
    return hi === lo ? 50 : (100 * (b.close - lo)) / (hi - lo);
  });
  const smoothNull = (xs, m) => {
    const out = [];
    for (let i = 0; i < xs.length; i++) {
      const w = xs.slice(Math.max(0, i - m + 1), i + 1);
      out.push(w.length < m || w.some((x) => x == null) ? null : w.reduce((a, x) => a + x, 0) / m);
    }
    return out;
  };
  const k = smoothNull(raw, smooth);
  return { k, d: smoothNull(k, dN) };
}

function cci(bars, n = 20) {
  const tp = bars.map((b) => (b.high + b.low + b.close) / 3);
  const m = sma(tp, n);
  return tp.map((x, i) => {
    if (m[i] == null) return null;
    let md = 0;
    for (let j = i - n + 1; j <= i; j++) md += Math.abs(tp[j] - m[i]);
    md /= n;
    return md ? (x - m[i]) / (0.015 * md) : 0;
  });
}

// Supertrend: dir[i] = 1 (up) / -1 (down).
function supertrend(bars, n = 10, mult = 3) {
  const a = atr(bars, n), dir = [], line = [];
  let upper = null, lower = null, d = 1;
  bars.forEach((b, i) => {
    const hl2 = (b.high + b.low) / 2, bu = hl2 + mult * a[i], bl = hl2 - mult * a[i];
    const pc = i ? bars[i - 1].close : b.close;
    upper = upper == null || bu < upper || pc > upper ? bu : upper;
    lower = lower == null || bl > lower || pc < lower ? bl : lower;
    if (d === 1 && b.close < lower) d = -1;
    else if (d === -1 && b.close > upper) d = 1;
    dir.push(d); line.push(d === 1 ? lower : upper);
  });
  return { dir, line };
}

// Parabolic SAR: dir[i] = 1 (SAR below price) / -1.
function psar(bars, step = 0.02, max = 0.2) {
  const dir = [], sar = [];
  if (!bars.length) return { dir, sar };
  let d = 1, af = step, ep = bars[0].high, s = bars[0].low;
  bars.forEach((b, i) => {
    if (i > 0) {
      s = s + af * (ep - s);
      const p = bars[i - 1], pp = bars[i - 2] || p;
      if (d === 1) {
        s = Math.min(s, p.low, pp.low);
        if (b.low < s) { d = -1; s = ep; ep = b.low; af = step; }
        else if (b.high > ep) { ep = b.high; af = Math.min(af + step, max); }
      } else {
        s = Math.max(s, p.high, pp.high);
        if (b.high > s) { d = 1; s = ep; ep = b.high; af = step; }
        else if (b.low < ep) { ep = b.low; af = Math.min(af + step, max); }
      }
    }
    dir.push(d); sar.push(s);
  });
  return { dir, sar };
}

const midOf = (bars, i, n) => {
  if (i < n - 1) return null;
  let hi = -Infinity, lo = Infinity;
  for (let j = i - n + 1; j <= i; j++) { hi = Math.max(hi, bars[j].high); lo = Math.min(lo, bars[j].low); }
  return (hi + lo) / 2;
};

// Ichimoku: tenkan 9, kijun 26, cloud (senkou A/B) shifted 26 forward --
// cloudTop/cloudBottom[i] is the cloud drawn under candle i.
function ichimoku(bars) {
  const tenkan = bars.map((_, i) => midOf(bars, i, 9));
  const kijun = bars.map((_, i) => midOf(bars, i, 26));
  const spanA = bars.map((_, i) => (tenkan[i] == null || kijun[i] == null ? null : (tenkan[i] + kijun[i]) / 2));
  const spanB = bars.map((_, i) => midOf(bars, i, 52));
  const top = [], bottom = [];
  bars.forEach((_, i) => {
    const a = spanA[i - 26], b = spanB[i - 26];
    top.push(a == null || b == null ? null : Math.max(a, b));
    bottom.push(a == null || b == null ? null : Math.min(a, b));
  });
  return { tenkan, kijun, cloudTop: top, cloudBottom: bottom };
}

// Highest high / lowest low of the `n` candles before i (i itself excluded).
function donchian(bars, n) {
  const hi = [], lo = [];
  for (let i = 0; i < bars.length; i++) {
    if (i < n) { hi.push(null); lo.push(null); continue; }
    let h = -Infinity, l = Infinity;
    for (let j = i - n; j < i; j++) { h = Math.max(h, bars[j].high); l = Math.min(l, bars[j].low); }
    hi.push(h); lo.push(l);
  }
  return { hi, lo };
}

// Swing points (fractals): a high with `k` lower highs on each side.
// lastSwingHigh[i] = the latest swing high confirmed by candle i (it needs
// k candles after it, so it is known only k candles later -- no lookahead).
function swings(bars, k = 2) {
  const lastHigh = [], lastLow = [];
  let sh = null, sl = null;
  for (let i = 0; i < bars.length; i++) {
    const c = i - k;
    if (c >= k) {
      let isH = true, isL = true;
      for (let j = c - k; j <= c + k; j++) {
        if (j === c) continue;
        if (bars[j].high >= bars[c].high) isH = false;
        if (bars[j].low <= bars[c].low) isL = false;
      }
      if (isH) sh = bars[c].high;
      if (isL) sl = bars[c].low;
    }
    lastHigh.push(sh); lastLow.push(sl);
  }
  return { lastHigh, lastLow };
}

module.exports = { ema, sma, stdev, atr, rsi, macd, adx, bollinger, keltner, stochastic, cci, supertrend, psar, ichimoku, donchian, swings, trueRange };
