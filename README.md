# TradeMind AI

**Live:** <https://trade-mind-ai-seven.vercel.app>
**Part of my portfolio:** <https://portfolio-seven-dun-d8pz65t7l6.vercel.app>

An AI-powered forex/crypto trading journal and signal platform. AI-generated
intraday trade signals are fused from live market data, price-action
momentum, and retrieval-augmented generation over the trader's own uploaded
books and chart screenshots (vector search over MongoDB Atlas). Includes a
Chrome extension for auto-trading on Pocket Option and native Android/iOS
apps built with Capacitor.

## Stack

- **Frontend:** React 19, Vite, Tailwind CSS 4
- **Backend:** Express 5, MongoDB (Mongoose)
- **AI:** Groq (signal generation, Ask AI with tool-calling), Gemini Vision (chart screenshot analysis), local embeddings + RAG
- **Mobile:** Capacitor (Android/iOS), Chrome MV3 extension

## Auto Trading Robot

Page: `/robot`. Traders connect an MT4/MT5 account (login, password, broker server; live or demo) through
[MetaApi](https://metaapi.cloud) cloud terminals, or a paper account, tick strategies and symbols, set the risk,
and the server trades for them (`frontend/backend/services/robot/`).

- 35 strategies (`services/robot/strategies.js`) on gold and 7 major forex pairs, each backtested per symbol on
  Dukascopy 15m data: `npm run backtest:robot -- <dataDir>` writes `data/robotBacktests.json`, which the page shows
  next to every checkbox; only combinations that passed trade unless "Allow untested" is on.
- Risk: % or fixed amount per trade (lots from the stop distance), max lot, max open trades, max per symbol,
  daily loss limit, news filter; live accounts need an explicit confirmation.
- Free alternative, EA bridge: the trader runs `frontend/src/data/TradeMind_Robot_EA.mq5` (downloaded from the page with
  the account's token) in their own MT5; it checks in with `/api/robot-ea/sync` every 5 s and executes the robot's orders.
- Env: `METAAPI_TOKEN` (for cloud broker logins), `METAAPI_REGION` (optional). Passwords go to MetaApi only.
- Tests: `cd frontend/backend && npm test`.

## Project structure

- `frontend/` — React app + `frontend/backend/` Express API
- `browser-extension/` — Pocket Option auto-trading Chrome extension
- `.github/workflows/` — Android CI (GitHub Actions)
- `codemagic.yaml` — iOS CI (Codemagic)
