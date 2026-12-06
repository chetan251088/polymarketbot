# PolyPulse — Ultra-Low-Latency Polymarket, Perpetuals & Headless HFT Engine

**PolyPulse** is a modular, sub-millisecond crypto trading engine built for **Polymarket 5m/15m BTC Up/Down microsecond arbitrage**, **Perpetual Futures scalping & delta-hedging**, and **asynchronous AI self-learning**.

You can run it in two ways:
1. **Bare-Metal Headless VPS Mode** (`npm run headless` or `npm run headless:stdio`) — **zero UI, zero Vite, zero dashboard WebSocket overhead**, designed to live on a remote Linux VPS and be controlled at full speed by an autonomous **Hermes Agent** via HTTP/SSE, CLI, or direct stdin/stdout pipe.
2. **Full Interactive Dashboard Mode** (`npm run dev` or `npm run build && npm start`) — opens the browser command center whenever you want to inspect live feeds, trade reasoning, perpetuals, AI learning, risk locks, or Telegram controls.

---

## Table of Contents

1. [Architecture: 3-Plane Zero-Blocking Speed Design](#1-architecture-3-plane-zero-blocking-speed-design)
2. [9 Live Market Data Feeds](#2-9-live-market-data-feeds)
3. [BTC 5-Minute Microsecond Arbitrage & Dynamic Sub-Second Flip Engine](#3-btc-5-minute-microsecond-arbitrage--dynamic-sub-second-flip-engine)
4. [Bare-Metal Headless VPS Mode & Hermes Agent Control Plane](#4-bare-metal-headless-vps-mode--hermes-agent-control-plane)
5. [Maker-First Post-Only Smart Order Router & Slippage Attribution](#5-maker-first-post-only-smart-order-router--slippage-attribution)
6. [13 Modular Strategy Controllers](#6-13-modular-strategy-controllers)
7. [Perpetual Futures & Polymarket Delta-Hedge Desk](#7-perpetual-futures--polymarket-delta-hedge-desk)
8. [AI Self-Learning, Stage-2 Risk Critic, Shadow Tournament & Disk Memory](#8-ai-self-learning-stage-2-risk-critic-shadow-tournament--disk-memory)
9. [Risk Protections, Dashboard Tabs & Interactive Telegram Bot RPC](#9-risk-protections-dashboard-tabs--interactive-telegram-bot-rpc)
10. [Environment Variables & Server Secrets](#10-environment-variables--server-secrets)
11. [Enabling Real Live Polymarket Execution](#11-enabling-real-live-polymarket-execution)

---

## 1. Architecture: 3-Plane Zero-Blocking Speed Design

Live feed processing and order speed are strictly isolated from UI rendering, disk writes, and AI inference:

1. **Hot Plane (Sub-Millisecond, In-Memory)**
   - Runs synchronously on every incoming exchange tick (`<1ms` hot loop; BTC 5m micro-arb decisions in microseconds).
   - Uses pre-allocated `Float64Array` ring buffers with **zero network calls, zero disk I/O, and zero `eval()`**.
   - Evaluates the BTC 5m Micro-Arb & Dynamic Flip Engine, all 13 Strategy Controllers, AI Mistake Guardrails, Maker-First Smart Order Router, Risk Protections, and TripleBarrier exits.
2. **Cold Broadcast & Persistence Plane (`0µs` Hot-Loop Blocking)**
   - In UI mode, pushes dashboard snapshots over WebSocket. In Headless mode, dashboard broadcasting is completely disabled.
   - Atomically persists Trade Journals, armed AI Guardrails, Strategy Rework Proposals, Shadow Tournament strategies, and Router/Learning settings to `./data/polypulse-memory.json` via async write-and-rename.
   - Dispatches Telegram alerts and Hermes SSE push events asynchronously.
3. **Async AI Learning Plane (`0µs` Hot-Loop Blocking)**
   - Runs two-stage Proposer + Risk Critic trade post-mortems in the background via **OpenRouter** or **Gemini**, so AI analysis never slows down live feeds or order execution.

---

## 2. 9 Live Market Data Feeds

PolyPulse streams 9 independent live feeds simultaneously so Polymarket 5m/15m decisions are made off real multi-venue consensus rather than a single slow price feed:

| Feed Group | Sources | What It Measures |
| :--- | :--- | :--- |
| **5 Live BTC Spot WebSockets** | **Binance Spot**, **Coinbase**, **Bybit**, **OKX**, **Kraken** | Fastest tick venue, `250ms` & `1s` spot impulses (`$`), live multi-exchange direction quorum (`0/5` to `5/5`), and outlier-resistant consensus mid price |
| **Perpetual Futures Stream** | **Binance USD-M Perps** (`BTC-PERP`, `ETH-PERP`, `SOL-PERP`) | Mark/Index prices, Perp-Spot basis (bps), 8h funding rate & APR, 10s/30s aggressive Taker CVD, and live liquidation tape |
| **Polymarket Market Discovery** | **Polymarket Gamma API** | Active 5-minute & 15-minute BTC Up/Down windows, `priceToBeat` strike, countdown timers, and token IDs |
| **Polymarket Order Book (REST + WS)** | **Polymarket CLOB REST** + **Polymarket CLOB L2 WebSocket** (`wss://ws-subscriptions-clob.polymarket.com/ws/market`) | Real-time Level-2 bid/ask depth, mid/spread, order book imbalance (OFI), and stale-quote detection |

---

## 3. BTC 5-Minute Microsecond Arbitrage & Dynamic Sub-Second Flip Engine

For Polymarket **BTC Up/Down 5-minute** markets, the edge comes from detecting when 5 live spot exchanges + perpetual orderflow have already moved while Polymarket's CLOB ask price is still lagging by milliseconds—and reversing direction immediately if flow snaps against an open leg.

### How It Works
1. **Sub-Millisecond Fair Probability**: On every incoming exchange tick, the engine computes fair `UP (YES)` probability from strike distance (`priceToBeat`), time-to-expiry gamma, 5-exchange quorum consensus, `250ms`/`1s` spot impulse, and `BTC-PERP` basis + 10s Taker CVD.
2. **Stale-CLOB IOC Sniping**: When at least `minVenueQuorum` exchanges agree on direction and net edge (after modeled IOC fee) exceeds `minMicroEdgePct`, the engine fires an immediate IOC entry into the lagging `YES` or `NO` ask.
3. **Fraction-of-a-Second Atomic Dynamic Reversal (`YES <-> NO`)**: If an open BTC 5m leg is caught by a sudden market reversal, the engine atomically closes the wrong side and opens the opposite side in under a millisecond—triggered by any of:
   - **`STRIKE_CROSS`** — Multi-venue BTC spot crosses the 5m `priceToBeat` strike against the open side.
   - **`QUORUM_SNAP`** — `>= minVenueQuorum` exchanges snap sharply (`>= flipImpulseUsd` in 250ms/1s) against the open position.
   - **`PERP_CVD_FLIP`** — Aggressive perpetual Taker CVD and fair probability shift (`>= flipProbShiftPct`) reverse against the open leg.
   - **`AGENT_OVERRIDE`** — Instant manual or Hermes Agent forced flip (`flip_5m` / `npm run cli -- flip` / `POST /api/micro-arb/flip`).

### Anti-Whipsaw & Tuning Parameters (Editable Live via CLI, API, or `Pipeline` Tab)

| Parameter | Default | Purpose |
| :--- | :--- | :--- |
| `enabled` | `true` | Enable/disable BTC 5m micro-arb sniping |
| `dynamicFlipEnabled` | `true` | Enable/disable automatic sub-second `YES <-> NO` reversals |
| `minVenueQuorum` | `3` (range `2–5`) | Minimum number of live spot exchanges that must agree on tick direction |
| `minMicroEdgePct` | `0.011` (`1.1%`) | Minimum net lag edge over stale Polymarket CLOB ask after fees |
| `entryCooldownMs` | `650` ms | Minimum gap between micro-arb entries |
| `minFlipIntervalMs` | `550` ms | Minimum time between flips to block rapid whipsaw churn |
| `flipImpulseUsd` | `$16` | Sub-second BTC spot dollar snap against position required to trigger a flip |
| `flipProbShiftPct` | `0.055` (`5.5%`) | Fair-probability shift against open side that triggers a dynamic flip |
| `maxFlipsPerWindow` | `4` (range `1–12`) | Maximum flips allowed inside a single 5-minute window to cap fee drag |
| `maxSizeUsd` | `$350` | Maximum notional size per micro-arb / flip leg |

---

## 4. Bare-Metal Headless VPS Mode & Hermes Agent Control Plane

PolyPulse includes a dedicated bare-metal entrypoint (`headless.ts`) so your remote VPS dedicates 100% of CPU and network I/O to live feeds, microsecond decisions, and agent control—with **no Vite dev server, no React/static file serving, and no 350ms dashboard WebSocket serialization**.

### Runtime Modes

```bash
npm install

# 1. Bare-Metal Headless Daemon (Fastest — Zero UI, Zero Vite, Zero Dashboard WS)
npm run headless

# 2. Zero-TCP Stdio IPC Mode (Direct stdin/stdout NDJSON pipe for local Hermes Agent)
npm run headless:stdio

# 3. Full Dashboard + Engine Mode (Whenever YOU want to open the UI and check charts)
npm run dev
# Or production UI + Engine:
npm run build && npm start
```

> You can also run `server.ts` in headless mode by setting `HEADLESS_MODE=true` in `.env` or passing `--headless`.

### Security Model (Remote VPS)
- By default, `headless.ts` binds strictly to **`127.0.0.1:3000`** so only local processes (like your Hermes Agent on the same VPS) can reach it.
- Set **`AGENT_API_TOKEN`** to a strong random secret in `.env` to require constant-time (`crypto.timingSafeEqual`) authentication on every `/api/agent/*` and headless control endpoint:
  ```http
  Authorization: Bearer <AGENT_API_TOKEN>
  ```
- Only set `HEADLESS_HOST=0.0.0.0` if Hermes connects from another machine (and always keep `AGENT_API_TOKEN` set, ideally behind Tailscale/WireGuard or TLS).

### Hermes Agent HTTP / SSE Endpoints

| Method & Endpoint | Description |
| :--- | :--- |
| `GET /api/health` | Lightweight health & mode check (`headlessMode`, uptime, auth flag) |
| `GET /api/agent/manifest` | Machine-readable tool discovery schema listing all endpoints, parameters, and actions |
| `GET /api/agent/pulse` | Ultra-compact (~1–3KB) JSON state snapshot: 5-exchange spot prices, quorum count & direction, 250ms/1s impulses, `BTC-PERP` basis & 10s CVD, BTC 5m strike/asks/fair prob/edge, open positions, recent flips, and active risk locks |
| `GET /api/agent/stream` | Real-time Server-Sent Events (SSE) stream pushing `dynamic_flip`, `micro_entry`, `alert`, and 250ms `pulse` updates immediately |
| `POST /api/agent/exec` | Zod-validated unified tool bus for every trading, flipping, strategy, perp, router, risk, and AI learning action |
| `PATCH /api/micro-arb/config` | Directly patch BTC 5m micro-arb & dynamic flip parameters |
| `POST /api/micro-arb/flip` | Directly trigger an atomic BTC 5m `YES <-> NO` reversal |

### Supported `POST /api/agent/exec` Actions (20 Actions)
- **State & Lifecycle**: `pulse`, `arm`, `disarm`, `stop_entry`, `kill`, `reset_kill`
- **BTC 5m Micro-Arb & Execution**: `enter_5m`, `flip_5m`, `close_position`, `flatten_all`, `set_micro_arb`
- **Strategies & Smart Router**: `toggle_strategy`, `update_router`
- **Perpetual Futures**: `perp_open`, `perp_close`, `perp_flatten`
- **Risk, AI & Ops**: `unlock_risk`, `learn_run`, `flush_disk`, `telegram_cmd`

### Zero-TCP `--stdio` NDJSON Mode
When launched via `npm run headless:stdio` (or `HEADLESS_STDIO=true`), Hermes can write one JSON command per line to `stdin` (same schema as `/api/agent/exec`, plus optional `"id"` correlation field) and read instant JSON responses and real-time `dynamic_flip` / `alert` events on `stdout` with zero HTTP overhead:
```json
{"id":"1","action":"pulse"}
{"id":"2","action":"enter_5m","side":"YES","sizeUsd":250}
{"id":"3","action":"flip_5m","reason":"quorum_reversal"}
```

### Zero-Dependency Hermes CLI (`scripts/polypulse-cli.ts`)
Point `POLYPULSE_URL` (default `http://127.0.0.1:3000`) and `AGENT_API_TOKEN` in `.env`, then run:

```bash
# Compact ~1KB JSON pulse (5 spot venues, quorum, 5m edge, positions, flips)
npm run cli -- pulse

# Fetch tool discovery manifest
npm run cli -- manifest

# Instant BTC 5m UP (YES) or DOWN (NO) entry
npm run cli -- enter YES 250
npm run cli -- enter NO 250

# Atomic fraction-of-a-second YES <-> NO dynamic flip (auto-reverses current side or forces target side)
npm run cli -- flip
npm run cli -- flip NO 300

# Live-tune BTC 5m micro-arb & dynamic flip parameters
npm run cli -- config --auto-flip=true --quorum=3 --edge=0.011 --entry-ms=650 --flip-ms=450 --flip-impulse=14 --max-flips=5 --max-size=350

# Toggle any of the 13 strategies on/off
npm run cli -- strategy btc_latency_scalp on
npm run cli -- strategy hb_grid_strike off

# Open a leveraged perpetual leg (symbol, LONG|SHORT, leverage, marginUsd)
npm run cli -- perp BTC-PERP LONG 5 200

# Master controls, AI learning & disk persistence
npm run cli -- arm
npm run cli -- disarm
npm run cli -- stop_entry
npm run cli -- flatten
npm run cli -- kill
npm run cli -- reset_kill
npm run cli -- learn_run
npm run cli -- flush_disk

# Stream live SSE flips, alerts & 250ms pulses
npm run cli -- watch
```

### Remote Linux VPS Deployment (`systemd` + Hermes Skill Kit)
Ready-to-use deployment files live in `/deploy`:
- **`deploy/polypulse-headless.service`**: Production `systemd` unit running `headless.ts` at high CPU priority (`Nice=-10`), high socket limit (`LimitNOFILE=65535`), auto-restart, and loopback binding (`127.0.0.1:3000`).
- **`deploy/hermes-skill.md`**: Drop-in skill / operating manual you can hand directly to your Hermes Agent.

**Quick VPS Setup Steps:**
```bash
# 1. Clone repo to /opt/polypulse on your Linux VPS and install dependencies
git clone <your-repo-url> /opt/polypulse
cd /opt/polypulse
npm install

# 2. Configure environment variables (generate a strong AGENT_API_TOKEN)
cp .env.example .env
# Edit .env: set HEADLESS_MODE="true", AGENT_API_TOKEN="<strong-random-token>", and optional API keys

# 3. Install and start the systemd headless service
sudo cp deploy/polypulse-headless.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now polypulse-headless

# 4. Verify live daemon & 5-exchange pulse
sudo systemctl status polypulse-headless
npm run cli -- pulse
```

**Checking the Visual Dashboard Occasionally:**
Whenever you want to visually inspect charts, reasoning, or AI learning from your browser, either temporarily start UI mode (`npm run build && npm start` or `npm run dev`) or forward port `3000` securely over SSH (`ssh -L 3000:127.0.0.1:3000 user@your-vps`), then switch back to `polypulse-headless` for bare-metal speed.

---

## 5. Maker-First Post-Only Smart Order Router & Slippage Attribution

Controlled live in the **`Pipeline` Tab**, Telegram `/router`, or `update_router` agent action:
- **Post-Only Maker Quoting**: Non-urgent signals rest as Post-Only Maker limit quotes 1 tick inside the spread to earn maker rebates and eliminate taker fee bleed.
- **Adverse Selection Auto-Cancel**: Resting Post-Only quotes automatically cancel within `~400–650ms` (configurable `postOnlyCancelMs` and `adverseSpotMoveCancelBps`) if BTC spot moves sharply against the resting order.
- **Urgent IOC Bypass**: Time-critical microsecond arb, dynamic flip, gamma scalp, and event sniper legs bypass the resting queue and execute immediately as IOC Taker orders.
- **Slippage & Latency Decay Attribution**: Every fill records execution mode (`MAKER_POST_ONLY` vs `IOC_TAKER`), expected vs. actual fill price, slippage in bps, execution latency in µs, and maker rebate / taker fee, flagging `SLIPPAGE_BLEED` in the AI Trade Journal whenever slippage eats the edge.

---

## 6. 13 Modular Strategy Controllers

Every controller feeds approved signals through the **Maker-First Smart Order Router** into autonomous **TripleBarrier PositionExecutors** (Take Profit, Stop Loss, Dynamic Trailing Stop, and Vertical Time Limit):

| Strategy ID | Controller Name | What It Looks For |
| :--- | :--- | :--- |
| `apex_crypto_scalper` | **Apex 6-Factor Microstructure Scalper (Flagship)** | 6 weighted crypto factors: Perp-Spot lead basis, 10s/30s Taker CVD flow, liquidation cascades/exhaustion, OFI + acceleration, volatility squeeze/trend, and funding rate crowding |
| `perp_polymarket_hedge` | **Perp-Polymarket Basis & Delta-Hedge Arb** | Trades perp-vs-spot dislocations on Polymarket 5m/15m binaries and pairs directional binary exposure with automatic isolated `BTC-PERP` delta hedges |
| `cross_asset_lead_lag` | **Cross-Asset Lead-Lag Scalper** | Front-runs lagging `ETH-PERP`, `SOL-PERP`, and lagging crypto Polymarket contracts on confirmed BTC spot/perp CVD & basis breakouts |
| `funding_carry_arb` | **Funding Rate Carry & Crowding Fade** | Harvests extreme perpetual funding APR (`>= +30%` / `<= -20%`) on low-leverage carry positions while fading overcrowded retail positioning on Polymarket |
| `pre_res_gamma_scalp` | **Pre-Resolution Gamma Scalper** | Activates strictly in the final `12s–92s` of 5m/15m BTC windows inside the high-gamma pin zone (`< 18 bps` from `priceToBeat`) on confirmed spot velocity + CVD crossings |
| `btc_latency_scalp` | **BTC 5m/15m Latency Scalp** | Multi-exchange BTC spot velocity & distance to `priceToBeat` vs. lagging Polymarket CLOB odds |
| `clob_market_maker` | **PMM Dynamic (Avellaneda-Stoikov)** | NATR-scaled spread quoting with inventory skew and VPIN toxicity shield |
| `yes_no_parity_arb` | **XEMM & Yes/No Parity Arb** | Structural `YES_ask + NO_ask < $1.00` arbitrage + 5m vs. 15m cross-window divergence |
| `ofi_microstructure` | **OFI Microstructure Momentum** | Multi-level CLOB order book depth imbalance and aggressive sweep detection |
| `news_event_sniper` | **News & Sentiment Event Sniper** | Rapid odds repricing capture on liquidation sweeps and operator catalysts |
| `hb_macd_bb_v1` | **MACD + Bollinger V1** | MACD histogram crossover confirmed by Bollinger Band %B breakout |
| `ft_supertrend_rsi` | **Supertrend + RSI Confluence** | Supertrend + EMA(5/15) trend alignment filtered by Wilder RSI-14 |
| `hb_grid_strike` | **Grid Strike Mean Reversion** | Fades extreme probability overshoots as independent TripleBarrier legs |

---

## 7. Perpetual Futures & Polymarket Delta-Hedge Desk

Available in the **`Apex & Perps` Tab**, Telegram (`/perp`, `/perplong`, `/perpshort`, `/perpclose`), and Hermes CLI/API:
- **Live Perpetuals Tape**: Real-time Mark/Index prices, Perp-Spot basis (bps), 8h funding rate & annualized APR, 10s/30s aggressive Taker CVD, and live liquidation tape for `BTC-PERP`, `ETH-PERP`, and `SOL-PERP`.
- **Isolated-Margin Execution**: Supports `1x–25x` leverage for manual legs, Apex auto-scalps, Cross-Asset Lead-Lag, and 3x Funding Carry with automatic liquidation price tracking, pro-rata funding accrual, ROE take-profit, stop-loss, and trailing stops.
- **Cross-Venue Delta Neutrality**: Tracks combined Polymarket BTC binary delta + `BTC-PERP` delta and automatically hedges net directional risk when enabled.

---

## 8. AI Self-Learning, Stage-2 Risk Critic, Shadow Tournament & Disk Memory

Available in the **`AI Learning` Tab** (and triggerable via `/learn run` in Telegram or `learn_run` in Hermes):
- **OpenRouter + Gemini Support**: Supports any OpenRouter model slug (`anthropic/claude-3.7-sonnet`, `deepseek/deepseek-r1`, `deepseek/deepseek-chat-v3-0324`, `openai/o3-mini`, `openai/gpt-4o`, `qwen/qwen-2.5-72b-instruct`, `meta-llama/llama-3.3-70b-instruct`, or custom slugs) plus direct Gemini fallback (`gemini-4-hydrogen`).
- **Stage-2 Multi-Model Adversarial Risk Critic**: Every learning cycle runs a Proposer model followed by a Stage-2 Risk Critic audit (0–100 score) that checks for overfitting, sample size weakness, or win-blocking before rules are recommended.
- **Anti-Repeat Mistake Guardrails**: Pure-numeric veto rules execute in `~1–5µs` inside the Hot Plane with Counterfactual Replay proof (losses prevented vs. wins blocked), plus 1-click rollback on all parameter reworks.
- **Walk-Forward Shadow Tournament**: AI-synthesized zero-`eval()` strategies compete live in shadow mode on real-time **Sharpe Ratio**, **Max Drawdown**, and **Win Rate**—automatically promoting proven winners (`QUALIFYING -> PROMOTED_LIVE`) and pruning chronic losers (`ELIMINATED`).
- **Automatic Trade Journal**: Logs full entry microstructure, execution mode, slippage bps, latency µs, and failure classification (`TOXIC_ADVERSE`, `SLIPPAGE_BLEED`, `SPREAD_DRAG`, `TIME_DECAY`, `WHIPSAW`, `STOP_LOSS`).
- **Durable Atomic Disk Persistence (`data/polypulse-memory.json`)**: Trade Journals, armed Guardrails, Rework Proposals, Shadow Tournament strategies, and Router/Learning configs survive restarts automatically via async atomic write-and-rename (or on-demand via `POST /api/persistence/flush` / `npm run cli -- flush_disk`).

---

## 9. Risk Protections, Dashboard Tabs & Interactive Telegram Bot RPC

### Dashboard Tabs (When Running UI Mode)
- **`Overview`**: Master Arm / Stop-Entry / Standby / Flatten / 2-step Kill Switch, live BTC 5m/15m Polymarket cards, PnL/Sharpe/Win-Rate KPIs, live positions, and clickable trade reasoning rows.
- **`Apex & Perps`**: Live 6-factor Apex Alpha gauge, `BTC-PERP` / `ETH-PERP` / `SOL-PERP` orderflow & funding desk, isolated leveraged ticket, and cross-venue Polymarket delta-hedge monitor.
- **`AI Learning`**: OpenRouter & Gemini model selector, Stage-2 Risk Critic audit log, Trade Journal with failure tags, Mistake Guardrails, Rework Proposals with 1-click rollback, and Walk-Forward Shadow Tournament leaderboard.
- **`Strategies`**: Live toggle, weight, and live performance breakdown for all 13 Strategy Controllers.
- **`Pipeline`**: Glass-box 4-stage pipeline inspector including **Stage 1.5 (BTC 5m Micro-Arb, 5-Venue Quorum, Dynamic Sub-Second Flip controls & Hermes Headless status)** and **Stage 2.5 (Maker-First Post-Only Smart Order Router & resting quotes)**.
- **`Risk & Locks`**: Freqtrade-style Protections (`StoplossGuard`, `MaxDrawdown`, `CooldownPeriod`, `ExposureCap`, `ToxicityShield`) with live lock timers and instant unlock controls.
- **`Telegram`**: Live Telegram bot connection status, native `/` command deck, and interactive command console.

### Interactive Telegram Bot RPC
When `TELEGRAM_BOT_TOKEN` (from `@BotFather`) and `TELEGRAM_CHAT_ID` are set, PolyPulse automatically registers the native Telegram `/` menu and clickable inline button decks with 34 two-way commands, including:
- `/status`, `/profit`, `/why`, `/locks`, `/clob`, `/router`
- `/strategies` (13-strategy inline toggle deck), `/apex`, `/perp`, `/perplong`, `/perpshort`, `/perpclose`
- `/learn`, `/learn run`, `/forceenter`, `/stopbuy`, `/flatten`, `/kill`

---

## 10. Environment Variables & Server Secrets

All API keys and private credentials are read **server-side only** from environment variables (never entered into the browser UI). Configure them in **Settings -> Secrets** or your VPS `.env` file (see `.env.example`):

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `HEADLESS_MODE` | `"false"` | Set `"true"` (or run `npm run headless`) to disable UI, Vite, and dashboard WS for bare-metal speed |
| `HEADLESS_HOST` | `"127.0.0.1"` | Bind host for `headless.ts` (loopback-only by default for VPS security) |
| `HEADLESS_PORT` | `"3000"` | HTTP port for `headless.ts` |
| `AGENT_API_TOKEN` | `""` | Strong random secret requiring `Authorization: Bearer <token>` on `/api/agent/*` and headless control routes |
| `POLYPULSE_URL` | `"http://127.0.0.1:3000"` | Target daemon URL used by `npm run cli` |
| `DISABLE_TELEGRAM` | `"false"` | Optional (`"true"`) to disable Telegram polling in pure Hermes-only headless setups |
| `OPENROUTER_API_KEY` | `""` | Enables OpenRouter multi-model AI Self-Learning & Stage-2 Risk Critic |
| `OPENROUTER_MODEL` | `"anthropic/claude-3.7-sonnet"` | Default OpenRouter model slug |
| `GEMINI_API_KEY` | `""` | Enables direct Gemini AI Self-Learning fallback (`gemini-4-hydrogen`) |
| `TELEGRAM_BOT_TOKEN` | `""` | Connects live two-way Telegram bot and registers native `/` menu |
| `TELEGRAM_CHAT_ID` | `""` | Locks Telegram commands and alerts to your chat ID |
| `POLYMARKET_LIVE_TRADING` | `"false"` | Must be `"true"` (plus wallet secrets below) to sign & submit real Polymarket CLOB orders |
| `POLYMARKET_PRIVATE_KEY` | `""` | 64-hex Polygon wallet private key for EIP-712 CLOB signing |
| `POLYMARKET_FUNDER_ADDRESS` | `""` | Polymarket proxy/funder Polygon address holding `USDC.e` |
| `POLYMARKET_SIGNATURE_TYPE` | `"1"` | `0` = Direct EOA (MetaMask), `1` = Email / Magic Proxy, `2` = Browser / Gnosis Safe Proxy |
| `POLYMARKET_API_KEY` | `""` | Optional pre-derived Polymarket L2 CLOB API key |
| `POLYMARKET_API_SECRET` | `""` | Optional pre-derived Polymarket L2 CLOB API secret |
| `POLYMARKET_API_PASSPHRASE` | `""` | Optional pre-derived Polymarket L2 CLOB API passphrase |

---

## 11. Enabling Real Live Polymarket Execution

By default, PolyPulse runs in **Paper Live-Feed Mode** against live market data with zero risk to real funds. Before switching `POLYMARKET_LIVE_TRADING="true"`:

1. Add `POLYMARKET_PRIVATE_KEY`, `POLYMARKET_FUNDER_ADDRESS`, and the correct `POLYMARKET_SIGNATURE_TYPE` (`0`, `1`, or `2`) to your server-side secrets (never paste private keys in chat or browser UI).
2. Fund your Polygon wallet with **`USDC.e`** for trading collateral and a small amount of **`POL` (MATIC)** for one-time token approvals.
3. Verify live CLOB authentication, balance, allowances, and regional eligibility via `/clob` in Telegram or `GET /api/clob/verify`.
4. Confirm conservative `ExposureCap`, `MaxDrawdown`, `maxSizeUsd`, and `maxFlipsPerWindow` limits before arming live execution.
