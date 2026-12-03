//+------------------------------------------------------------------+
//|                                          TradeMind_Robot_EA.mq5  |
//|            TradeMind AI auto-trading robot -- EA bridge (free)   |
//|                                                                  |
//| Runs in YOUR MT5 terminal, logged in to your own account. Every  |
//| few seconds it checks in with TradeMind: sends the account's     |
//| balance, the robot's positions and deals, and the prices of the  |
//| symbols the robot watches; receives the robot's orders and       |
//| places them here, with stop loss and take profit.                |
//|                                                                  |
//| Setup:                                                           |
//|  1. MetaEditor: File > New > Expert Advisor, paste this file,    |
//|     save as TradeMind_Robot_EA, press Compile.                   |
//|  2. MT5: Tools > Options > Expert Advisors: tick "Allow          |
//|     WebRequest for listed URL" and add the server below          |
//|     (the part up to .com).                                       |
//|  3. Drag the EA onto ANY one chart (e.g. XAUUSD), tick "Allow     |
//|     Algo Trading", press the Algo Trading button in the toolbar. |
//|  4. Keep MT5 open. The Robot page shows "EA connected".          |
//+------------------------------------------------------------------+
#property copyright "TradeMind AI"
#property version   "1.00"
#property description "TradeMind AI auto-trading robot (EA bridge). Keep it on one chart only."

#include <Trade\Trade.mqh>

input string ServerURL      = "__SERVER_URL__";   // TradeMind robot address
input string RobotToken     = "__ROBOT_TOKEN__";  // secret for this robot account -- don't share it
input int    PollSeconds    = 5;                  // how often to check in
input int    SlippagePoints = 30;                 // max slippage for market orders

#define ROBOT_MAGIC 20261203
#define EA_VERSION  "1.0"

CTrade   trade;
bool     g_sendSymbols = true;
string   g_watch[];
datetime g_lastOk = 0;
string   g_status = "starting...";
int      g_poll = 5;

int OnInit()
{
   trade.SetExpertMagicNumber(ROBOT_MAGIC);
   trade.SetDeviationInPoints(SlippagePoints);
   g_poll = MathMax(2, PollSeconds);
   EventSetTimer(g_poll);
   Print("TradeMind Robot EA ", EA_VERSION, " started on account ", AccountInfoInteger(ACCOUNT_LOGIN));
   Sync();
   return(INIT_SUCCEEDED);
}

void OnDeinit(const int reason)
{
   EventKillTimer();
   Comment("");
}

void OnTimer() { Sync(); }
void OnTick()  { }

//--- helpers -------------------------------------------------------
string Esc(string s)
{
   StringReplace(s, "\\", "\\\\");
   StringReplace(s, "\"", "\\\"");
   StringReplace(s, "\n", " ");
   StringReplace(s, "\r", " ");
   return s;
}

string D(double v, int digits) { return DoubleToString(v, digits); }

bool TradingAllowed()
{
   return TerminalInfoInteger(TERMINAL_TRADE_ALLOWED) != 0
       && MQLInfoInteger(MQL_TRADE_ALLOWED) != 0
       && AccountInfoInteger(ACCOUNT_TRADE_ALLOWED) != 0
       && AccountInfoInteger(ACCOUNT_TRADE_EXPERT) != 0;
}

string TradeModeName()
{
   long m = AccountInfoInteger(ACCOUNT_TRADE_MODE);
   if(m == ACCOUNT_TRADE_MODE_REAL)    return "live";
   if(m == ACCOUNT_TRADE_MODE_CONTEST) return "contest";
   return "demo";
}

// Only symbols that could be gold or a major forex pair are sent.
bool Interesting(string s)
{
   string u = s;
   StringToUpper(u);
   string keys[] = {"XAU", "GOLD", "EUR", "GBP", "JPY", "AUD", "CAD", "CHF", "NZD"};
   for(int k = 0; k < ArraySize(keys); k++)
      if(StringFind(u, keys[k]) >= 0) return true;
   return false;
}

bool IsRobotPosition(long positionId, long &ids[])
{
   for(int k = 0; k < ArraySize(ids); k++)
      if(ids[k] == positionId) return true;
   return false;
}

//--- the check-in body (JSON) --------------------------------------
string BuildBody()
{
   string b = "{";
   b += "\"token\":\"" + Esc(RobotToken) + "\",";
   b += "\"version\":\"" + EA_VERSION + "\",";
   b += "\"info\":{";
   b += "\"login\":\"" + IntegerToString(AccountInfoInteger(ACCOUNT_LOGIN)) + "\",";
   b += "\"server\":\"" + Esc(AccountInfoString(ACCOUNT_SERVER)) + "\",";
   b += "\"broker\":\"" + Esc(AccountInfoString(ACCOUNT_COMPANY)) + "\",";
   b += "\"currency\":\"" + Esc(AccountInfoString(ACCOUNT_CURRENCY)) + "\",";
   b += "\"balance\":" + D(AccountInfoDouble(ACCOUNT_BALANCE), 2) + ",";
   b += "\"equity\":" + D(AccountInfoDouble(ACCOUNT_EQUITY), 2) + ",";
   b += "\"leverage\":" + IntegerToString(AccountInfoInteger(ACCOUNT_LEVERAGE)) + ",";
   b += "\"tradeAllowed\":" + (TradingAllowed() ? "true" : "false") + ",";
   b += "\"hedging\":" + (AccountInfoInteger(ACCOUNT_MARGIN_MODE) == ACCOUNT_MARGIN_MODE_RETAIL_HEDGING ? "true" : "false") + ",";
   b += "\"type\":\"" + TradeModeName() + "\"},";
   // Seconds the broker's server clock is ahead of UTC (deal/position times are server time).
   b += "\"tzOffset\":" + IntegerToString((long)(TimeTradeServer() - TimeGMT())) + ",";

   // The robot's open positions (its magic number only).
   b += "\"positions\":[";
   bool first = true;
   int n = PositionsTotal();
   for(int i = 0; i < n; i++)
   {
      ulong ticket = PositionGetTicket(i);
      if(ticket == 0) continue;
      if(PositionGetInteger(POSITION_MAGIC) != ROBOT_MAGIC) continue;
      string sym = PositionGetString(POSITION_SYMBOL);
      int dg = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      if(!first) b += ",";
      first = false;
      b += "{\"id\":\"" + IntegerToString(PositionGetInteger(POSITION_IDENTIFIER)) + "\""
         + ",\"ticket\":\"" + IntegerToString((long)ticket) + "\""
         + ",\"symbol\":\"" + Esc(sym) + "\""
         + ",\"type\":\"" + (PositionGetInteger(POSITION_TYPE) == POSITION_TYPE_BUY ? "buy" : "sell") + "\""
         + ",\"volume\":" + D(PositionGetDouble(POSITION_VOLUME), 3)
         + ",\"openPrice\":" + D(PositionGetDouble(POSITION_PRICE_OPEN), dg)
         + ",\"sl\":" + D(PositionGetDouble(POSITION_SL), dg)
         + ",\"tp\":" + D(PositionGetDouble(POSITION_TP), dg)
         + ",\"profit\":" + D(PositionGetDouble(POSITION_PROFIT) + PositionGetDouble(POSITION_SWAP), 2)
         + ",\"comment\":\"" + Esc(PositionGetString(POSITION_COMMENT)) + "\""
         + ",\"magic\":" + IntegerToString(PositionGetInteger(POSITION_MAGIC))
         + ",\"time\":" + IntegerToString((long)PositionGetInteger(POSITION_TIME)) + "}";
   }
   b += "],";

   // Deals of the robot's positions over the last 4 days: the opening deal
   // carries the robot's magic number; the closing one (stop loss, take
   // profit, by hand) is found by its position id.
   b += "\"deals\":[";
   first = true;
   if(HistorySelect(TimeCurrent() - 4 * 86400, TimeCurrent() + 3600))
   {
      int dn = HistoryDealsTotal();
      long ids[];
      for(int i = 0; i < dn; i++)
      {
         ulong dt = HistoryDealGetTicket(i);
         if(dt == 0) continue;
         if(HistoryDealGetInteger(dt, DEAL_MAGIC) == ROBOT_MAGIC && HistoryDealGetInteger(dt, DEAL_ENTRY) == DEAL_ENTRY_IN)
         {
            int sz = ArraySize(ids);
            ArrayResize(ids, sz + 1);
            ids[sz] = HistoryDealGetInteger(dt, DEAL_POSITION_ID);
         }
      }
      int sent = 0;
      for(int i = dn - 1; i >= 0 && sent < 400; i--)
      {
         ulong dt = HistoryDealGetTicket(i);
         if(dt == 0) continue;
         long pid = HistoryDealGetInteger(dt, DEAL_POSITION_ID);
         if(!IsRobotPosition(pid, ids)) continue;
         long entry = HistoryDealGetInteger(dt, DEAL_ENTRY);
         if(!first) b += ",";
         first = false;
         sent++;
         b += "{\"positionId\":\"" + IntegerToString(pid) + "\""
            + ",\"entry\":\"" + (entry == DEAL_ENTRY_IN ? "in" : "out") + "\""
            + ",\"profit\":" + D(HistoryDealGetDouble(dt, DEAL_PROFIT) + HistoryDealGetDouble(dt, DEAL_SWAP) + HistoryDealGetDouble(dt, DEAL_COMMISSION), 2)
            + ",\"price\":" + D(HistoryDealGetDouble(dt, DEAL_PRICE), 6)
            + ",\"time\":" + IntegerToString((long)HistoryDealGetInteger(dt, DEAL_TIME)) + "}";
      }
   }
   b += "],";

   // Prices and contract details of the symbols the robot watches.
   b += "\"quotes\":{";
   first = true;
   for(int w = 0; w < ArraySize(g_watch); w++)
   {
      string s = g_watch[w];
      if(s == "") continue;
      SymbolSelect(s, true);
      MqlTick tk;
      if(!SymbolInfoTick(s, tk)) continue;
      int dg = (int)SymbolInfoInteger(s, SYMBOL_DIGITS);
      if(!first) b += ",";
      first = false;
      b += "\"" + Esc(s) + "\":{\"bid\":" + D(tk.bid, dg) + ",\"ask\":" + D(tk.ask, dg)
         + ",\"tickSize\":" + D(SymbolInfoDouble(s, SYMBOL_TRADE_TICK_SIZE), 8)
         + ",\"tickValueLoss\":" + D(SymbolInfoDouble(s, SYMBOL_TRADE_TICK_VALUE_LOSS), 8)
         + ",\"minVolume\":" + D(SymbolInfoDouble(s, SYMBOL_VOLUME_MIN), 3)
         + ",\"maxVolume\":" + D(SymbolInfoDouble(s, SYMBOL_VOLUME_MAX), 3)
         + ",\"volumeStep\":" + D(SymbolInfoDouble(s, SYMBOL_VOLUME_STEP), 3)
         + ",\"digits\":" + IntegerToString(dg)
         + ",\"contractSize\":" + D(SymbolInfoDouble(s, SYMBOL_TRADE_CONTRACT_SIZE), 2) + "}";
   }
   b += "}";

   // The broker's symbol names, so TradeMind can match XAUUSD to XAUUSDm, GOLD...
   if(g_sendSymbols)
   {
      b += ",\"symbols\":[";
      int total = SymbolsTotal(false);
      int cnt = 0;
      for(int i = 0; i < total && cnt < 1500; i++)
      {
         string s = SymbolName(i, false);
         if(!Interesting(s)) continue;
         if(cnt > 0) b += ",";
         b += "\"" + Esc(s) + "\"";
         cnt++;
      }
      b += "]";
   }
   b += "}";
   return b;
}

//--- HTTP ------------------------------------------------------------
bool Post(string path, string body, string &response)
{
   char data[], result[];
   string headers = "Content-Type: application/json\r\n";
   string resultHeaders;
   int len = StringToCharArray(body, data, 0, WHOLE_ARRAY, CP_UTF8);
   if(len > 0) ArrayResize(data, len - 1); // drop the terminating zero
   ResetLastError();
   int code = WebRequest("POST", ServerURL + path, headers, 20000, data, result, resultHeaders);
   if(code == -1)
   {
      int err = GetLastError();
      if(err == 4014)
         g_status = "Allow WebRequest: Tools > Options > Expert Advisors > tick 'Allow WebRequest' and add " + ServerURL;
      else
         g_status = "Can't reach TradeMind (error " + IntegerToString(err) + "), retrying...";
      return false;
   }
   response = CharArrayToString(result, 0, WHOLE_ARRAY, CP_UTF8);
   if(code != 200)
   {
      g_status = "TradeMind: " + response;
      return false;
   }
   return true;
}

//--- check-in ----------------------------------------------------------
void Sync()
{
   string resp;
   if(!Post("/sync", BuildBody(), resp)) { ShowStatus(); return; }
   g_sendSymbols = false;
   g_lastOk = TimeLocal();
   g_status = "Connected to TradeMind";
   string lines[];
   int n = StringSplit(resp, '\n', lines);
   for(int i = 0; i < n; i++)
   {
      string ln = lines[i];
      StringTrimLeft(ln);
      StringTrimRight(ln);
      if(ln == "") continue;
      if(ln == "WATCH") ArrayResize(g_watch, 0);
      else if(StringFind(ln, "WATCH ") == 0)
      {
         ArrayResize(g_watch, 0);
         string w = StringSubstr(ln, 6);
         if(w != "") StringSplit(w, ',', g_watch);
      }
      else if(ln == "SENDSYMBOLS") g_sendSymbols = true;
      else if(StringFind(ln, "POLL ") == 0)
      {
         int p = (int)StringToInteger(StringSubstr(ln, 5));
         if(p >= 2 && p != g_poll) { g_poll = p; EventKillTimer(); EventSetTimer(g_poll); }
      }
      else if(StringFind(ln, "CMD ") == 0) Execute(StringSubstr(ln, 4));
      else if(StringFind(ln, "ERROR") == 0) g_status = ln;
   }
   ShowStatus();
}

//--- one robot order -------------------------------------------------
void Execute(string cmd)
{
   string f[];
   int n = StringSplit(cmd, '|', f);
   if(n < 3) return;
   string id = f[0];
   string kind = f[1];
   bool ok = false;
   string code = "", msg = "", posId = "", orderId = "";

   if(kind == "OPEN" && n >= 8)
   {
      string sym = f[2];
      int dir = (int)StringToInteger(f[3]);
      double vol = StringToDouble(f[4]);
      SymbolSelect(sym, true);
      int dg = (int)SymbolInfoInteger(sym, SYMBOL_DIGITS);
      double sl = NormalizeDouble(StringToDouble(f[5]), dg);
      double tp = NormalizeDouble(StringToDouble(f[6]), dg);
      string comment = f[7];
      trade.SetTypeFillingBySymbol(sym);
      if(!TradingAllowed())
      {
         code = "TRADING_DISABLED";
         msg = "Algo Trading is switched off in MT5";
      }
      else
      {
         bool sent = (dir == 1) ? trade.Buy(vol, sym, 0.0, sl, tp, comment) : trade.Sell(vol, sym, 0.0, sl, tp, comment);
         uint rc = trade.ResultRetcode();
         ok = sent && (rc == TRADE_RETCODE_DONE || rc == TRADE_RETCODE_PLACED || rc == TRADE_RETCODE_DONE_PARTIAL);
         code = IntegerToString(rc);
         msg = trade.ResultRetcodeDescription();
         if(ok)
         {
            orderId = IntegerToString((long)trade.ResultOrder());
            ulong deal = trade.ResultDeal();
            if(deal > 0 && HistoryDealSelect(deal)) posId = IntegerToString(HistoryDealGetInteger(deal, DEAL_POSITION_ID));
            if(posId == "" || posId == "0") posId = orderId; // the opening order's ticket is the position id
         }
      }
   }
   else if(kind == "CLOSE")
   {
      ulong ticket = (ulong)StringToInteger(f[2]);
      if(!PositionSelectByTicket(ticket))
      {
         ok = true;
         code = "ALREADY_CLOSED";
         msg = "position already closed";
      }
      else
      {
         bool sent = trade.PositionClose(ticket);
         uint rc = trade.ResultRetcode();
         ok = sent && (rc == TRADE_RETCODE_DONE || rc == TRADE_RETCODE_PLACED || rc == TRADE_RETCODE_DONE_PARTIAL);
         code = IntegerToString(rc);
         msg = trade.ResultRetcodeDescription();
      }
   }
   else return;

   string body = "{\"token\":\"" + Esc(RobotToken) + "\",\"id\":\"" + Esc(id) + "\",\"ok\":" + (ok ? "true" : "false")
      + ",\"code\":\"" + Esc(code) + "\",\"message\":\"" + Esc(msg) + "\",\"positionId\":\"" + Esc(posId)
      + "\",\"orderId\":\"" + Esc(orderId) + "\"}";
   string resp;
   Post("/result", body, resp);
   Print("TradeMind Robot: ", kind, " ", f[2], " -> ", (ok ? "OK " : "FAILED "), code, " ", msg);
}

void ShowStatus()
{
   string last = (g_lastOk > 0) ? TimeToString(g_lastOk, TIME_DATE | TIME_SECONDS) : "never";
   string warn = TradingAllowed() ? "" : "\n!! Algo Trading is OFF -- press the Algo Trading button in the toolbar";
   Comment("TradeMind Robot EA ", EA_VERSION, "\n", g_status, "\nLast check-in: ", last,
           "\nWatching ", IntegerToString(ArraySize(g_watch)), " symbol(s)", warn);
}
//+------------------------------------------------------------------+
