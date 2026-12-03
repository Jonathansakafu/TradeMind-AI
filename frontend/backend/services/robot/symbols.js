// Symbols the robot trades. `spread` is a typical retail round-trip cost in
// price units (charged in the backtest); `aliases` are other names brokers
// use (matched with any suffix/prefix, e.g. XAUUSDm, XAUUSD.pro, GOLD#).
const SYMBOLS = [
  { symbol: "XAUUSD", label: "Gold", spread: 0.35, aliases: ["GOLD", "XAUUSD"] },
  { symbol: "EURUSD", label: "EUR/USD", spread: 0.00012 },
  { symbol: "GBPUSD", label: "GBP/USD", spread: 0.00018 },
  { symbol: "USDJPY", label: "USD/JPY", spread: 0.015 },
  { symbol: "AUDUSD", label: "AUD/USD", spread: 0.00015 },
  { symbol: "USDCAD", label: "USD/CAD", spread: 0.0002 },
  { symbol: "USDCHF", label: "USD/CHF", spread: 0.0002 },
  { symbol: "NZDUSD", label: "NZD/USD", spread: 0.0002 },
];
const bySymbol = (s) => SYMBOLS.find((x) => x.symbol === s);

// Pure: the broker's name for each of our symbols, from the broker's symbol
// list -- exact name first, then the name with a suffix/prefix (XAUUSDm,
// XAUUSD.pro, m.XAUUSD), then an alias (GOLD). Unmatched symbols are left out.
function mapBrokerSymbols(brokerSymbols) {
  const list = (brokerSymbols || []).map(String);
  // The name, decorated only by lowercase / digits / punctuation, or by a
  // separator then anything (".PRO") -- never by more capitals, so GOLD
  // doesn't match GOLDEUR and EURUSD doesn't match EURUSDX.
  const decorated = (n) => new RegExp(`^[a-z0-9._#+-]*${n}([a-z0-9#+]*|[._-][A-Za-z0-9]*)$`);
  const out = {};
  for (const s of SYMBOLS) {
    let hit = list.find((x) => x === s.symbol);
    for (const n of [s.symbol, ...(s.aliases || [])]) {
      if (hit) break;
      hit = list.filter((x) => decorated(n).test(x)).sort((a, b) => a.length - b.length)[0];
    }
    if (hit) out[s.symbol] = hit;
  }
  return out;
}

module.exports = { SYMBOLS, bySymbol, mapBrokerSymbols };
