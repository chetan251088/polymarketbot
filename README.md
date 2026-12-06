# PolyPulse — Modular HFT Polymarket, Perpetuals & AI Self-Learning Command Center

PolyPulse is a full-stack, ultra-low-latency trading engine and institutional terminal that combines your Polymarket BTC scalping workflow with **Hummingbot V2's Controller → Executor architecture**, **Freqtrade's Protections & interactive Telegram RPC**, a **Perpetual Futures + Polymarket Delta-Hedge Desk**, and an **Asynchronous AI Self-Learning Lab** powered by **OpenRouter** or **Gemini**.

---

## What It Does (In Simple Terms)

### 1. Ultra-Fast Live Market Pipeline (Sub-Millisecond Hot Loop)
- **9 Live Data Feeds**: Streams real-time prices from **5 independent BTC spot exchanges** (**Binance Spot**, **Coinbase**, **Bybit**, **OKX**, **Kraken**), **Binance USD-M Perpetuals** (`BTC-PERP`, `ETH-PERP`, `SOL-PERP`), **Polymarket Gamma**, **Polymarket CLOB REST**, and **Polymarket CLOB L2 WebSocket** (`wss://ws-subscriptions-clob.polymarket.com/ws/market`) into zero-allocation Float64 ring buffers.
- **BTC 5m Microsecond Arbitrage & Sub-Second Dynamic Reversal Engine**: Evaluates 5-venue sub-second quorum consensus + 250ms/1s spot impulses + Perp CVD/basis on every incoming exchange tick (`<100µs`), sniping lagging Polymarket 5m quotes via IOC and atomically reversing (`YES <-> NO`) open positions in a fraction of a second on strike crosses, multi-exchange quorum snaps, or Perp CVD flips.
- **Maker-First Post-Only Smart Order Router (`Pipeline` Tab)**: Routes non-urgent signals as resting Post-Only Maker limit quotes 1 tick inside the spread to earn maker rebates and save taker fees, with **Adverse Selection Auto-Cancel** (~400–650ms) whenever BTC spot moves sharply against the quote. Urgent arb/gamma/sniper signals route immediately as IOC Taker orders.
- **Slippage & Latency Decay Attribution**: Every fill records order type (`MAKER_POST_ONLY` vs `IOC_TAKER`), expected vs. actual fill price, slippage in bps, execution latency in µs, and maker rebate / taker fee, flagging `SLIPPAGE_BLEED` in the journal.
- **3-Plane Zero-Blocking Speed Architecture**:
  1. **Hot Plane (<1ms)**: Evaluates all 13 strategies, Maker-First router fills, risk gates, AI Mistake Guardrails, and TripleBarrier exits synchronously in memory with **zero network calls and zero `eval()`**.
  2. **Cold Broadcast & Persistence Plane**: Pushes dashboard snapshots over WebSocket, sends Telegram alerts, and atomically persists Trade Journals, Guardrails, Proposals, and Shadow Tournament strategies to `./data/polypulse-memory.json` with **`0µs` hot-loop blocking**.
  3. **Async AI Learning Plane (`0µs` hot-loop blocking)**: Runs two-stage Proposer + Risk Critic post-mortems in the background so AI never impacts live feeds or order speed.

### 2. Thirteen Modular Strategy Controllers
Every controller routes approved signals through the **Maker-First Smart Order Router** into autonomous **TripleBarrier PositionExecutors** (Take Profit, Stop Loss, Dynamic Trailing Stop, and Vertical Time Limit):

| Controller | Origin | What It Looks For |
| :--- | :--- | :--- |
| **Apex 6-Factor Microstructure Scalper (Flagship)** | Apex Quant Engine | Combines 6 weighted crypto signals: Perp-Spot lead basis, 10s/30s Taker CVD flow, liquidation cascades/exhaustion, OFI + acceleration, volatility squeeze/trend, and funding rate crowding |
| **Perp-Polymarket Basis & Delta-Hedge Arb** | Perp + Polymarket | Trades perp-vs-spot dislocations on Polymarket 5m/15m binaries and pairs directional Polymarket exposure with automatic isolated `BTC-PERP` delta hedges |
| **Cross-Asset Lead-Lag Scalper** | Institutional Quant | Front-runs lagging `ETH-PERP`, `SOL-PERP`, and lagging crypto Polymarket contracts on confirmed BTC spot/perp CVD & basis breakouts |
| **Funding Rate Carry & Crowding Fade** | Institutional Quant | Harvests extreme perpetual funding APR (`>= +30%` / `<= -20%`) on low-leverage carry positions while fading overcrowded retail positioning on Polymarket |
| **Pre-Resolution Gamma Scalper** | Polymarket HFT | Activates strictly in the final `12s–92s` of 5m/15m BTC windows inside the high-gamma pin zone (`< 18 bps` from `priceToBeat`) on confirmed spot velocity + CVD crossings |
| **BTC 5m/15m Latency Scalp** | Upgraded Repo | Multi-exchange BTC spot velocity & distance to `priceToBeat` vs. lagging Polymarket CLOB odds |
| **PMM Dynamic (Avellaneda-Stoikov)** | Hummingbot V2 | NATR-scaled spread quoting with inventory skew and VPIN toxicity shield |
| **XEMM & Yes/No Parity Arb** | Cross-Venue Arb | Structural `YES_ask + NO_ask < $1.00` arbitrage + 5m vs. 15m cross-window divergence |
| **OFI Microstructure Momentum** | Microstructure V2 | Multi-level CLOB order book depth imbalance and aggressive sweep detection |
| **News & Sentiment Event Sniper** | Event Engine | Rapid odds repricing capture on liquidation sweeps and operator catalysts |
| **MACD + Bollinger V1** | Hummingbot V2 | MACD histogram crossover confirmed by Bollinger Band %B breakout |
| **Supertrend + RSI Confluence** | Freqtrade Core | Supertrend + EMA(5/15) trend alignment filtered by Wilder RSI-14 |
| **Grid Strike Mean Reversion** | Hummingbot V2 | Fades extreme probability overshoots as independent TripleBarrier legs |

### 3. Perpetual Futures & Polymarket Delta-Hedge Desk (`Apex & Perps` Tab)
- **Live Perpetuals Tape**: Real-time Mark/Index prices, Perp-Spot basis (bps), 8h funding rate & annualized APR, 10s/30s aggressive Taker CVD, and live liquidation tape for `BTC-PERP`, `ETH-PERP`, and `SOL-PERP`.
- **Isolated-Margin Execution**: Open manual, Apex auto-scalped, Cross-Asset Lead-Lag, or 3x Funding Carry leveraged longs/shorts (`1x–25x`) with automatic liquidation price, pro-rata funding accrual, ROE take-profit, stop-loss, and trailing stops.
- **Cross-Venue Delta Neutrality**: Tracks your combined Polymarket BTC binary delta + `BTC-PERP` delta and automatically hedges net directional risk when enabled.

### 4. AI Self-Learning, Stage-2 Risk Critic & Shadow Tournament (`AI Learning` Tab)
Designed to **learn from mistakes, persist memory across restarts, and graduate proven strategies automatically** with `0µs` hot-loop blocking:
- **Durable Atomic Disk Persistence (`data/polypulse-memory.json`)**: Trade Journals, armed Mistake Guardrails, Strategy Rework Proposals, Shadow Tournament strategies, and Router/Learning configs automatically hydrate on boot and flush asynchronously via atomic write-and-rename.
- **Stage-2 Multi-Model Ensemble Risk Critic**: Every AI learning cycle runs a Proposer model (e.g., `Claude 3.7 Sonnet`) followed by an adversarial Stage-2 Risk Critic model (e.g., `DeepSeek R1` via OpenRouter or Gemini critic pass) that scores proposals (`0–100`), audits for overfitting/win-blocking, and vetoes weak rules before they reach the operator.
- **Walk-Forward Shadow Tournament**: AI-synthesized zero-`eval()` strategies compete live in shadow mode with real-time **Sharpe Ratio**, **Max Drawdown**, and **Win Rate** scoring—automatically graduating winners (`QUALIFYING -> PROMOTED_LIVE`) once sample/Sharpe/WR gates pass, and pruning chronic losers (`ELIMINATED`).
- **Automatic Trade Journal & Slippage Attribution**: Every closed trade logs entry microstructure, execution mode (`MAKER`/`IOC`), slippage bps, execution latency µs, and failure classification (`TOXIC_ADVERSE`, `SLIPPAGE_BLEED`, `SPREAD_DRAG`, `TIME_DECAY`, `WHIPSAW`, `STOP_LOSS`).
- **Anti-Repeat Guardrails & 1-Click Rollback Reworks**: Pure-numeric veto rules run in `~1–5µs` with Counterfactual Replay proof, and all parameter reworks support instant rollback.

### 5. Risk Protections, Glass-Box Reasoning & Telegram RPC
- **Freqtrade Protections (`Risk & Locks` Tab)**: `StoplossGuard`, `MaxDrawdown`, `CooldownPeriod`, `ExposureCap`, and `ToxicityShield` with live lock countdowns and instant unlock controls.
- **Trade Reasoning Inspector (`Pipeline` Tab & Clickable Rows)**: Inspect why every trade opened—or why a signal was blocked—plus live Smart Order Router execution quality and resting Post-Only quotes.
- **Master Control Switch**: Arm Engine, Stop-Entry Drain (`/stopbuy`), Standby, Flatten All, or 2-step Emergency Kill Switch.
- **Interactive Telegram Bot RPC (`Telegram` Tab)**: 34 two-way commands with native Telegram `/` menu registration and clickable inline buttons—including `/router`, `/apex`, `/perp`, `/perplong`, `/perpshort`, `/perpclose`, `/learn`, `/learn run`, `/status`, `/profit`, `/strategies`, `/why`, `/forceenter`, `/locks`, `/stopbuy`, and `/kill`.

---

## Quick Start & Server Secrets

All API keys and private credentials are read **server-side only** from environment variables (never entered into the browser UI). Add any of these in **Settings -> Secrets** (or your local `.env` based on `.env.example`):

| Secret | Purpose |
| :--- | :--- |
| `OPENROUTER_API_KEY` | Enables OpenRouter multi-model AI learning (Claude, DeepSeek R1/V3, o3-mini, GPT-4o, Qwen, Llama, or custom slugs) |
| `OPENROUTER_MODEL` | Optional default OpenRouter model slug (defaults to `anthropic/claude-3.7-sonnet`) |
| `GEMINI_API_KEY` | Enables Direct Gemini AI learning fallback (`gemini-4-hydrogen`) |
| `TELEGRAM_BOT_TOKEN` | Connects your live Telegram bot (from `@BotFather`) and auto-registers the native `/` command menu |
| `TELEGRAM_CHAT_ID` | Locks Telegram commands and real-time trade alerts to your chat ID |
| `AGENT_API_TOKEN` | Secures `/api/agent/*` with constant-time `Authorization: Bearer` auth for remote VPS Hermes Agent control |
| `HEADLESS_MODE` | Set `"true"` (or run `npm run headless`) to disable UI/Vite/Dashboard WS for bare-metal HFT speed |

### Local & Bare-Metal VPS Headless Commands
```bash
npm install
npm run headless        # Ultra-fast bare-metal Headless Daemon (Zero UI, Zero Vite, Zero Dashboard WS)
npm run headless:stdio  # Bare-metal Headless Daemon + direct stdin/stdout NDJSON IPC for Hermes Agent
npm run cli -- pulse    # Hermes CLI: compact ~1KB JSON pulse (also: enter, flip, arm, kill, config, watch)
npm run dev             # Full UI + Engine mode whenever you want to inspect the dashboard
npm run build && npm start
```

### Remote VPS + Hermes Agent Deployment
- **`deploy/polypulse-headless.service`**: Ready-to-use `systemd` service file running `headless.ts` at high CPU priority (`Nice=-10`) bound to `127.0.0.1` by default.
- **`deploy/hermes-skill.md`**: Drop-in tool & CLI operating manual for your Hermes Agent covering `GET /api/agent/manifest`, `GET /api/agent/pulse`, `GET /api/agent/stream` (SSE), `POST /api/agent/exec`, and `npm run cli`.

---

## Enabling Real Live Polymarket Execution

By default, PolyPulse runs in **Paper Live-Feed Mode** against live market data with zero risk to real funds. To enable real order signing via Polymarket's official CLOB SDK (`@polymarket/clob-client`), add these **server-side Secrets only**:

1. **`POLYMARKET_PRIVATE_KEY`** — 64-hex Polygon wallet private key used for EIP-712 CLOB signing and L2 credential derivation.
2. **`POLYMARKET_FUNDER_ADDRESS`** — Your Polymarket proxy/funder Polygon wallet holding `USDC.e`.
3. **`POLYMARKET_SIGNATURE_TYPE`** — `0` = Direct EOA wallet (MetaMask), `1` = Email / Magic Proxy wallet, `2` = Browser / Gnosis Safe Proxy wallet.
4. **Optional Pre-Derived L2 Keys** — `POLYMARKET_API_KEY`, `POLYMARKET_API_SECRET`, `POLYMARKET_API_PASSPHRASE`.
5. **Checklist Before Setting `POLYMARKET_LIVE_TRADING="true"`**:
   - Fund your Polygon wallet with `USDC.e` and a small amount of `POL` (MATIC) for one-time token approvals.
   - Verify CLOB authentication, balance, and regional eligibility via `/clob` in Telegram or `GET /api/clob/verify`.
   - Confirm strict `ExposureCap` and `MaxDrawdown` limits in **Risk & Locks** first.
