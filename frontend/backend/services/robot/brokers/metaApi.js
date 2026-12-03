// MetaApi.cloud adapter (REST, no SDK): MetaApi runs a real MT4/MT5
// terminal in the cloud, logged in with the trader's own login, password
// and broker server, and the robot trades through it. Docs:
// https://metaapi.cloud/docs/provisioning/ and https://metaapi.cloud/docs/client/
//
// Env: METAAPI_TOKEN (the app's MetaApi API token, from
// https://app.metaapi.cloud/token), METAAPI_REGION (default "new-york";
// accounts deployed in another region use theirs), METAAPI_PROVISIONING_URL
// / METAAPI_CLIENT_URL (override the hosts, e.g. tests).
//
// The password is sent once, to MetaApi, when the account is created; this
// app never stores or logs it.
const crypto = require("crypto");

const MAGIC = 20261203; // marks the robot's orders in the terminal
const PROVISIONING = () => process.env.METAAPI_PROVISIONING_URL || "https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai";
const clientBase = (region) => process.env.METAAPI_CLIENT_URL
  || `https://mt-client-api-v1.${region || process.env.METAAPI_REGION || "new-york"}.agiliumtrade.ai`;
const configured = () => !!process.env.METAAPI_TOKEN;

// MetaApi's broker-side error codes, in words a trader understands.
const DETAILS = {
  E_AUTH: "The broker rejected the login: check the account number, password and server name.",
  E_SRV_NOT_FOUND: "That broker server name was not found. Copy it exactly as MT5 shows it (File > Login to Trade Account).",
  E_SERVER_TIMEZONE: "MetaApi could not read the broker server's time zone. Try again in a few minutes.",
  E_RESOURCE_SLOTS: "The MetaApi account has no free slots for another trading account.",
  E_NO_SYMBOLS: "The broker returned no symbols for this account.",
  ERR_OTP_REQUIRED: "This account needs a one-time password (2FA) -- turn it off for API access or use another account.",
  E_PASSWORD_CHANGE_REQUIRED: "The broker requires a password change. Change it in MT5 first, then connect again.",
  E_TRADING_ACCOUNT_DISABLED: "The broker says this trading account is disabled.",
};

class BrokerError extends Error {
  constructor(message, { status, code } = {}) { super(message); this.status = status; this.code = code; }
}

async function call(method, url, { body, headers = {}, timeoutMs = 30000 } = {}) {
  const token = process.env.METAAPI_TOKEN;
  if (!token) throw new BrokerError("MetaApi is not set up on the server (METAAPI_TOKEN missing).", { code: "NOT_CONFIGURED" });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { "auth-token": token, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
    });
  } catch (err) {
    throw new BrokerError(err.name === "AbortError" ? "MetaApi did not answer in time." : `Could not reach MetaApi: ${err.message}`, { code: "NETWORK" });
  } finally { clearTimeout(timer); }
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
  if (res.status >= 400) {
    const code = typeof data?.details === "string" ? data.details : data?.error;
    const msg = DETAILS[code] || (res.status === 401 ? "MetaApi rejected the server's API token." : res.status === 429 ? "MetaApi rate limit reached; the robot will retry." : data?.message || `MetaApi error ${res.status}`);
    throw new BrokerError(msg, { status: res.status, code });
  }
  return { status: res.status, data, retryAfter: Number(res.headers.get("retry-after")) || null };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The MetaApi account already made for this login + server, if any (an
// earlier connect that finished after the browser gave up, or a reconnect):
// reused rather than creating -- and paying for -- a second one.
async function findAccount({ login, server }) {
  const { data } = await call("GET", `${PROVISIONING()}/users/current/accounts?limit=1000`);
  const list = Array.isArray(data) ? data : data?.items || [];
  const hit = list.find((a) => String(a.login) === String(login).trim() && String(a.server).trim() === String(server).trim()
    && !["DELETING", "DELETE_FAILED"].includes(a.state));
  return hit ? { brokerAccountId: hit._id || hit.id, region: hit.region || null, state: hit.state } : null;
}

// Is the server's token set and accepted? { configured, accepted, status, message }.
async function ping() {
  if (!configured()) return { configured: false, accepted: false };
  try {
    await call("GET", `${PROVISIONING()}/users/current/accounts?limit=1`, { timeoutMs: 15000 });
    return { configured: true, accepted: true };
  } catch (err) {
    return { configured: true, accepted: err.status === 401 || err.status === 403 ? false : null, status: err.status || null, message: err.message };
  }
}

// Create the cloud terminal for a trader's account and start it. Returns
// { brokerAccountId, region }. Wrong login/password/server -> BrokerError
// with the reason (MetaApi checks the login with the broker here).
async function connect({ login, password, server, platform = "mt5", name }) {
  const transactionId = crypto.randomBytes(16).toString("hex"); // 32 chars, reused while MetaApi answers 202
  const body = {
    login: String(login).trim(), password, server: String(server).trim(), platform,
    name: name || `TradeMind ${login}`, magic: MAGIC, type: "cloud-g2", manualTrades: false,
  };
  if (process.env.METAAPI_REGION) body.region = process.env.METAAPI_REGION;
  let r;
  for (let attempt = 0; attempt < 8; attempt++) {
    r = await call("POST", `${PROVISIONING()}/users/current/accounts`, { body, headers: { "transaction-id": transactionId }, timeoutMs: 60000 });
    if (r.status !== 202) break;
    await sleep(Math.min((r.retryAfter || 5) * 1000, 15000));
  }
  if (r.status === 202) throw new BrokerError("MetaApi is still checking the account with the broker. Try again in a minute.", { code: "PENDING" });
  const id = r.data?.id || r.data?._id;
  if (!id) throw new BrokerError("MetaApi did not return an account id.");
  await call("POST", `${PROVISIONING()}/users/current/accounts/${id}/deploy`).catch((err) => {
    if (err.status !== 404) throw err;
  });
  const acc = await call("GET", `${PROVISIONING()}/users/current/accounts/${id}`).catch(() => null);
  return { brokerAccountId: id, region: acc?.data?.region || process.env.METAAPI_REGION || "new-york" };
}

// { state, connected, message } -- connected once the cloud terminal is
// deployed and logged in to the broker.
async function status(acc) {
  const { data } = await call("GET", `${PROVISIONING()}/users/current/accounts/${acc.brokerAccountId}`);
  const connected = data.state === "DEPLOYED" && data.connectionStatus === "CONNECTED";
  const message = connected ? "Connected to the broker"
    : data.state === "DEPLOY_FAILED" ? "MetaApi could not start the terminal for this account."
    : data.state === "UNDEPLOYED" ? "The cloud terminal is stopped -- starting it."
    : data.connectionStatus === "DISCONNECTED_FROM_BROKER" ? "The terminal is running but not logged in to the broker (wrong password or server?)."
    : ["CREATED", "DEPLOYING", "DEPLOYED"].includes(data.state) ? "Starting the cloud terminal and logging in -- this can take a few minutes."
    : `MetaApi state: ${data.state}`;
  return { state: data.state, connectionStatus: data.connectionStatus, connected, region: data.region, message };
}

const client = (acc, p) => `${clientBase(acc.region)}/users/current/accounts/${acc.brokerAccountId}${p}`;

async function accountInfo(acc) {
  const { data } = await call("GET", client(acc, "/account-information"));
  return {
    balance: data.balance, equity: data.equity, currency: data.currency, broker: data.broker, server: data.server,
    leverage: data.leverage, tradeAllowed: data.tradeAllowed !== false, name: data.name, login: data.login, platform: data.platform,
    type: data.type === "ACCOUNT_TRADE_MODE_REAL" ? "live" : "demo", // DEMO and CONTEST are not real money
    investorMode: !!data.investorMode,
  };
}

async function symbols(acc) {
  const { data } = await call("GET", client(acc, "/symbols"));
  return Array.isArray(data) ? data.map((x) => (typeof x === "string" ? x : x.symbol)).filter(Boolean) : [];
}

async function symbolSpec(acc, symbol) {
  const { data } = await call("GET", client(acc, `/symbols/${encodeURIComponent(symbol)}/specification`));
  return { tickSize: data.tickSize, minVolume: data.minVolume, maxVolume: data.maxVolume, volumeStep: data.volumeStep, contractSize: data.contractSize, digits: data.digits };
}

async function price(acc, symbol) {
  const { data } = await call("GET", client(acc, `/symbols/${encodeURIComponent(symbol)}/current-price`));
  return { bid: data.bid, ask: data.ask, lossTickValue: data.lossTickValue, profitTickValue: data.profitTickValue, time: data.time };
}

async function positions(acc) {
  const { data } = await call("GET", client(acc, "/positions"));
  return (data || []).map((p) => ({
    id: String(p.id), symbol: p.symbol, dir: p.type === "POSITION_TYPE_BUY" ? 1 : -1, volume: p.volume,
    openPrice: p.openPrice, currentPrice: p.currentPrice, stopLoss: p.stopLoss, takeProfit: p.takeProfit,
    profit: (p.profit || 0) + (p.swap || 0) + (p.commission || 0), magic: p.magic, clientId: p.clientId, comment: p.comment, time: p.time,
  }));
}

// MetaApi answers broker rejections with HTTP 200, so success is the code.
const OK_CODES = new Set([0, 10008, 10009, 10010, 10025]);
function tradeResult(data) {
  const ok = OK_CODES.has(Number(data?.numericCode));
  return { ok, code: data?.stringCode, message: data?.message, orderId: data?.orderId ? String(data.orderId) : null, positionId: data?.positionId != null ? String(data.positionId) : null };
}

async function openMarket(acc, { symbol, dir, volume, stopLoss, takeProfit, comment, clientId }) {
  const { data } = await call("POST", client(acc, "/trade"), {
    body: { actionType: dir === 1 ? "ORDER_TYPE_BUY" : "ORDER_TYPE_SELL", symbol, volume, stopLoss, takeProfit, comment, clientId, magic: MAGIC },
  });
  return tradeResult(data);
}

async function closePosition(acc, positionId) {
  const { data } = await call("POST", client(acc, "/trade"), { body: { actionType: "POSITION_CLOSE_ID", positionId: String(positionId) } });
  return tradeResult(data);
}

// The closing deals of a position since `from`: { profit, closePrice, closedAt } or null.
async function closedPosition(acc, positionId, from) {
  const start = new Date(from).toISOString(), end = new Date(Date.now() + 60e3).toISOString();
  const { data } = await call("GET", client(acc, `/history-deals/time/${start}/${end}?limit=1000`));
  const deals = (data || []).filter((d) => String(d.positionId) === String(positionId));
  const outs = deals.filter((d) => d.entryType && d.entryType !== "DEAL_ENTRY_IN");
  if (!outs.length) return null;
  const last = outs[outs.length - 1];
  return {
    profit: deals.reduce((a, d) => a + (d.profit || 0) + (d.swap || 0) + (d.commission || 0), 0),
    closePrice: last.price, closedAt: new Date(last.time),
  };
}

async function deploy(acc) {
  await call("POST", `${PROVISIONING()}/users/current/accounts/${acc.brokerAccountId}/deploy`);
}

async function remove(acc) {
  await call("DELETE", `${PROVISIONING()}/users/current/accounts/${acc.brokerAccountId}`).catch((err) => {
    if (err.status !== 404) throw err;
  });
}

module.exports = { kind: "metaapi", MAGIC, configured, ping, findAccount, connect, deploy, status, accountInfo, symbols, symbolSpec, price, positions, openMarket, closePosition, closedPosition, remove, BrokerError, _tradeResult: tradeResult };
