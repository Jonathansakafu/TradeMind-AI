import { useState } from "react";
import axios from "axios";
import MainLayout from "../layouts/MainLayout";
import { Link } from "react-router-dom";
import {
  Zap, CheckCircle, XCircle, Clock,
  TrendingUp, TrendingDown, Copy, Check, ExternalLink,
  RefreshCw, ShieldCheck, ShieldAlert, ChevronDown, ChevronUp, Info,
  Download
} from "lucide-react";
import { Clipboard } from "@capacitor/clipboard";
import { API_URL } from "../config/api";
import BrokerModal from "../components/BrokerModal";
import SessionBanner from "../components/SessionBanner";
import { downloadFile } from "../utils/nativeDownload";
import { useAuth } from "../hooks/useAuth";
import { useResource } from "../hooks/useResource";
import { fetchMt5Dashboard } from "../api/resources";
import { RiskRewardTile } from "../components/RiskReward";

function MT5() {
  const { user, headers } = useAuth();
  const { data, isLoading: mt5Loading, refetch: fetchData } = useResource(
    "mt5-dashboard",
    () => fetchMt5Dashboard(headers),
    30000
  );
  const signals = data?.signals || [];
  const stats = data?.stats || null;
  // Only the very first load shows the Signal History panel's spinner —
  // isLoading otherwise flips true on every 30s background poll tick too.
  const loading = data === undefined && mt5Loading;
  const [lotSize, setLotSize] = useState("0.01");
  // Tracks which specific value was last copied so each copy button can show
  // its own confirmation, instead of one flag that only the "Copy Code"
  // button's label reflected (tapping the small URL copy icons gave no
  // feedback at all).
  const [copiedField, setCopiedField] = useState(null);
  const [showBrokers, setShowBrokers] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [accountType, setAccountType] = useState(
    localStorage.getItem("mt5AccountType") || "demo"
  );

  const selectAccountType = (type) => {
    setAccountType(type);
    localStorage.setItem("mt5AccountType", type);
  };

  const SERVER_URL = API_URL;
  // The EA key (User.eaKey) proves the EA is this user's; without it the
  // public EA endpoints refuse (added 2026-12-03).
  const { data: eaKeyData } = useResource("mt5-ea-key", () => axios.get(`${API_URL}/api/mt5/ea-key`, { headers }).then((r) => r.data), 60 * 60 * 1000);
  const eaKey = eaKeyData?.key || "";
  const MT5_ENDPOINT = `${SERVER_URL}/api/mt5/pending?userId=${user._id}&key=${eaKey}`;
  const MT5_EXECUTED_ENDPOINT = `${SERVER_URL}/api/mt5/executed`;
  const MT5_REPORT_TRADE_ENDPOINT = `${SERVER_URL}/api/mt5/report-trade`;

  const copyToClipboard = (text, field) => {
    Clipboard.write({ string: text });
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 2000);
  };

  // Ships the EA as a real .mq5 file (not just clipboard text) so it can be
  // dropped straight into MT5's MQL5/Experts folder and compiled from there.
  const downloadEA = () => {
    downloadFile("TradeMind_AI_EA.mq5", eaCode, "text/plain");
  };

  const getStatusColor = (status) => {
    switch (status) {
      case "executed": return "text-green-400 bg-green-500/10 border-green-500/20";
      case "sent": return "text-blue-400 bg-blue-500/10 border-blue-500/20";
      case "pending": return "text-yellow-400 bg-yellow-500/10 border-yellow-500/20";
      case "failed": return "text-red-400 bg-red-500/10 border-red-500/20";
      case "cancelled": return "text-slate-500 dark:text-slate-400 bg-slate-200 dark:bg-slate-700 border-slate-300 dark:border-slate-600";
      default: return "text-slate-500 dark:text-slate-400 bg-slate-200 dark:bg-slate-700 border-slate-300 dark:border-slate-600";
    }
  };

  const getStatusIcon = (status) => {
    switch (status) {
      case "executed": return <CheckCircle size={12} />;
      case "sent": return <Clock size={12} />;
      case "pending": return <Clock size={12} />;
      case "failed": return <XCircle size={12} />;
      default: return <Clock size={12} />;
    }
  };

  // MQL5 EA code to show user
  const eaCode = `//+------------------------------------------------------------------+
//|                                          TradeMind_AI_EA.mq5    |
//|                              TradeMind AI — Auto Trading EA      |
//+------------------------------------------------------------------+
#property copyright "TradeMind AI"
#property version   "2.00"

#include <Trade\\Trade.mqh>

CTrade trade;

input string ServerURL = "${MT5_ENDPOINT}";
input string ExecutedURL = "${MT5_EXECUTED_ENDPOINT}";
input string ReportTradeURL = "${MT5_REPORT_TRADE_ENDPOINT}";
input string AccountUserId = "${user._id}";
input string EAKey = "${eaKey}";
input double DefaultLotSize = ${lotSize};
input int    CheckIntervalSeconds = 10;
input bool   EnableAutoTrading = true;

string lastSignalId = "";

int OnInit() {
   Print("TradeMind AI EA Started");
   EventSetTimer(CheckIntervalSeconds);
   return(INIT_SUCCEEDED);
}

// Fires on every deal in the account -- not just ones this EA placed.
// This is what makes a copy-traded position (from an MQL5 Signal
// Provider subscription running in the same terminal) or any trade
// placed manually in this account count toward your TradeMind journal
// and weekly self-learning summary, the same as an app-logged trade.
void OnTradeTransaction(const MqlTradeTransaction& trans,
                        const MqlTradeRequest& request,
                        const MqlTradeResult& result) {
   if(trans.type != TRADE_TRANSACTION_DEAL_ADD) return;
   if(!HistoryDealSelect(trans.deal)) return;

   long entryType = HistoryDealGetInteger(trans.deal, DEAL_ENTRY);
   // Only closing deals -- DEAL_ENTRY_OUT (a full/partial close) or
   // DEAL_ENTRY_OUT_BY (closed by an opposite position). Opening deals
   // (DEAL_ENTRY_IN) aren't reported; only finished trades have an
   // outcome worth learning from.
   if(entryType != DEAL_ENTRY_OUT && entryType != DEAL_ENTRY_OUT_BY) return;

   long positionId = HistoryDealGetInteger(trans.deal, DEAL_POSITION_ID);
   string symbol = HistoryDealGetString(trans.deal, DEAL_SYMBOL);
   double closePrice = HistoryDealGetDouble(trans.deal, DEAL_PRICE);
   double volume = HistoryDealGetDouble(trans.deal, DEAL_VOLUME);
   double profit = HistoryDealGetDouble(trans.deal, DEAL_PROFIT)
                 + HistoryDealGetDouble(trans.deal, DEAL_SWAP)
                 + HistoryDealGetDouble(trans.deal, DEAL_COMMISSION);
   datetime closeTime = (datetime)HistoryDealGetInteger(trans.deal, DEAL_TIME);
   long closingDealType = HistoryDealGetInteger(trans.deal, DEAL_TYPE);
   // The closing deal's own type is the opposite of the position's
   // original direction -- a BUY position is closed by a SELL deal.
   string direction = (closingDealType == DEAL_TYPE_SELL) ? "buy" : "sell";

   // Find this position's opening deal (same position id) for its entry
   // price/time.
   double openPrice = 0;
   datetime openTime = closeTime;
   if(HistorySelectByPosition(positionId)) {
      int total = HistoryDealsTotal();
      for(int i = 0; i < total; i++) {
         ulong dealTicket = HistoryDealGetTicket(i);
         if(HistoryDealGetInteger(dealTicket, DEAL_ENTRY) == DEAL_ENTRY_IN) {
            openPrice = HistoryDealGetDouble(dealTicket, DEAL_PRICE);
            openTime = (datetime)HistoryDealGetInteger(dealTicket, DEAL_TIME);
            break;
         }
      }
   }

   ReportClosedTrade(trans.deal, symbol, direction, openPrice, closePrice,
                      volume, profit, openTime, closeTime);
}

void ReportClosedTrade(ulong ticket, string symbol, string direction,
                        double entryPrice, double exitPrice, double volume,
                        double profit, datetime openTime, datetime closeTime) {
   string url = ReportTradeURL;
   string headers = "Content-Type: application/json\\r\\n";
   string body = "{"
      + "\\"userId\\":\\"" + AccountUserId + "\\","
      + "\\"key\\":\\"" + EAKey + "\\","
      + "\\"ticket\\":" + IntegerToString(ticket) + ","
      + "\\"symbol\\":\\"" + symbol + "\\","
      + "\\"direction\\":\\"" + direction + "\\","
      + "\\"entryPrice\\":" + DoubleToString(entryPrice, 5) + ","
      + "\\"exitPrice\\":" + DoubleToString(exitPrice, 5) + ","
      + "\\"lotSize\\":" + DoubleToString(volume, 2) + ","
      + "\\"profitLoss\\":" + DoubleToString(profit, 2) + ","
      + "\\"openedAt\\":" + IntegerToString((long)openTime) + ","
      + "\\"closedAt\\":" + IntegerToString((long)closeTime)
      + "}";

   char post[], result[];
   string resultHeaders;
   StringToCharArray(body, post, 0, StringLen(body));

   int res = WebRequest("POST", url, headers, 5000, post, result, resultHeaders);
   if(res == 200)
      Print("TradeMind AI: Reported closed trade #", ticket, " (", symbol, " ", direction, ", P/L ", profit, ")");
   else
      Print("TradeMind AI: Failed to report closed trade #", ticket, " — Code: ", res);
}

void OnTimer() {
   if(!EnableAutoTrading) return;
   CheckForSignals();
}

void CheckForSignals() {
   string url = ServerURL;
   string headers = "Content-Type: application/json\\r\\n";
   char post[], result[];
   string resultHeaders;

   int res = WebRequest("GET", url, headers, 5000, post, result, resultHeaders);
   
   if(res == 200) {
      string response = CharArrayToString(result);
      
      // Parse JSON response
      if(StringLen(response) > 10 && StringFind(response, "pair") >= 0) {
         ParseAndExecuteSignals(response);
      }
   } else {
      Print("TradeMind AI: Failed to connect — Code: ", res);
   }
}

void ParseAndExecuteSignals(string jsonResponse) {
   // Find pair
   string pair = ExtractValue(jsonResponse, "pair");
   string action = ExtractValue(jsonResponse, "action");
   string signalId = ExtractValue(jsonResponse, "signalId");
   string token = ExtractValue(jsonResponse, "token");
   double entry = StringToDouble(ExtractValue(jsonResponse, "entry"));
   double sl = StringToDouble(ExtractValue(jsonResponse, "stopLoss"));
   double tp = StringToDouble(ExtractValue(jsonResponse, "takeProfit"));
   double lots = StringToDouble(ExtractValue(jsonResponse, "lotSize"));
   
   if(lots <= 0) lots = DefaultLotSize;
   if(signalId == lastSignalId || signalId == "") return;
   
   lastSignalId = signalId;
   
   Print("TradeMind AI Signal: ", action, " ", pair, " @ ", entry);
   
   bool success = false;
   
   if(action == "buy") {
      success = trade.Buy(lots, pair, 0, sl, tp, "TradeMind AI");
   } else if(action == "sell") {
      success = trade.Sell(lots, pair, 0, sl, tp, "TradeMind AI");
   }
   
   // Report back to TradeMind AI
   string status = success ? "executed" : "failed";
   string mt5Msg = success ? "Trade executed successfully" : "Trade execution failed";
   
   ReportToServer(signalId, token, status, mt5Msg);
}

void ReportToServer(string signalId, string token, string status, string msg) {
   string url = ExecutedURL;
   string headers = "Content-Type: application/json\\r\\n";
   string body = "{\\"signalId\\":\\"" + signalId + "\\",\\"token\\":\\"" + token +
                 "\\",\\"status\\":\\"" + status + "\\",\\"mt5Response\\":\\"" + msg + "\\"}";
   
   char post[], result[];
   string resultHeaders;
   StringToCharArray(body, post, 0, StringLen(body));
   
   WebRequest("POST", url, headers, 5000, post, result, resultHeaders);
   Print("TradeMind AI: Reported status — ", status);
}

string ExtractValue(string json, string key) {
   string search = "\\"" + key + "\\":";
   int start = StringFind(json, search);
   if(start < 0) return "";
   
   start += StringLen(search);
   
   // Skip whitespace
   while(start < StringLen(json) && (json[start] == ' ' || json[start] == '"')) start++;
   
   int end = start;
   while(end < StringLen(json) && json[end] != '"' && json[end] != ',' && 
         json[end] != '}' && json[end] != ']') end++;
   
   return StringSubstr(json, start, end - start);
}

void OnDeinit(const int reason) {
   EventKillTimer();
   Print("TradeMind AI EA Stopped");
}
//+------------------------------------------------------------------+`;

  return (
    <MainLayout>

      <SessionBanner className="mb-6" />

      {/* The cloud robot (pages/Robot.jsx) needs no EA or open terminal. */}
      <Link to="/robot" className="flex items-center gap-3 mb-6 rounded-2xl border border-green-500/30 bg-green-500/10 p-4 hover:bg-green-500/15 transition">
        <Zap className="text-green-500 flex-shrink-0" size={22} />
        <div className="text-sm">
          <p className="font-bold text-slate-900 dark:text-white">New: Auto Trading Robot</p>
          <p className="text-slate-500 dark:text-slate-400 text-xs mt-0.5">Log in with your MT4/MT5 account and choose from 35 backtested strategies — runs in the cloud, no EA to install, your computer can be off.</p>
        </div>
      </Link>
      {eaKey && (
        <p className="text-xs text-amber-600 dark:text-amber-400 mb-4">Security update (Dec 2026): the EA now includes a private key. If your EA stopped receiving signals, download it again below.</p>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 mb-8">
        <div>
          <h1 className="text-3xl md:text-4xl font-bold text-slate-900 dark:text-white flex items-center gap-3">
            <Zap className="text-green-600 dark:text-green-400" size={32} />
            MT5 Auto Trading
          </h1>
          <p className="text-slate-500 dark:text-slate-400 mt-1 text-sm">
            Connect TradeMind AI signals to MetaTrader 5
          </p>
        </div>
        <button
          onClick={fetchData}
          className="flex items-center gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-4 py-2.5 rounded-xl text-sm text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition"
        >
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>

      {/* Account Type — safety-critical, shown prominently */}
      <div className={`flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8 rounded-2xl border p-5 ${
        accountType === "real"
          ? "bg-red-500/10 border-red-500/30"
          : "bg-green-500/10 border-green-500/30"
      }`}>
        <div className="flex items-center gap-3">
          {accountType === "real"
            ? <ShieldAlert className="text-red-400 flex-shrink-0" size={24} />
            : <ShieldCheck className="text-green-400 flex-shrink-0" size={24} />
          }
          <div>
            <p className={`font-bold text-sm ${accountType === "real" ? "text-red-400" : "text-green-400"}`}>
              {accountType === "real" ? "REAL MONEY ACCOUNT" : "DEMO ACCOUNT"}
            </p>
            <p className="text-slate-500 dark:text-slate-400 text-xs mt-0.5">
              {accountType === "real"
                ? "Signals sent to MT5 will be tagged for your live account — real funds are at risk"
                : "Signals sent to MT5 will be tagged for practice/demo trading only"
              }
            </p>
          </div>
        </div>
        <div className="flex items-center bg-slate-100 dark:bg-slate-950/50 rounded-xl p-1 flex-shrink-0 w-full sm:w-auto">
          <button
            onClick={() => selectAccountType("demo")}
            className={`flex-1 sm:flex-none px-4 py-2 rounded-lg text-sm font-semibold transition ${
              accountType === "demo" ? "bg-green-500 text-slate-950" : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
            }`}
          >
            Demo
          </button>
          <button
            onClick={() => selectAccountType("real")}
            className={`flex-1 sm:flex-none px-4 py-2 rounded-lg text-sm font-semibold transition ${
              accountType === "real" ? "bg-red-500 text-white" : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
            }`}
          >
            Real
          </button>
        </div>
      </div>

      {/* Stats */}
      {stats && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
            <p className="text-slate-500 dark:text-slate-400 text-sm mb-1">Total Signals</p>
            <p className="text-3xl font-bold text-slate-900 dark:text-white">{stats.total}</p>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-green-500/20 rounded-2xl p-5">
            <p className="text-slate-500 dark:text-slate-400 text-sm mb-1">Executed</p>
            <p className="text-3xl font-bold text-green-400">{stats.executed}</p>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-yellow-500/20 rounded-2xl p-5">
            <p className="text-slate-500 dark:text-slate-400 text-sm mb-1">Pending</p>
            <p className="text-3xl font-bold text-yellow-400">{stats.pending}</p>
          </div>
          <div className="bg-white dark:bg-slate-900 border border-red-500/20 rounded-2xl p-5">
            <p className="text-slate-500 dark:text-slate-400 text-sm mb-1">Failed</p>
            <p className="text-3xl font-bold text-red-400">{stats.failed}</p>
          </div>
        </div>
      )}

      <div className="grid lg:grid-cols-2 gap-6">

        {/* Setup Guide */}
        <div className="space-y-5">

          {/* Step 1 */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-8 h-8 rounded-full bg-green-500 flex items-center justify-center text-slate-950 font-bold text-sm flex-shrink-0">
                1
              </div>
              <h3 className="font-bold text-slate-900 dark:text-white">Download & Install MT5</h3>
            </div>
            <p className="text-slate-500 dark:text-slate-400 text-sm mb-4">
              Choose your broker to download MetaTrader 5
            </p>
            <button
              onClick={() => setShowBrokers(true)}
              className="flex items-center gap-2 w-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-green-500/50 px-4 py-2.5 rounded-xl text-sm text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition"
            >
              <ExternalLink size={14} className="text-green-600 dark:text-green-400" />
              Select a broker
            </button>
            <BrokerModal open={showBrokers} onClose={() => setShowBrokers(false)} />
          </div>

          {/* Step 2 */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-8 h-8 rounded-full bg-green-500 flex items-center justify-center text-slate-950 font-bold text-sm flex-shrink-0">
                2
              </div>
              <h3 className="font-bold text-slate-900 dark:text-white">Configure Lot Size</h3>
            </div>
            <p className="text-slate-500 dark:text-slate-400 text-sm mb-3">
              Set your default lot size for auto trades
            </p>
            <div className="flex items-center gap-3">
              <input
                type="number"
                step="0.01"
                min="0.01"
                value={lotSize}
                onChange={(e) => setLotSize(e.target.value)}
                className="bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 focus:border-green-500 p-3 rounded-xl outline-none text-slate-900 dark:text-white font-mono text-sm w-32"
              />
              <div className="text-xs text-slate-400 dark:text-slate-500">
                <p>0.01 = Micro lot ($0.10/pip)</p>
                <p>0.10 = Mini lot ($1.00/pip)</p>
                <p>1.00 = Standard lot ($10/pip)</p>
              </div>
            </div>
          </div>

          {/* Step 3 — EA install + WebRequest allow-list, both done inside MT5 at the same time */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-8 h-8 rounded-full bg-green-500 flex items-center justify-center text-slate-950 font-bold text-sm flex-shrink-0">
                3
              </div>
              <h3 className="font-bold text-slate-900 dark:text-white">Install the EA in MT5</h3>
            </div>

            <p className="text-slate-500 dark:text-slate-400 text-sm mb-3">
              Download the file into MT5's <code className="text-green-600 dark:text-green-400">MQL5\Experts</code> folder, or paste the code manually into MetaEditor (File → New → Expert Advisor)
            </p>
            <div className="grid grid-cols-2 gap-2 mb-2">
              <button
                onClick={downloadEA}
                className="flex items-center gap-2 bg-green-500 hover:bg-green-600 text-slate-950 font-bold px-4 py-2.5 rounded-xl text-sm transition justify-center"
              >
                <Download size={14} />
                Download .mq5
              </button>
              <button
                onClick={() => copyToClipboard(eaCode, "code")}
                className="flex items-center gap-2 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-green-500/50 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white font-semibold px-4 py-2.5 rounded-xl text-sm transition justify-center"
              >
                <Copy size={14} />
                {copiedField === "code" ? "Copied! ✓" : "Copy Code"}
              </button>
            </div>
            <div className="flex items-start gap-2 bg-blue-500/10 border border-blue-500/20 rounded-xl p-3 mb-3">
              <Info size={14} className="text-blue-400 flex-shrink-0 mt-0.5" />
              <p className="text-xs text-slate-500 dark:text-slate-400">
                In MT5: <span className="text-slate-900 dark:text-white">File → Open Data Folder → MQL5 → Experts</span>, save the downloaded file there, then restart MT5 (or right-click <span className="text-slate-900 dark:text-white">Expert Advisors</span> in the Navigator panel → Refresh).
              </p>
            </div>
            <div className="flex items-start gap-2 bg-green-500/10 border border-green-500/20 rounded-xl p-3 mb-3">
              <Info size={14} className="text-green-500 flex-shrink-0 mt-0.5" />
              <p className="text-xs text-slate-500 dark:text-slate-400">
                <span className="text-slate-900 dark:text-white">v2.00:</span> the EA now also reports every closed position in this account back to your trade journal — not just trades TradeMind sent. That means a position from an MQL5 Signal Provider you copy-trade, or one you place manually in the terminal, counts toward your journal and weekly self-learning too. Already installed an older version? Re-download and replace it — no new WebRequest URL needed, the one below already covers it.
              </p>
            </div>
            <button
              onClick={() => setShowCode(!showCode)}
              className="flex items-center gap-1.5 text-xs text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 transition mb-4"
            >
              {showCode ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              {showCode ? "Hide code" : "View code"}
            </button>
            {showCode && (
              <div className="bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-xl p-4 max-h-48 overflow-y-auto mb-4">
                <pre className="text-xs text-green-600 dark:text-green-400 font-mono whitespace-pre-wrap">
                  {eaCode}
                </pre>
              </div>
            )}

            <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-2 text-sm text-slate-500 dark:text-slate-400">
              <p>Then in MT5: <span className="text-slate-900 dark:text-white">Tools → Options → Expert Advisors</span></p>
              <p>Check: <span className="text-green-600 dark:text-green-400">✅ Allow WebRequest for listed URL</span>, and add:</p>
              <div className="bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-3 flex items-center justify-between">
                <code className="text-green-600 dark:text-green-400 text-xs font-mono break-all">
                  {SERVER_URL}
                </code>
                <button
                  onClick={() => copyToClipboard(SERVER_URL, "serverUrl")}
                  aria-label="Copy server URL"
                  className="p-2 -m-2 text-slate-400 dark:text-slate-500 hover:text-green-600 dark:hover:text-green-400 transition flex-shrink-0 ml-2"
                >
                  {copiedField === "serverUrl" ? <Check size={12} className="text-green-500" /> : <Copy size={12} />}
                </button>
              </div>
            </div>
          </div>

          {/* Step 4 */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-8 h-8 rounded-full bg-green-500 flex items-center justify-center text-slate-950 font-bold text-sm flex-shrink-0">
                4
              </div>
              <h3 className="font-bold text-slate-900 dark:text-white">Your MT5 Signal URL</h3>
            </div>
            <p className="text-slate-500 dark:text-slate-400 text-sm mb-3">
              Already built into the EA code above — MT5 polls this every 10 seconds for new signals
            </p>
            <div className="bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-3 flex items-center justify-between">
              <code className="text-green-600 dark:text-green-400 text-xs font-mono break-all">
                {MT5_ENDPOINT}
              </code>
              <button
                onClick={() => copyToClipboard(MT5_ENDPOINT, "endpoint")}
                aria-label="Copy signal URL"
                className="p-2 -m-2 text-slate-400 dark:text-slate-500 hover:text-green-600 dark:hover:text-green-400 transition flex-shrink-0 ml-2"
              >
                {copiedField === "endpoint" ? <Check size={12} className="text-green-500" /> : <Copy size={12} />}
              </button>
            </div>
          </div>

        </div>

        {/* Signal History */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden h-fit">
          <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800">
            <h3 className="font-bold text-slate-900 dark:text-white">Signal History</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Signals sent to MT5
            </p>
          </div>

          {loading ? (
            <div className="flex justify-center py-16">
              <div className="w-8 h-8 border-4 border-green-500 border-t-transparent rounded-full animate-spin" />
            </div>
          ) : signals.length === 0 ? (
            <div className="text-center py-16 px-6">
              <Zap size={40} className="text-slate-300 dark:text-slate-700 mx-auto mb-4" />
              <p className="text-slate-500 dark:text-slate-400 font-semibold">No signals sent yet</p>
              <p className="text-slate-400 dark:text-slate-500 text-sm mt-2">
                Send a signal from Live Analysis or Notifications page
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[600px] overflow-y-auto">
              {signals.map((signal) => (
                <div key={signal._id} className="px-5 py-4 hover:bg-slate-100 dark:hover:bg-slate-800/40 transition">
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <span className={`text-base font-bold ${
                        signal.action === "buy" ? "text-green-400" : "text-red-400"
                      }`}>
                        {signal.action === "buy"
                          ? <TrendingUp size={16} className="inline mr-1" />
                          : <TrendingDown size={16} className="inline mr-1" />}
                        {signal.action?.toUpperCase()}
                      </span>
                      <span className="font-bold text-slate-900 dark:text-white">{signal.pair}</span>
                      <span className={`text-xs font-bold px-2 py-0.5 rounded-md ${
                        signal.accountType === "real"
                          ? "bg-red-500/10 text-red-400"
                          : "bg-green-500/10 text-green-400"
                      }`}>
                        {signal.accountType === "real" ? "REAL" : "DEMO"}
                      </span>
                    </div>
                    <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-bold ${getStatusColor(signal.status)}`}>
                      {getStatusIcon(signal.status)}
                      {signal.status?.toUpperCase()}
                    </span>
                  </div>

                  <div className="grid grid-cols-4 gap-2 mb-2">
                    <div className="bg-slate-100 dark:bg-slate-800 rounded-lg p-2 text-center">
                      <p className="text-xs text-slate-400 dark:text-slate-500">Entry</p>
                      <p className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                        {signal.entry}
                      </p>
                    </div>
                    <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-2 text-center">
                      <p className="text-xs text-slate-400 dark:text-slate-500">SL</p>
                      <p className="font-mono text-xs font-bold text-red-400">
                        {signal.stopLoss || "—"}
                      </p>
                    </div>
                    <div className="bg-green-500/10 border border-green-500/20 rounded-lg p-2 text-center">
                      <p className="text-xs text-slate-400 dark:text-slate-500">TP</p>
                      <p className="font-mono text-xs font-bold text-green-400">
                        {signal.takeProfit || "—"}
                      </p>
                    </div>
                    <RiskRewardTile entry={signal.entry} stopLoss={signal.stopLoss} takeProfit={signal.takeProfit} compact className="p-2" />
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-400 dark:text-slate-500">
                      Lot: {signal.lotSize} · {signal.confidence}% confidence
                    </span>
                    <span className="text-xs text-slate-400 dark:text-slate-600">
                      {new Date(signal.createdAt).toLocaleString()}
                    </span>
                  </div>

                  {signal.mt5Response && (
                    <div className="mt-2 bg-slate-100 dark:bg-slate-800/50 rounded-lg p-2">
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        MT5: {signal.mt5Response}
                      </p>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Info Box — the ongoing runtime flow, distinct from the one-time setup steps above */}
      <div className="mt-6 bg-blue-500/10 border border-blue-500/20 rounded-2xl p-5">
        <div className="flex items-start gap-3">
          <Info size={18} className="text-blue-400 flex-shrink-0 mt-0.5" />
          <div>
            <p className="text-blue-600 dark:text-blue-400 font-semibold text-sm mb-1">
              Once set up, here's what happens on every signal
            </p>
            <p className="text-slate-600 dark:text-slate-300 text-sm leading-relaxed">
              Send a signal (Live Analysis or Notifications) → it's saved and your EA picks it up within
              10 seconds → the EA executes it with your configured lot size on your{" "}
              <span className={accountType === "real" ? "text-red-500 dark:text-red-400 font-semibold" : "text-green-600 dark:text-green-400 font-semibold"}>
                {accountType}
              </span>{" "}
              account → it reports back here as Executed or Failed.
            </p>
          </div>
        </div>
      </div>

    </MainLayout>
  );
}

export default MT5;