// Simulated ("paper") broker: same interface as brokers/metaApi.js, no real
// account. Fills at the live price plus half the symbol's typical spread,
// and stops / targets are checked against 15m candles every robot run
// (stop first when one candle touches both, as in the backtest). The state
// lives on the RobotAccount document (account.paper) and is saved by the
// engine. Profit in USD: 1 lot = 100,000 units of forex, 100 oz of gold.
const { bySymbol } = require("../symbols");

const CONTRACT = { XAUUSD: 100 };
const contractOf = (symbol) => CONTRACT[symbol] || 100000;

// USD value of a price move of `move` on `volume` lots of symbol at price px.
function usdValue(symbol, move, volume, px) {
  const v = move * contractOf(symbol) * volume;
  return symbol.startsWith("USD") ? v / px : v; // USDJPY/USDCAD/USDCHF: profit is in the quote currency
}

function create(balance = 10000) {
  return { balance, currency: "USD", nextId: 1, positions: [], closed: [] };
}

// livePrice(symbol) -> mid price; candles(symbol) -> closed 15m candles;
// now() -> the robot run's time.
function makePaperBroker({ livePrice, candles, now = Date.now }) {
  const st = (acc) => (acc.paper ||= create());
  const halfSpread = (symbol) => (bySymbol(symbol)?.spread || 0) / 2;

  async function price(acc, symbol) {
    const mid = await livePrice(symbol);
    if (!mid) throw new Error(`no live price for ${symbol}`);
    const h = halfSpread(symbol), tick = symbol === "XAUUSD" ? 0.01 : symbol.endsWith("JPY") ? 0.001 : 0.00001;
    const tv = usdValue(symbol, tick, 1, mid);
    return { bid: mid - h, ask: mid + h, lossTickValue: tv, profitTickValue: tv, time: new Date().toISOString() };
  }

  async function symbolSpec(acc, symbol) {
    const tick = symbol === "XAUUSD" ? 0.01 : symbol.endsWith("JPY") ? 0.001 : 0.00001;
    return { tickSize: tick, minVolume: 0.01, maxVolume: 100, volumeStep: 0.01, contractSize: contractOf(symbol), digits: Math.round(-Math.log10(tick)) };
  }

  async function accountInfo(acc) {
    const s = st(acc);
    const floating = s.positions.reduce((a, p) => a + (p.profit || 0), 0);
    return { balance: s.balance, equity: s.balance + floating, currency: s.currency, broker: "TradeMind paper trading", server: "Simulated", leverage: 100, tradeAllowed: true, type: "demo", name: "Paper account" };
  }

  async function openMarket(acc, { symbol, dir, volume, stopLoss, takeProfit, comment, clientId }) {
    const s = st(acc), p = await price(acc, symbol);
    const entry = dir === 1 ? p.ask : p.bid;
    if ((stopLoss - entry) * dir >= 0 || (takeProfit && (takeProfit - entry) * dir <= 0)) {
      return { ok: false, code: "TRADE_RETCODE_INVALID_STOPS", message: "Invalid stops" };
    }
    const id = String(s.nextId++);
    s.positions.push({ id, symbol, dir, volume, openPrice: entry, stopLoss, takeProfit, comment, clientId, time: new Date(now()).toISOString(), checkedTo: now(), profit: 0 });
    return { ok: true, code: "TRADE_RETCODE_DONE", message: "Filled (paper)", orderId: id, positionId: id };
  }

  function closeAt(s, pos, px, at, reason) {
    const profit = usdValue(pos.symbol, (px - pos.openPrice) * pos.dir, pos.volume, px);
    s.balance = Math.round((s.balance + profit) * 100) / 100;
    s.positions = s.positions.filter((x) => x.id !== pos.id);
    s.closed.push({ id: pos.id, profit: Math.round(profit * 100) / 100, closePrice: px, closedAt: new Date(at).toISOString(), reason });
    s.closed = s.closed.slice(-300);
  }

  async function closePosition(acc, positionId) {
    const s = st(acc), pos = s.positions.find((x) => x.id === String(positionId));
    if (!pos) return { ok: false, code: "TRADE_RETCODE_POSITION_CLOSED", message: "Position not found" };
    const p = await price(acc, pos.symbol);
    closeAt(s, pos, pos.dir === 1 ? p.bid : p.ask, now(), "closed");
    return { ok: true, code: "TRADE_RETCODE_DONE", message: "Closed (paper)" };
  }

  // Check stops / targets on the 15m candles that started after the last
  // check (never a candle that began before the entry -- its high/low may
  // be from before the trade), then against the live price, and mark the
  // open positions to it. Called once per robot run.
  async function tick(acc) {
    const s = st(acc);
    for (const pos of [...s.positions]) {
      const bars = (await candles(pos.symbol).catch(() => [])).filter((b) => b.t >= pos.checkedTo && b.t + 15 * 60e3 <= now());
      let done = false;
      for (const b of bars) {
        const h = halfSpread(pos.symbol);
        // Bid candles: a buy exits on the bid, a sell on the ask (bid + spread).
        const lo = pos.dir === 1 ? b.low : b.low + 2 * h, hi = pos.dir === 1 ? b.high : b.high + 2 * h;
        if (pos.dir === 1 ? lo <= pos.stopLoss : hi >= pos.stopLoss) { closeAt(s, pos, pos.stopLoss, b.t + 15 * 60e3, "stop loss"); done = true; break; }
        if (pos.takeProfit && (pos.dir === 1 ? hi >= pos.takeProfit : lo <= pos.takeProfit)) { closeAt(s, pos, pos.takeProfit, b.t + 15 * 60e3, "take profit"); done = true; break; }
        pos.checkedTo = b.t + 15 * 60e3;
      }
      if (done) continue;
      const mid = await livePrice(pos.symbol).catch(() => null);
      if (mid) {
        const exit = mid - pos.dir * halfSpread(pos.symbol); // bid for a buy, ask for a sell
        if ((exit - pos.stopLoss) * pos.dir <= 0) { closeAt(s, pos, pos.stopLoss, now(), "stop loss"); continue; }
        if (pos.takeProfit && (exit - pos.takeProfit) * pos.dir >= 0) { closeAt(s, pos, pos.takeProfit, now(), "take profit"); continue; }
        pos.currentPrice = mid;
        pos.profit = Math.round(usdValue(pos.symbol, (mid - pos.dir * halfSpread(pos.symbol) - pos.openPrice) * pos.dir, pos.volume, mid) * 100) / 100;
      }
    }
  }

  async function positions(acc) {
    return st(acc).positions.map((p) => ({ ...p }));
  }

  async function closedPosition(acc, positionId) {
    const c = st(acc).closed.find((x) => x.id === String(positionId));
    return c ? { profit: c.profit, closePrice: c.closePrice, closedAt: new Date(c.closedAt), reason: c.reason } : null;
  }

  return {
    kind: "paper", configured: () => true, price, symbolSpec, accountInfo, openMarket, closePosition, positions, closedPosition, tick,
    status: async () => ({ connected: true, state: "PAPER", message: "Paper trading (simulated money)" }),
    symbols: async () => require("../symbols").SYMBOLS.map((s) => s.symbol),
    remove: async () => {},
  };
}

module.exports = { makePaperBroker, create, usdValue };
