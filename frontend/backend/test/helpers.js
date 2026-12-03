// Test helpers: an in-memory MongoDB and synthetic candles.
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

let mongod;
async function startDb() {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
}
async function stopDb() {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
}
async function clearDb() {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
}

const HOUR = 3600e3;
// Deterministic candles: a sine wave on a drift, `n` candles of `ms` each
// ending at `end` (the last one closed at `end`).
function candles({ n = 1500, ms = HOUR, end = Date.UTC(2026, 11, 2, 12), start = 2000, drift = 0.2, amp = 15, seed = 1 } = {}) {
  let x = seed, px = start;
  const rnd = () => { x = (x * 16807) % 2147483647; return x / 2147483647; };
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = end - (n - i) * ms;
    const open = px;
    const close = start + drift * i + amp * Math.sin(i / 9) + (rnd() - 0.5) * amp * 0.6;
    const high = Math.max(open, close) + rnd() * amp * 0.3, low = Math.min(open, close) - rnd() * amp * 0.3;
    out.push({ t, open, high, low, close });
    px = close;
  }
  return out;
}

module.exports = { startDb, stopDb, clearDb, candles, HOUR };
