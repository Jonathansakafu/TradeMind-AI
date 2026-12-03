// Auto-trading robot: connect an MT4/MT5 account (login, password, server
// -- through MetaApi's cloud terminal) or a paper account, tick strategies
// and symbols (each with its backtest result), set the risk, start/stop,
// and watch trades and the robot's log. Backend: routes/robotRoutes.js.
import { useMemo, useState } from "react";
import MainLayout from "../layouts/MainLayout";
import {
  Bot, Play, Square, RefreshCw, Plus, Trash2, Eye, EyeOff, ShieldAlert, ShieldCheck,
  Lock, AlertTriangle, CheckCircle2, XCircle, Loader2, Zap, X, Info, Download, Copy, KeyRound,
} from "lucide-react";
import { useAuth } from "../hooks/useAuth";
import { useResource } from "../hooks/useResource";
import * as api from "../api/robot";
import { downloadFile } from "../utils/nativeDownload";
import eaTemplate from "../data/TradeMind_Robot_EA.mq5?raw";

const card = "bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl";
const input = "w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl px-3 py-2.5 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-green-500";
const btn = "inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed";
const fmtMoney = (n, ccy = "") => (n == null ? "—" : `${Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${ccy}`.trim());
const ago = (d) => {
  if (!d) return "";
  const s = (Date.now() - new Date(d).getTime()) / 1000;
  return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(d).toLocaleDateString();
};

function Robot() {
  const { headers } = useAuth();
  const { data: catalog, error: catalogError } = useResource("robot-catalog", () => api.fetchRobotCatalog(headers), 10 * 60e3);
  const { data: fetched, refetch: refetchAccounts } = useResource("robot-accounts", () => api.fetchRobotAccounts(headers), 15000);
  // Local edits (an account just saved / created / removed) shown at once,
  // until the next poll brings the server's copy.
  const [local, setLocal] = useState({ base: null, list: null });
  const accounts = local.base === fetched && local.list ? local.list : fetched ?? null;
  const setAccounts = (fn) => setLocal({ base: fetched, list: fn(accounts || []) });
  const [selectedId, setSelectedId] = useState(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  const account = accounts?.find((a) => a._id === selectedId) || accounts?.[0] || null;
  const replace = (acc) => { setAccounts((list) => list.map((a) => (a._id === acc._id ? acc : a))); refetchAccounts(); };

  return (
    <MainLayout>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Bot className="text-green-500" /> Auto Trading Robot
          </h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1 text-sm">
            Log in to your MT4/MT5 account (live or demo), choose the strategies, and the robot trades them for you — even when your computer is off.
          </p>
        </div>
        {accounts?.length > 0 && !adding && (
          <button onClick={() => setAdding(true)} className={`${btn} bg-green-500 hover:bg-green-400 text-slate-950`}><Plus size={16} /> Add account</button>
        )}
      </div>

      {error && <Banner tone="red" onClose={() => setError("")}>{error}</Banner>}
      {catalogError && <Banner tone="red">{api.errorText(catalogError)}</Banner>}

      {!accounts || !catalog ? (
        <div className="flex items-center gap-2 text-slate-500 py-20 justify-center"><Loader2 className="animate-spin" size={18} /> Loading…</div>
      ) : (
        <>
          {(adding || accounts.length === 0) && (
            <ConnectForm
              catalog={catalog}
              headers={headers}
              onCancel={accounts.length ? () => setAdding(false) : null}
              onConnected={(acc) => { setAccounts((l) => [...l, acc]); setSelectedId(acc._id); setAdding(false); refetchAccounts(); }}
            />
          )}

          {accounts.length > 1 && (
            <div className="flex gap-2 overflow-x-auto mb-4">
              {accounts.map((a) => (
                <button key={a._id} onClick={() => setSelectedId(a._id)}
                  className={`${btn} whitespace-nowrap border ${a._id === account?._id ? "border-green-500 text-green-600 dark:text-green-400 bg-green-500/10" : "border-slate-200 dark:border-slate-800 text-slate-500"}`}>
                  {a.running && <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />}
                  {a.label || (a.broker === "paper" ? "Paper account" : a.broker === "ea" ? "My MT5 (EA)" : `${a.login} · ${a.server}`)}
                  <TypeBadge acc={a} small />
                </button>
              ))}
            </div>
          )}

          {account && !adding && (
            <AccountPanel key={account._id} account={account} catalog={catalog} headers={headers}
              onChange={replace} onRemoved={() => { setAccounts((l) => l.filter((a) => a._id !== account._id)); setSelectedId(null); refetchAccounts(); }} onError={setError} />
          )}
        </>
      )}
    </MainLayout>
  );
}

function Banner({ tone = "slate", children, onClose }) {
  const tones = {
    red: "bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400",
    amber: "bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300",
    green: "bg-green-500/10 border-green-500/30 text-green-700 dark:text-green-400",
    slate: "bg-slate-100 dark:bg-slate-800/50 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300",
  };
  return (
    <div className={`flex items-start gap-3 border rounded-xl p-3 mb-4 text-sm ${tones[tone]}`}>
      <div className="flex-1">{children}</div>
      {onClose && <button onClick={onClose} aria-label="Dismiss"><X size={16} /></button>}
    </div>
  );
}

function TypeBadge({ acc, small }) {
  const live = acc.accountType === "live";
  const label = acc.broker === "paper" ? "PAPER" : live ? "LIVE" : acc.accountType === "demo" ? "DEMO" : "…";
  return (
    <span className={`${small ? "text-[10px] px-1.5 py-0.5" : "text-xs px-2 py-1"} rounded-md font-bold ${live ? "bg-red-500 text-white" : "bg-green-500/15 text-green-600 dark:text-green-400"}`}>{label}</span>
  );
}

// ---------------- connect ----------------
function ConnectForm({ catalog, headers, onConnected, onCancel }) {
  const [mode, setMode] = useState(catalog.metaApiConfigured ? "metaapi" : "ea");
  const [platform, setPlatform] = useState("mt5");
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [server, setServer] = useState("");
  const [label, setLabel] = useState("");
  const [balance, setBalance] = useState("10000");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const body = mode === "paper" ? { broker: "paper", balance: Number(balance), label }
        : mode === "ea" ? { broker: "ea", label }
        : { broker: "metaapi", platform, login: login.trim(), password, server: server.trim(), label };
      const acc = await api.connectRobotAccount(headers, body);
      setPassword("");
      onConnected(acc);
    } catch (err) { setError(api.errorText(err)); }
    finally { setBusy(false); }
  };

  return (
    <form onSubmit={submit} className={`${card} p-5 sm:p-6 mb-6`}>
      <div className="flex items-center justify-between mb-4">
        <h2 className="font-bold text-slate-900 dark:text-white">Connect a trading account</h2>
        {onCancel && <button type="button" onClick={onCancel} className="text-slate-400 hover:text-slate-600" aria-label="Cancel"><X size={18} /></button>}
      </div>

      <div className="flex bg-slate-100 dark:bg-slate-950/50 rounded-xl p-1 mb-5 max-w-2xl">
        {[["metaapi", "MT4 / MT5 login (cloud)"], ["ea", "My own MT5 (free, via EA)"], ["paper", "Paper (practice)"]].map(([k, l]) => (
          <button type="button" key={k} onClick={() => setMode(k)}
            className={`flex-1 px-3 py-2 rounded-lg text-sm font-semibold transition ${mode === k ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow" : "text-slate-500"}`}>{l}</button>
        ))}
      </div>

      {mode === "ea" ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Free: the robot's TradeMind EA runs in <b>your own MT5 terminal</b> (Windows or Mac), logged in to your account. TradeMind picks the trades with the strategies and risk you choose here, and the EA places them in MT5 with stop loss and take profit.
            You log in inside MT5 — no password is entered here.
          </p>
          <ul className="text-xs text-slate-500 space-y-1 list-disc pl-5">
            <li>MT5 must stay open and online for the robot to trade (a PC that's on, or a VPS). The MT5 phone app can't run EAs.</li>
            <li>Open trades keep their stop loss and take profit at the broker even when MT5 is closed.</li>
            <li>A hedging account is best (most brokers' default); on netting accounts keep 1 trade per symbol.</li>
          </ul>
          <label className="block max-w-md">
            <span className="block text-xs font-semibold text-slate-500 mb-1.5">Name (optional)</span>
            <input className={input} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. JustMarkets demo (EA)" maxLength={60} />
          </label>
        </div>
      ) : mode === "metaapi" ? (
        <>
          {!catalog.metaApiConfigured && (
            <Banner tone="amber">Broker logins are not switched on for this server yet (the MetaApi token is missing). You can practise with a paper account meanwhile.</Banner>
          )}
          <div className="grid sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <span className="block text-xs font-semibold text-slate-500 mb-1.5">Platform</span>
              <div className="flex gap-2">
                {["mt5", "mt4"].map((p) => (
                  <button type="button" key={p} onClick={() => setPlatform(p)}
                    className={`${btn} border ${platform === p ? "border-green-500 bg-green-500/10 text-green-600 dark:text-green-400" : "border-slate-200 dark:border-slate-800 text-slate-500"}`}>{p.toUpperCase()}</button>
                ))}
              </div>
            </div>
            <label className="block">
              <span className="block text-xs font-semibold text-slate-500 mb-1.5">Login (account number)</span>
              <input className={input} inputMode="numeric" autoComplete="username" value={login} onChange={(e) => setLogin(e.target.value.replace(/\D/g, ""))} placeholder="e.g. 81234567" required />
            </label>
            <label className="block">
              <span className="block text-xs font-semibold text-slate-500 mb-1.5">Password (master / trading password)</span>
              <div className="relative">
                <input className={`${input} pr-10`} type={show ? "text" : "password"} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
                <button type="button" onClick={() => setShow((s) => !s)} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" aria-label={show ? "Hide password" : "Show password"}>
                  {show ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </label>
            <label className="block sm:col-span-2">
              <span className="block text-xs font-semibold text-slate-500 mb-1.5">Server</span>
              <input className={input} value={server} onChange={(e) => setServer(e.target.value)} placeholder="e.g. Exness-MT5Trial8, ICMarketsSC-Demo, XMGlobal-MT5 2" required />
              <span className="block text-xs text-slate-400 mt-1">Exactly as MT5 shows it: File → Login to Trade Account, or the account's line in the Navigator. Demo and live accounts have different servers.</span>
            </label>
            <label className="block sm:col-span-2">
              <span className="block text-xs font-semibold text-slate-500 mb-1.5">Name (optional)</span>
              <input className={input} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Exness demo" maxLength={60} />
            </label>
          </div>
          <p className="flex items-start gap-2 text-xs text-slate-500 mt-4">
            <Lock size={14} className="flex-shrink-0 mt-0.5" />
            Your password goes once, over an encrypted connection, to MetaApi — the service that runs your MT{platform === "mt4" ? "4" : "5"} terminal in the cloud. TradeMind never stores it. Use the master password: an investor (read-only) password can't trade.
          </p>
        </>
      ) : (
        <div className="grid sm:grid-cols-2 gap-4">
          <label className="block">
            <span className="block text-xs font-semibold text-slate-500 mb-1.5">Starting balance (USD, simulated)</span>
            <input className={input} type="number" min="100" step="100" value={balance} onChange={(e) => setBalance(e.target.value)} />
          </label>
          <label className="block">
            <span className="block text-xs font-semibold text-slate-500 mb-1.5">Name (optional)</span>
            <input className={input} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Paper account" maxLength={60} />
          </label>
          <p className="sm:col-span-2 text-xs text-slate-500">The robot trades exactly as it would on a real account, at live prices, but with simulated money — a safe way to see how the strategies behave first.</p>
        </div>
      )}

      {error && <div className="mt-4"><Banner tone="red">{error}</Banner></div>}
      <button type="submit" disabled={busy || (mode === "metaapi" && !catalog.metaApiConfigured)} className={`${btn} mt-5 bg-green-500 hover:bg-green-400 text-slate-950 w-full sm:w-auto`}>
        {busy ? <Loader2 size={16} className="animate-spin" /> : <Zap size={16} />}
        {busy ? (mode === "metaapi" ? "Logging in to the broker…" : "Creating…") : mode === "paper" ? "Create paper account" : mode === "ea" ? "Create and get the EA" : "Connect account"}
      </button>
    </form>
  );
}

// ---------------- one account ----------------
const SETTINGS = ["strategies", "symbols", "allowUntested", "riskMode", "riskPercent", "riskAmount", "maxLot", "maxOpenTrades", "maxTradesPerSymbol", "dailyLossLimitPercent", "avoidNews", "label"];
const pickSettings = (a) => Object.fromEntries(SETTINGS.map((k) => [k, a[k]]));

function AccountPanel({ account, catalog, headers, onChange, onRemoved, onError }) {
  const [draft, setDraft] = useState(() => pickSettings(account));
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState("");
  const [confirmLive, setConfirmLive] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(pickSettings(account));
  const { data: trades, refetch: refetchTrades } = useResource(`robot-trades-${account._id}`, () => api.fetchRobotTrades(headers, account._id), 15000);
  const { data: events = [], refetch: refetchEvents } = useResource(`robot-events-${account._id}`, () => api.fetchRobotEvents(headers, account._id), 15000);
  const loadActivity = () => Promise.all([refetchTrades(), refetchEvents()]).catch(() => {});

  const act = async (name, fn) => {
    setBusy(name); onError("");
    try { const r = await fn(); if (r?._id) onChange(r); await loadActivity(); return r; }
    catch (err) {
      if (err?.response?.data?.needsLiveConfirm) setConfirmLive(true);
      else onError(api.errorText(err));
    } finally { setBusy(""); }
  };

  const save = async () => {
    setSaving(true); onError("");
    try { onChange(await api.saveRobotSettings(headers, account._id, draft)); }
    catch (err) { onError(api.errorText(err)); }
    finally { setSaving(false); }
  };

  const start = async (live) => {
    if (dirty) await save();
    await act("start", () => api.startRobot(headers, account._id, live));
    setConfirmLive(false);
  };

  const remove = async () => {
    if (!window.confirm(`Remove ${account.label || account.login}? The robot stops${account.broker === "metaapi" ? " and the cloud terminal is deleted" : account.broker === "ea" ? " and the EA stops working (remove it from MT5 too)" : ""}. Trades still open at the broker keep their stop loss and take profit.`)) return;
    try { await api.removeRobotAccount(headers, account._id, false); onRemoved(); }
    catch (err) {
      if (err?.response?.data?.openTrades && window.confirm(`${api.errorText(err)}\n\nRemove anyway?`)) {
        try { await api.removeRobotAccount(headers, account._id, true); onRemoved(); } catch (e2) { onError(api.errorText(e2)); }
      } else onError(api.errorText(err));
    }
  };

  const conn = account.connection || {};
  const live = account.accountType === "live";
  const pairs = useMemo(() => countPairs(draft, catalog), [draft, catalog]);

  return (
    <>
      {/* status */}
      <div className={`${card} p-5 mb-6 ${live ? "border-red-500/40" : ""}`}>
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            {live ? <ShieldAlert className="text-red-500 flex-shrink-0" size={28} /> : <ShieldCheck className="text-green-500 flex-shrink-0" size={28} />}
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-slate-900 dark:text-white">{account.label || (account.broker === "paper" ? "Paper account" : account.broker === "ea" ? "My MT5 (EA)" : `${account.platform.toUpperCase()} ${account.login}`)}</span>
                <TypeBadge acc={account} />
                {account.running
                  ? <span className="text-xs font-semibold text-green-600 dark:text-green-400 flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-green-500 animate-pulse" /> Running</span>
                  : <span className="text-xs font-semibold text-slate-400">Stopped</span>}
              </div>
              <p className="text-xs text-slate-500 mt-1">{account.broker === "paper" ? "Simulated money at live prices" : account.broker === "ea" ? `Your MT5 via EA${account.info?.login ? ` · ${account.info.login} · ${account.info.server}` : ""}` : `${account.server} · ${account.info?.broker || ""}`}</p>
              <p className={`text-xs mt-1 flex items-center gap-1 ${conn.status === "error" ? "text-red-500" : conn.status === "connecting" ? "text-amber-600 dark:text-amber-400" : "text-slate-500"}`}>
                {conn.status === "connecting" ? <Loader2 size={12} className="animate-spin" /> : conn.status === "error" ? <XCircle size={12} /> : <CheckCircle2 size={12} className="text-green-500" />}
                {conn.message}{account.lastRunAt ? ` · last check ${ago(account.lastRunAt)}` : ""}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4 text-sm">
            <div><p className="text-xs text-slate-500">Balance</p><p className="font-bold text-slate-900 dark:text-white">{fmtMoney(account.info?.balance, account.info?.currency)}</p></div>
            <div><p className="text-xs text-slate-500">Equity</p><p className="font-bold text-slate-900 dark:text-white">{fmtMoney(account.info?.equity, account.info?.currency)}</p></div>
          </div>
        </div>
        {account.day?.halted && <div className="mt-4"><Banner tone="amber">Daily loss limit reached — no new trades until tomorrow (UTC). Open trades keep their stops.</Banner></div>}
        {live && account.running && <div className="mt-4"><Banner tone="red">The robot is trading REAL money on this account.</Banner></div>}

        <div className="flex flex-wrap gap-2 mt-4">
          {account.running ? (
            <button onClick={() => act("stop", () => api.stopRobot(headers, account._id))} disabled={!!busy} className={`${btn} bg-slate-900 dark:bg-white text-white dark:text-slate-900`}>
              {busy === "stop" ? <Loader2 size={16} className="animate-spin" /> : <Square size={16} />} Stop robot
            </button>
          ) : (
            <button onClick={() => (live ? setConfirmLive(true) : start(false))} disabled={!!busy || conn.status !== "connected"} className={`${btn} ${live ? "bg-red-500 hover:bg-red-400 text-white" : "bg-green-500 hover:bg-green-400 text-slate-950"}`}>
              {busy === "start" ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} />} Start robot
            </button>
          )}
          <button onClick={() => act("run", () => api.runRobotNow(headers, account._id))} disabled={!!busy || conn.status !== "connected"} className={`${btn} border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300`}>
            {busy === "run" ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />} Check now
          </button>
          {conn.status !== "connected" && account.broker === "metaapi" && (
            <button onClick={() => act("reconnect", () => api.reconnectRobot(headers, account._id))} disabled={!!busy} className={`${btn} border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300`}>
              <RefreshCw size={16} /> Check connection
            </button>
          )}
          {trades?.open?.length > 0 && (
            <button onClick={() => window.confirm(`Close all ${trades.open.length} open robot trades now at the market price?`) && act("closeAll", () => api.closeAllRobotTrades(headers, account._id))} disabled={!!busy} className={`${btn} border border-red-500/40 text-red-500`}>
              <XCircle size={16} /> Close all trades
            </button>
          )}
          <button onClick={remove} className={`${btn} text-slate-400 hover:text-red-500 ml-auto`}><Trash2 size={16} /> Remove</button>
        </div>
      </div>

      {account.broker === "ea" && <EaSetup account={account} headers={headers} onError={onError} />}

      {confirmLive && (
        <LiveConfirm account={account} pairs={pairs} draft={draft} onCancel={() => setConfirmLive(false)} onConfirm={() => start(true)} busy={busy === "start"} />
      )}

      <div className="grid xl:grid-cols-3 gap-6 mb-6">
        <div className="xl:col-span-2">
          <StrategyPicker catalog={catalog} draft={draft} setDraft={setDraft} pairs={pairs} />
        </div>
        <div className="space-y-6">
          <RiskSettings draft={draft} setDraft={setDraft} currency={account.info?.currency} equity={account.info?.equity} />
          <div className={`${card} p-4 sticky bottom-4`}>
            <p className="text-xs text-slate-500 mb-3">{pairs.tradable} strategy × symbol combinations will trade{pairs.untestedTicked ? ` · ${pairs.untestedTicked} ticked but untested ${draft.allowUntested ? "(allowed)" : "(skipped)"}` : ""}.</p>
            <button onClick={save} disabled={!dirty || saving} className={`${btn} w-full bg-green-500 hover:bg-green-400 text-slate-950`}>
              {saving ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />} {dirty ? "Save settings" : "Settings saved"}
            </button>
          </div>
        </div>
      </div>

      <Trades trades={trades} currency={account.info?.currency} catalog={catalog} />
      <Events events={events} />
    </>
  );
}

// EA bridge: download the EA (built with this account's server address and
// token), the WebRequest URL to allow, and the steps in MT5.
function EaSetup({ account, headers, onError }) {
  const { data: setup, refetch } = useResource(`robot-ea-${account._id}`, () => api.fetchRobotEaSetup(headers, account._id), 60 * 60e3);
  const [copied, setCopied] = useState(false);
  const connected = account.connection?.status === "connected";
  const host = setup?.url ? new URL(setup.url).origin : "";
  const download = () => {
    if (!setup) return;
    const code = eaTemplate.replace("__SERVER_URL__", setup.url).replace("__ROBOT_TOKEN__", setup.token);
    downloadFile("TradeMind_Robot_EA.mq5", code, "text/plain");
  };
  const copyHost = async () => { try { await navigator.clipboard.writeText(host); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* clipboard blocked */ } };
  const rotate = async () => {
    if (!window.confirm("Make a new EA token? The EA now in MT5 stops working until you replace it with the new download.")) return;
    try { await api.rotateRobotEaToken(headers, account._id); await refetch(); } catch (err) { onError(api.errorText(err)); }
  };
  return (
    <div className={`${card} p-5 mb-6`}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <h2 className="font-bold text-slate-900 dark:text-white">{connected ? "EA connected" : "Connect your MT5 with the EA"}</h2>
        <div className="flex gap-2">
          <button onClick={download} disabled={!setup} className={`${btn} bg-green-500 hover:bg-green-400 text-slate-950`}><Download size={16} /> Download EA</button>
          <button onClick={rotate} disabled={!setup} className={`${btn} border border-slate-200 dark:border-slate-800 text-slate-500`} title="Make a new secret token"><KeyRound size={16} /> New token</button>
        </div>
      </div>
      {!connected && (
        <ol className="text-sm text-slate-600 dark:text-slate-300 space-y-2 list-decimal pl-5">
          <li><b>Download EA</b> above. In MT5 open <b>MetaEditor</b> (F4) → File → Open the downloaded <code>TradeMind_Robot_EA.mq5</code> (or File → New → Expert Advisor and paste it) → <b>Compile</b> (F7).</li>
          <li>In MT5: <b>Tools → Options → Expert Advisors</b> → tick <b>Allow algorithmic trading</b> and <b>Allow WebRequest for listed URL</b>, and add:
            <span className="flex items-center gap-2 mt-1">
              <code className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 text-xs break-all">{host || "…"}</code>
              <button type="button" onClick={copyHost} className="text-xs text-green-600 flex items-center gap-1"><Copy size={12} /> {copied ? "Copied" : "Copy"}</button>
            </span>
          </li>
          <li>Drag <b>TradeMind_Robot_EA</b> from the Navigator onto <b>one</b> chart (any symbol), tick <b>Allow Algo Trading</b>, OK, and make sure the <b>Algo Trading</b> button in the toolbar is on (green).</li>
          <li>The chart shows "Connected to TradeMind" and this page switches to <b>EA connected</b> within a minute. Keep MT5 open.</li>
        </ol>
      )}
      <p className="text-xs text-slate-500 mt-3 flex items-start gap-1.5">
        <Lock size={14} className="flex-shrink-0 mt-0.5" />
        The downloaded EA contains this account's secret token — don't share the file. "New token" makes the old file stop working.
        {account.info?.hedging === false && " This is a netting account: positions on the same symbol merge, so keep \"Max per symbol\" at 1."}
      </p>
    </div>
  );
}

function countPairs(draft, catalog) {
  let tradable = 0, untestedTicked = 0;
  for (const k of draft.strategies || []) {
    const s = catalog.strategies.find((x) => x.key === k);
    if (!s) continue;
    for (const sym of draft.symbols || []) {
      const ok = s.results?.[sym]?.passed;
      if (ok || draft.allowUntested) tradable++;
      if (!ok) untestedTicked++;
    }
  }
  return { tradable, untestedTicked };
}

function LiveConfirm({ account, pairs, draft, onCancel, onConfirm, busy }) {
  const [ok, setOk] = useState(false);
  const risk = draft.riskMode === "fixed" ? `${draft.riskAmount} ${account.info?.currency || ""} per trade` : `${draft.riskPercent}% of equity per trade`;
  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" role="dialog" aria-modal="true">
      <div className={`${card} p-6 max-w-md w-full`}>
        <h3 className="font-bold text-lg text-red-500 flex items-center gap-2"><AlertTriangle /> Trade real money?</h3>
        <p className="text-sm text-slate-600 dark:text-slate-300 mt-3">
          {account.login} on {account.server} is a <b>LIVE</b> account. The robot will open and close real trades: {pairs.tradable} strategy/symbol combinations, {risk}, up to {draft.maxOpenTrades} trades at once, stopping for the day after a {draft.dailyLossLimitPercent}% loss.
        </p>
        <p className="text-sm text-slate-600 dark:text-slate-300 mt-2">Backtests are not a promise: losing streaks happen, and past results don't guarantee future ones.</p>
        <label className="flex items-start gap-2 mt-4 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} className="mt-1 accent-red-500" />
          I understand real money is at risk and I can lose it.
        </label>
        <div className="flex gap-2 mt-5">
          <button onClick={onCancel} className={`${btn} flex-1 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300`}>Cancel</button>
          <button onClick={onConfirm} disabled={!ok || busy} className={`${btn} flex-1 bg-red-500 hover:bg-red-400 text-white`}>{busy ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} />} Start on live</button>
        </div>
      </div>
    </div>
  );
}

function ResultChip({ symbol, r }) {
  if (!r) return <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-400">{symbol}: no data</span>;
  const tone = r.passed ? "bg-green-500/10 text-green-700 dark:text-green-400" : r.netR > 0 ? "bg-amber-500/10 text-amber-700 dark:text-amber-300" : "bg-red-500/10 text-red-600 dark:text-red-400";
  const oneSided = r.passed && r.buy && r.sell && (r.buy.netR <= 0 || r.sell.netR <= 0);
  return (
    <span className={`text-[11px] px-1.5 py-0.5 rounded ${tone}`} title={`${symbol}: ${r.trades} trades (${r.perWeek}/week), wins ${r.winRate ?? "—"}% (TP vs SL), profit factor ${r.profitFactor}, net ${r.netR}R, worst drawdown ${r.maxDrawdownR}R. Before 2026: PF ${r.inSample?.profitFactor}; 2026 (unseen): PF ${r.unseen?.profitFactor}. BUY ${r.buy?.netR}R / SELL ${r.sell?.netR}R.`}>
      {symbol} {r.passed ? "✓" : "✗"} PF {r.profitFactor ?? "—"} · {r.winRate ?? "—"}% · {r.netR > 0 ? "+" : ""}{r.netR}R{oneSided ? " ⚠" : ""}
    </span>
  );
}

function StrategyPicker({ catalog, draft, setDraft, pairs }) {
  const groups = useMemo(() => {
    const g = new Map();
    for (const s of catalog.strategies) { if (!g.has(s.group)) g.set(s.group, []); g.get(s.group).push(s); }
    return [...g];
  }, [catalog]);
  const ticked = new Set(draft.strategies || []), syms = new Set(draft.symbols || []);
  const toggle = (key) => setDraft((d) => ({ ...d, strategies: ticked.has(key) ? d.strategies.filter((k) => k !== key) : [...d.strategies, key] }));
  const toggleSym = (s) => setDraft((d) => ({ ...d, symbols: syms.has(s) ? d.symbols.filter((k) => k !== s) : [...d.symbols, s] }));
  const passedAnywhere = (s) => (draft.symbols || []).some((sym) => s.results?.[sym]?.passed);
  const setAll = (fn) => setDraft((d) => ({ ...d, strategies: catalog.strategies.filter(fn).map((s) => s.key) }));
  const bt = catalog.backtest || {};

  return (
    <div className={`${card} p-5`}>
      <h2 className="font-bold text-slate-900 dark:text-white mb-1">Symbols</h2>
      <div className="flex flex-wrap gap-2 mb-5">
        {catalog.symbols.map(({ symbol, label }) => (
          <label key={symbol} className={`flex items-center gap-2 px-3 py-2 rounded-xl border text-sm cursor-pointer ${syms.has(symbol) ? "border-green-500 bg-green-500/10 text-slate-900 dark:text-white" : "border-slate-200 dark:border-slate-800 text-slate-500"}`}>
            <input type="checkbox" checked={syms.has(symbol)} onChange={() => toggleSym(symbol)} className="accent-green-500" /> {label}
          </label>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h2 className="font-bold text-slate-900 dark:text-white">Strategies <span className="text-slate-400 font-normal text-sm">({ticked.size} of {catalog.strategies.length} ticked)</span></h2>
        <div className="flex gap-2 text-xs">
          <button type="button" onClick={() => setAll(passedAnywhere)} className="px-2 py-1 rounded-lg bg-green-500/10 text-green-700 dark:text-green-400 font-semibold">Tick tested ones</button>
          <button type="button" onClick={() => setAll(() => true)} className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 font-semibold">Tick all</button>
          <button type="button" onClick={() => setAll(() => false)} className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-500 font-semibold">Clear</button>
        </div>
      </div>
      <p className="text-xs text-slate-500 mb-4 flex items-start gap-1.5">
        <Info size={14} className="flex-shrink-0 mt-0.5" />
        <span>
          Each chip is the strategy's backtest on that symbol ({bt.data || "historical candles"}, {bt.period?.from} → {bt.period?.to}, tuned before {bt.period?.split} and checked on later data it never saw, spread included):
          profit factor · win rate (target vs stop) · net result in R (1R = the amount risked per trade). ✓ = passed (profitable before and after {bt.period?.split?.slice(0, 4)}); ✗ = failed;
          ⚠ = only made money in one direction (may have just ridden that period's trend). Hover a chip for details. Only ✓ combinations trade unless you allow untested ones below.
        </span>
      </p>

      <div className="space-y-5">
        {groups.map(([group, list]) => (
          <div key={group}>
            <h3 className="text-xs font-bold uppercase tracking-wide text-slate-400 mb-2">{group}</h3>
            <div className="space-y-2">
              {list.map((s) => {
                const anyPass = passedAnywhere(s);
                return (
                  <label key={s.key} className={`block rounded-xl border p-3 cursor-pointer transition ${ticked.has(s.key) ? "border-green-500/60 bg-green-500/5" : "border-slate-200 dark:border-slate-800"}`}>
                    <div className="flex items-start gap-3">
                      <input type="checkbox" checked={ticked.has(s.key)} onChange={() => toggle(s.key)} className="mt-1 accent-green-500" />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-sm text-slate-900 dark:text-white">{s.label}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 font-bold">{s.tf.toUpperCase()}</span>
                          {!anyPass && ticked.has(s.key) && <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-bold">UNTESTED ON YOUR SYMBOLS</span>}
                        </div>
                        <p className="text-xs text-slate-500 mt-0.5">{s.description} Stop {s.stopAtr}× ATR, target {s.targetR}R, closes after {s.maxHoldHours} h.</p>
                        <div className="flex flex-wrap gap-1 mt-2">
                          {(draft.symbols || []).map((sym) => <ResultChip key={sym} symbol={sym} r={s.results?.[sym]} />)}
                        </div>
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <label className="flex items-start gap-2 mt-5 p-3 rounded-xl border border-amber-500/30 bg-amber-500/5 text-sm cursor-pointer">
        <input type="checkbox" checked={!!draft.allowUntested} onChange={(e) => setDraft((d) => ({ ...d, allowUntested: e.target.checked }))} className="mt-1 accent-amber-500" />
        <span>
          <b className="text-amber-700 dark:text-amber-300">Allow untested combinations</b>
          <span className="block text-xs text-slate-500">Also trade ticked strategies on symbols where they failed the backtest (✗). {pairs.untestedTicked} such combinations ticked now. Not recommended for live money.</span>
        </span>
      </label>
    </div>
  );
}

function Num({ label, value, onChange, step = "1", min, max, suffix, hint }) {
  return (
    <label className="block">
      <span className="block text-xs font-semibold text-slate-500 mb-1.5">{label}</span>
      <div className="relative">
        <input className={`${input} ${suffix ? "pr-12" : ""}`} type="number" step={step} min={min} max={max} value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))} />
        {suffix && <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">{suffix}</span>}
      </div>
      {hint && <span className="block text-[11px] text-slate-400 mt-1">{hint}</span>}
    </label>
  );
}

function RiskSettings({ draft, setDraft, currency = "", equity }) {
  const set = (k) => (v) => setDraft((d) => ({ ...d, [k]: v }));
  const perTrade = draft.riskMode === "fixed" ? Number(draft.riskAmount) : equity ? (equity * Number(draft.riskPercent)) / 100 : null;
  return (
    <div className={`${card} p-5`}>
      <h2 className="font-bold text-slate-900 dark:text-white mb-4">Risk management</h2>
      <div className="flex bg-slate-100 dark:bg-slate-950/50 rounded-xl p-1 mb-4">
        {[["percent", "% of equity"], ["fixed", `Fixed ${currency || "amount"}`]].map(([k, l]) => (
          <button type="button" key={k} onClick={() => set("riskMode")(k)} className={`flex-1 px-3 py-2 rounded-lg text-sm font-semibold ${draft.riskMode === k ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow" : "text-slate-500"}`}>{l}</button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        {draft.riskMode === "fixed"
          ? <Num label="Risk per trade" value={draft.riskAmount} onChange={set("riskAmount")} step="1" min="0.01" suffix={currency} />
          : <Num label="Risk per trade" value={draft.riskPercent} onChange={set("riskPercent")} step="0.1" min="0.01" max="10" suffix="%" />}
        <Num label="Max lot size" value={draft.maxLot} onChange={set("maxLot")} step="0.01" min="0.01" />
        <Num label="Max open trades" value={draft.maxOpenTrades} onChange={set("maxOpenTrades")} min="1" max="50" />
        <Num label="Max per symbol" value={draft.maxTradesPerSymbol} onChange={set("maxTradesPerSymbol")} min="1" max="10" />
        <div className="col-span-2">
          <Num label="Daily loss limit" value={draft.dailyLossLimitPercent} onChange={set("dailyLossLimitPercent")} step="0.5" min="0.5" max="50" suffix="%" hint="Stops new trades for the rest of the day (UTC) once equity is this much below the day's start." />
        </div>
      </div>
      {perTrade != null && <p className="text-xs text-slate-500 mt-3">≈ {fmtMoney(perTrade, currency)} lost if a trade hits its stop. The lot size is worked out from the stop distance, never above this.</p>}
      <label className="flex items-center gap-2 mt-4 text-sm text-slate-700 dark:text-slate-200 cursor-pointer">
        <input type="checkbox" checked={!!draft.avoidNews} onChange={(e) => set("avoidNews")(e.target.checked)} className="accent-green-500" />
        No new trades around high-impact news
      </label>
    </div>
  );
}

const STATUS = {
  open: "text-blue-600 dark:text-blue-400", closed: "text-slate-500", skipped: "text-amber-600 dark:text-amber-400", failed: "text-red-500",
};
function Trades({ trades, currency = "", catalog }) {
  if (!trades) return null;
  const label = (k) => catalog.strategies.find((s) => s.key === k)?.label || k;
  const st = trades.stats;
  const rows = [...trades.open, ...trades.recent];
  return (
    <div className={`${card} p-5 mb-6`}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h2 className="font-bold text-slate-900 dark:text-white">Robot trades</h2>
        <div className="flex gap-4 text-sm">
          <span className="text-slate-500">Closed <b className="text-slate-900 dark:text-white">{st.trades}</b></span>
          <span className="text-slate-500">Won <b className="text-slate-900 dark:text-white">{st.trades ? Math.round((100 * st.wins) / st.trades) : 0}%</b></span>
          <span className="text-slate-500">Net <b className={st.profit >= 0 ? "text-green-600" : "text-red-500"}>{st.profit >= 0 ? "+" : ""}{fmtMoney(st.profit, currency)}</b> ({st.r >= 0 ? "+" : ""}{st.r}R)</span>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-slate-500 py-6 text-center">No trades yet. When a ticked strategy finds a setup on a ticked symbol, it shows here — setups a risk rule held back too, with the reason.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <th className="py-2 pr-3">When</th><th className="pr-3">Symbol</th><th className="pr-3">Strategy</th><th className="pr-3">Lots</th><th className="pr-3">Entry / SL / TP</th><th className="pr-3">Status</th><th className="text-right">Result</th>
            </tr></thead>
            <tbody>
              {rows.slice(0, 100).map((t) => (
                <tr key={t._id} className="border-b border-slate-100 dark:border-slate-800/50 align-top">
                  <td className="py-2 pr-3 text-xs text-slate-500 whitespace-nowrap">{ago(t.openedAt || t.createdAt)}</td>
                  <td className="pr-3 whitespace-nowrap"><span className={`font-bold ${t.dir === 1 ? "text-green-600" : "text-red-500"}`}>{t.dir === 1 ? "BUY" : "SELL"}</span> {t.symbol}</td>
                  <td className="pr-3 text-xs text-slate-600 dark:text-slate-300">{label(t.strategy)}{t.detail && <span className="block text-slate-400">{t.detail}</span>}</td>
                  <td className="pr-3">{t.volume ?? "—"}</td>
                  <td className="pr-3 text-xs whitespace-nowrap">{t.entry != null ? `${t.entry} / ${t.stopLoss} / ${t.takeProfit}` : "—"}</td>
                  <td className={`pr-3 text-xs ${STATUS[t.status]}`}>
                    {t.status === "closed" ? `closed: ${t.closeReason || ""}` : t.status}
                    {t.error && <span className="block text-slate-400 max-w-xs">{t.error}</span>}
                  </td>
                  <td className="text-right whitespace-nowrap">
                    {t.status === "closed" && t.profit != null ? <span className={t.profit >= 0 ? "text-green-600 font-semibold" : "text-red-500 font-semibold"}>{t.profit >= 0 ? "+" : ""}{fmtMoney(t.profit, currency)}{t.r != null && <span className="block text-xs font-normal">{t.r >= 0 ? "+" : ""}{t.r}R</span>}</span>
                      : t.status === "open" ? <span className="text-xs text-slate-400">{t.floating != null ? `${t.floating >= 0 ? "+" : ""}${fmtMoney(t.floating, currency)}` : `risk ${fmtMoney(t.riskAmount, currency)}`}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const LEVEL = { info: "text-slate-400", trade: "text-green-600 dark:text-green-400", warn: "text-amber-600 dark:text-amber-400", error: "text-red-500" };
function Events({ events }) {
  return (
    <div className={`${card} p-5`}>
      <h2 className="font-bold text-slate-900 dark:text-white mb-3">Robot log</h2>
      {events.length === 0 ? <p className="text-sm text-slate-500">Nothing yet.</p> : (
        <ul className="space-y-1.5 max-h-96 overflow-y-auto text-sm">
          {events.map((e) => (
            <li key={e._id} className="flex gap-3">
              <span className="text-xs text-slate-400 whitespace-nowrap w-20 flex-shrink-0">{ago(e.createdAt)}</span>
              <span className={`text-[10px] uppercase font-bold w-12 flex-shrink-0 mt-0.5 ${LEVEL[e.level]}`}>{e.level}</span>
              <span className="text-slate-600 dark:text-slate-300">{e.message}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default Robot;
