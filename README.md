# PolyPulse — Ultra-Low-Latency Polymarket, Perpetuals & Headless HFT Engine

**PolyPulse** is a modular, sub-millisecond crypto trading engine built for **Polymarket 5m/15m BTC Up/Down microsecond arbitrage**, **real-time odds tracking & instant side-switching**, **Perpetual Futures scalping & delta-hedging**, and **asynchronous AI self-learning**.

You can run it in two ways:
1. **Bare-Metal Headless VPS Mode** (`npm run headless` or `npm run headless:stdio`) — **zero UI, zero Vite, zero dashboard WebSocket overhead**, designed to live on a remote Linux VPS and be controlled at full speed by an autonomous **Hermes Agent** via HTTP/SSE, CLI, or direct stdin/stdout pipe.
2. **Full Interactive Dashboard Mode** (`npm run dev` or `npm run build && npm start`) — opens the browser command center whenever you want to inspect live feeds, trade reasoning, perpetuals, AI learning, risk locks, or Telegram controls.

---

## Table of Contents

1. [Architecture: 3-Plane Zero-Blocking Speed Design](#1-architecture-3-plane-zero-blocking-speed-design)
2. [9 Live Market Data Feeds](#2-9-live-market-data-feeds)
3. [BTC 5m/15m Microsecond Edge, Live Odds Tracking & Instant Side-Switch](#3-btc-5m15m-microsecond-edge-live-odds-tracking--instant-side-switch)
4. [Global Risk Controls: Configurable Max Order Cap & Hard -$5 Loss Switch](#4-global-risk-controls-configurable-max-order-cap--hard--5-loss-switch)
5. [Live Polymarket CLOB Execution, Portfolio Reconciliation & Auto-Redemption](#5-live-polymarket-clob-execution-portfolio-reconciliation--auto-redemption)
6. [Bare-Metal Headless VPS Mode & Hermes Agent Control Plane](#6-bare-metal-headless-vps-mode--hermes-agent-control-plane)
7. [Hermes Agent Master Control & Optimal Strategy Playbook](#7-hermes-agent-master-control--optimal-strategy-playbook)
8. [Maker-First Post-Only Smart Order Router & Slippage Attribution](#8-maker-first-post-only-smart-order-router--slippage-attribution)
9. [13 Modular Strategy Controllers](#9-13-modular-strategy-controllers)
10. [Perpetual Futures & Polymarket Delta-Hedge Desk](#10-perpetual-futures--polymarket-delta-hedge-desk)
11. [AI Self-Learning, Stage-2 Risk Critic, Shadow Tournament & Disk Memory](#11-ai-self-learning-stage-2-risk-critic-shadow-tournament--disk-memory)
12. [Interactive Telegram Bot RPC, Live/Paper Filter & Multi-Host Safety](#12-interactive-telegram-bot-rpc-livepaper-filter--multi-host-safety)
13. [Environment Variables & Server Secrets](#13-environment-variables--server-secrets)

---

## 1. Architecture: 3-Plane Zero-Blocking Speed Design

Live feed processing and order speed are strictly isolated from UI rendering, disk writes, and AI inference:

1. **Hot Plane (Sub-Millisecond, In-Memory)**
   - Runs synchronously on every incoming exchange tick (`<1ms` hot loop; BTC 5m/15m micro-arb & odds-health decisions in microseconds).
   - Uses pre-allocated `Float64Array` ring buffers with **zero network calls, zero disk I/O, and zero `eval()`**.
   - Evaluates active position win-probability tracking, universal `-$5` loss side-switching, BTC 5m/15m Micro-Arb & Dynamic Flip triggers, all 13 Strategy Controllers, AI Mistake Guardrails, Maker-First Smart Order Router, Risk Protections, and TripleBarrier exits.
2. **Cold Broadcast & Persistence Plane (`0µs` Hot-Loop Blocking)**
   - In UI mode, pushes dashboard snapshots over WebSocket. In Headless mode, dashboard broadcasting is completely disabled.
   - Atomically persists `maxOrderUsd`, Telegram notification preferences, Trade Journals, armed AI Guardrails, Strategy Rework Proposals, Shadow Tournament strategies, and Router/Micro-Arb/Learning configs to `./data/polypulse-memory.json` via async write-and-rename.
   - Dispatches Telegram alerts (filtered by `LIVE_ONLY | PAPER_ONLY | BOTH`) and Hermes SSE push events asynchronously.
3. **Async AI Learning Plane (`0µs` Hot-Loop Blocking)**
   - Runs two-stage Proposer + Risk Critic trade post-mortems in the background via **OpenRouter** or **Gemini**, so AI analysis never slows down live feeds or order execution.

---

## 2. 9 Live Market Data Feeds

PolyPulse streams 9 independent live feeds simultaneously so Polymarket 5m/15m decisions are made off real multi-venue consensus microseconds before Polymarket's CLOB catches up:

| Feed Group | Sources | What It Measures |
| :--- | :--- | :--- |
| **5 Live BTC Spot WebSockets** | **Binance Spot**, **Coinbase**, **Bybit**, **OKX**, **Kraken** | Fastest tick venue, `250ms` & `1s` spot impulses (`$`), live multi-exchange direction quorum (`0/5` to `5/5`), and outlier-resistant consensus mid price |
| **Perpetual Futures Stream** | **Binance USD-M Perps** (`BTC-PERP`, `ETH-PERP`, `SOL-PERP`) | Mark/Index prices, Perp-Spot basis (bps), 8h funding rate & APR, 10s/30s aggressive Taker CVD, and live liquidation tape |
| **Polymarket Market Discovery** | **Polymarket Gamma API** | Active 5-minute & 15-minute BTC Up/Down windows, `priceToBeat` strike, countdown timers, and real CLOB token IDs |
| **Polymarket Order Book (REST + WS)** | **Polymarket CLOB REST** + **Polymarket CLOB L2 WebSocket** (`wss://ws-subscriptions-clob.polymarket.com/ws/market`) | Real-time Level-2 bid/ask depth, mid/spread, order book imbalance (OFI), and stale-quote detection (live trading strictly blocks until real L2 book snapshots arrive) |

---

## 3. BTC 5m/15m Microsecond Edge, Live Odds Tracking & Instant Side-Switch

For Polymarket **BTC Up/Down 5-minute and 15-minute** markets, the edge comes from computing fair winning odds off 5 live spot exchanges + perpetual orderflow microseconds before Polymarket reprices—and **continuously tracking every open trade** so if the feed flips against you, PolyPulse closes the losing side immediately and flips onto the winning side.

### Continuous Open-Position Health & Reversal Logic
1. **Sub-Millisecond Fair Probability**: On every incoming tick, the engine computes fair `UP (YES)` probability from strike distance (`priceToBeat`), time-to-expiry gamma, 5-exchange quorum consensus, `250ms`/`1s` spot impulse, and `BTC-PERP` basis + 10s Taker CVD.
2. **Real-Time Trade Tracking (`liveWinProb`, `liveFairEdgePct`, `tradeHealth`)**: Every open BTC 5m/15m executor continuously tracks its live fair winning probability and classifies trade health as `STRONG`, `HOLDING`, `DEGRADING`, or `CRITICAL`.
3. **Instant Close & Opposite-Side Flip (`YES <-> NO`)**: If live feeds turn against an active position, the engine immediately closes the open leg (using instant `FAK` market SELL orders in live mode) and chains straight into an entry on the opposite side once filled—triggered by any of:
   - **`ODDS_DETERIORATION`** — Live win probability drops below `47%` (or drops `>= 8%` from entry fair odds) while the opposite side carries positive edge.
   - **`EMERGENCY_EXIT`** — Live win probability collapses below `35%` (or deep adverse move near expiry), closing immediately to preserve capital.
   - **`STRIKE_CROSS`** — Multi-venue BTC spot crosses the `priceToBeat` strike against the open side.
   - **`QUORUM_SNAP`** — `>= minVenueQuorum` exchanges snap sharply (`>= flipImpulseUsd` in 250ms/1s) against the open position.
   - **`PERP_CVD_FLIP`** — Aggressive perpetual Taker CVD and fair probability shift (`>= flipProbShiftPct`) reverse against the open leg.
   - **`HARD_LOSS_SWITCH`** — Universal `-$5` unrealized loss trigger (see Section 4).
   - **`AGENT_OVERRIDE`** — Instant manual or Hermes Agent forced flip (`flip_5m` / `npm run cli -- flip` / `POST /api/micro-arb/flip`).

### Anti-Whipsaw & Micro-Arb Parameters (Editable Live via CLI, API, or `Pipeline` Tab)

| Parameter | Default | Purpose |
| :--- | :--- | :--- |
| `enabled` | `true` | Enable/disable BTC 5m/15m micro-arb sniping |
| `dynamicFlipEnabled` | `true` | Enable/disable automatic sub-second `YES <-> NO` reversals |
| `minVenueQuorum` | `3` (range `2–5`) | Minimum number of live spot exchanges that must agree on tick direction |
| `minMicroEdgePct` | `0.011` (`1.1%`) | Minimum net lag edge over stale Polymarket CLOB ask after fees |
| `entryCooldownMs` | `650` ms | Minimum gap between micro-arb entries |
| `minFlipIntervalMs` | `550` ms | Minimum time between flips to block rapid whipsaw churn |
| `flipImpulseUsd` | `$16` | Sub-second BTC spot dollar snap against position required to trigger a flip |
| `flipProbShiftPct` | `0.055` (`5.5%`) | Fair-probability shift against open side that triggers a dynamic flip |
| `maxFlipsPerWindow` | `4` (range `1–12`) | Maximum flips allowed inside a single 5-minute window to cap fee drag |
| `maxSizeUsd` | `$10` (synced to `/maxorder`) | Maximum notional size per micro-arb / flip leg |

---

## 4. Global Risk Controls: Configurable Max Order Cap & Hard -$5 Loss Switch

PolyPulse enforces two hard capital-preservation rules across **every** execution path (Polymarket Live CLOB, Paper, BTC 5m/15m Micro-Arb, Strategy Controllers, and Perpetual Futures):

1. **Dynamic Global Max Order Cap (Default `$10`, Configurable `$1–$500`)**
   - On fresh start, no single order can exceed **`$10`** (and BTC 5m/15m live orders default to `$5` until you explicitly adjust the cap).
   - You can raise or lower this cap anytime without restarting:
     - **Telegram**: `/maxorder` (interactive preset buttons `$5 / $10 / $15 / $25 / $50 / $100`) or `/maxorder 15` (any value `$1–$500`).
     - **Hermes Agent**: `POST /api/agent/exec` with `{"action":"set_max_order","maxOrderUsd":15}` or `npm run cli -- maxorder 15`.
     - **REST API**: `PATCH /api/engine/max-order` with `{"maxOrderUsd":15}`.
   - Updating the cap immediately persists to `data/polypulse-memory.json` and synchronizes across `PolymarketClobAdapter`, `ProtectionManager`, `MicroArbFlipEngine`, `PerpExecutionEngine`, and all 13 strategy controllers.
2. **Universal `-$5` Loss Immediate Close & Side-Switch**
   - Whenever **any** active Polymarket position or Perpetual Futures position hits `unrealizedPnlUsd <= -$5.00`, the engine **immediately closes the losing position** and **opens a fresh position on the opposite side** (`YES -> NO`, `NO -> YES`, `LONG -> SHORT`, `SHORT -> LONG`), bounded by your active `maxOrderUsd` cap and anti-loop cooldown.
3. **Extreme-Odds Lottery Guard**
   - Live Polymarket execution automatically blocks entries below `$0.15` or above `$0.85` to avoid low-probability lottery tickets and extreme tail-risk blowups.

---

## 5. Live Polymarket CLOB Execution, Portfolio Reconciliation & Auto-Redemption

By default, PolyPulse runs in **Paper Live-Feed Mode** against live market data with zero risk to real funds. When `POLYMARKET_LIVE_TRADING="true"` is configured with your Polygon wallet secrets:

- **Official `@polymarket/client` SDK + Native `viem` EIP-712 Signing**: Derives L2 credentials cleanly and submits instant **Fill-And-Kill (`FAK`) market orders** for urgent entries, exits, and side-switches (eliminating stale resting limit orders) and **Post-Only (`GTC`)** quotes when Maker-First is selected.
- **Exact Polymarket Portfolio Reconciliation**: Every 20 seconds (and ~2.5s after any live fill), PolyPulse queries Polygon `USDC.e` / `pUSD` balances **plus** Polymarket Data API v2 (`/v2/positions?status=OPEN` and `/v2/value`) so **Total Equity = Free Cash + Open Positions Value** matches Polymarket's live Portfolio UI exactly and never triggers false `MaxDrawdown` locks.
- **Automatic & On-Demand On-Chain CTF Position Redemption**:
  - Automatically redeems resolved winning CTF positions back to `USDC.e` on Polygon during periodic CLOB syncs and `~35s` after every BTC 5m/15m window rollover (sending a Telegram alert when USDC.e is credited).
  - Also triggerable anytime via `POST /api/clob/redeem`, Hermes `{"action":"redeem_positions"}`, or `npm run cli -- redeem`.

### Enabling Real Live Polymarket Execution
1. Add `POLYMARKET_PRIVATE_KEY`, `POLYMARKET_FUNDER_ADDRESS`, and `POLYMARKET_SIGNATURE_TYPE` (`0` = Direct EOA / MetaMask, `1` = Email / Magic Proxy, `2` = Browser / Gnosis Safe Proxy) to your server `.env` or Secrets (never paste keys in chat or browser UI).
2. Fund your Polygon wallet with **`USDC.e`** for trading collateral and a small amount of **`POL` (MATIC)** for on-chain approvals and CTF redemptions.
3. Verify L2 auth, balance, allowances, and geo-eligibility via `/clob` in Telegram or `GET /api/clob/verify`.
4. Confirm your `/maxorder` cap (default `$10`), `/notify live` scope, and active strategy stack before arming live execution.

---

## 6. Bare-Metal Headless VPS Mode & Hermes Agent Control Plane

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

### Security Model (Remote VPS)
- By default, `headless.ts` binds strictly to **`127.0.0.1:3000`** so only local processes (like your Hermes Agent on the same VPS) can reach it.
- Set **`AGENT_API_TOKEN`** to a strong random secret in `.env` to require constant-time (`crypto.timingSafeEqual`) authentication on every `/api/agent/*` and headless control endpoint:
  ```http
  Authorization: Bearer <AGENT_API_TOKEN>
  ```
- Only set `HEADLESS_HOST=0.0.0.0` if Hermes connects from another machine (and always keep `AGENT_API_TOKEN` set behind Tailscale/WireGuard or TLS).

### Hermes Agent HTTP / SSE Endpoints

| Method & Endpoint | Description |
| :--- | :--- |
| `GET /api/health` | Lightweight health & mode check (`headlessMode`, uptime, auth flag) |
| `GET /api/agent/manifest` | Machine-readable tool discovery schema listing all endpoints, parameters, and 22 actions |
| `GET /api/agent/pulse` | Ultra-compact (~1–3KB) JSON snapshot: `maxOrderUsd`, 5-exchange spot prices, quorum count & direction, 250ms/1s impulses, `BTC-PERP` basis & 10s CVD, BTC 5m strike/asks/fair prob/edge, open positions, recent flips, and active risk locks |
| `GET /api/agent/stream` | Real-time Server-Sent Events (SSE) stream pushing `dynamic_flip`, `micro_entry`, `alert`, and 250ms `pulse` updates immediately |
| `POST /api/agent/exec` | Zod-validated unified tool bus for every trading, flipping, sizing, redemption, strategy, perp, router, risk, and AI learning action |
| `PATCH /api/engine/max-order` | Update global `maxOrderUsd` (`$1–$500`) across all subsystems |
| `PATCH /api/micro-arb/config` | Directly patch BTC 5m/15m micro-arb & dynamic flip parameters |
| `POST /api/micro-arb/flip` | Directly trigger an atomic BTC 5m `YES <-> NO` reversal |
| `POST /api/clob/redeem` | Redeem all resolved winning Polymarket CTF positions back to `USDC.e` |

### All 22 Supported `POST /api/agent/exec` Actions
- **State & Lifecycle**: `pulse`, `arm`, `disarm`, `stop_entry`, `kill`, `reset_kill`
- **Risk Sizing & Redemption**: `set_max_order`, `redeem_positions`, `unlock_risk`
- **BTC 5m Micro-Arb & Execution**: `enter_5m`, `flip_5m`, `close_position`, `flatten_all`, `set_micro_arb`
- **Strategies & Smart Router**: `toggle_strategy`, `update_router`
- **Perpetual Futures**: `perp_open`, `perp_close`, `perp_flatten`
- **AI Learning & Ops**: `learn_run`, `flush_disk`, `telegram_cmd`

### Zero-TCP `--stdio` NDJSON Mode
When launched via `npm run headless:stdio` (or `HEADLESS_STDIO=true`), Hermes writes one JSON command per line to `stdin` (same schema as `/api/agent/exec`, plus optional `"id"` correlation field) and reads instant JSON responses + real-time `dynamic_flip` / `alert` events on `stdout`:
```json
{"id":"1","action":"pulse"}
{"id":"2","action":"set_max_order","maxOrderUsd":10}
{"id":"3","action":"enter_5m","side":"YES","sizeUsd":10}
{"id":"4","action":"flip_5m","reason":"quorum_reversal"}
{"id":"5","action":"redeem_positions"}
```

### Zero-Dependency Hermes CLI (`scripts/polypulse-cli.ts`)
Point `POLYPULSE_URL` (default `http://127.0.0.1:3000`) and `AGENT_API_TOKEN` in `.env`, then run:

```bash
# Compact ~1KB JSON pulse (5 spot venues, quorum, 5m edge, maxOrderUsd, positions, flips)
npm run cli -- pulse

# Fetch machine-readable tool discovery manifest
npm run cli -- manifest

# Set global max order cap ($1 - $500)
npm run cli -- maxorder 10

# Redeem resolved winning Polymarket CTF positions back to USDC.e
npm run cli -- redeem

# Instant BTC 5m UP (YES) or DOWN (NO) entry (respects active maxorder cap)
npm run cli -- enter YES 10
npm run cli -- enter NO 10

# Atomic fraction-of-a-second YES <-> NO dynamic flip
npm run cli -- flip
npm run cli -- flip NO 10

# Live-tune BTC 5m micro-arb & dynamic flip parameters
npm run cli -- config --auto-flip=true --quorum=3 --edge=0.011 --entry-ms=650 --flip-ms=500 --flip-impulse=15 --max-flips=4 --max-size=10

# Toggle any of the 13 strategies on/off
npm run cli -- strategy btc_latency_scalp on
npm run cli -- strategy hb_grid_strike off

# Open a leveraged perpetual leg (symbol, LONG|SHORT, leverage, marginUsd)
npm run cli -- perp BTC-PERP LONG 5 10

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
- **`deploy/hermes-skill.md`**: Drop-in skill & strategy playbook you can hand directly to your Hermes Agent.

---

## 7. Hermes Agent Master Control & Optimal Strategy Playbook

Hand this section (or `deploy/hermes-skill.md`) directly to your **Hermes Agent** so it operates PolyPulse with institutional discipline and focuses exclusively on high-edge setups.

### A. Recommended Strategy Configuration (What Hermes Should Keep ON vs. OFF)

Do **not** leave all 13 strategies enabled simultaneously on a small/medium live Polymarket bankroll—conflicting signals (e.g. momentum scalpers vs. mean-reversion grids) create self-canceling fee drag. On startup, Hermes should configure the strategy stack based on the market regime:

| Tier | Strategy ID | Live Mode Setting | Why & When to Use |
| :--- | :--- | :--- | :--- |
| **Core Edge (Always ON)** | **BTC 5m/15m Micro-Arb + Dynamic Flip** (`set_micro_arb`) | **ON** (`enabled: true`, `dynamicFlipEnabled: true`) | Primary profit engine: exploits sub-second lag between 5 live spot exchanges + Binance Perp CVD and Polymarket's lagging CLOB book, with automatic `ODDS_DETERIORATION` & `STRIKE_CROSS` reversals. |
| **Core Edge (Always ON)** | `btc_latency_scalp` | **ON** | Captures multi-venue BTC spot velocity & distance-to-strike mispricing on 5m/15m contracts. |
| **Core Edge (Always ON)** | `pre_res_gamma_scalp` | **ON** | Highest signal-to-noise setup: activates strictly in the final `12s–92s` when BTC is near `priceToBeat` (`< 18 bps`) with confirmed velocity + CVD crossing the strike. |
| **Core Edge (Always ON)** | `apex_crypto_scalper` | **ON** | 6-factor confluence gate (perp basis, 10s/30s CVD, liquidations, OFI, squeeze, funding) that filters out fakeouts. |
| **Core Edge (Always ON)** | `ofi_microstructure` | **ON** | Detects real Polymarket CLOB L2 depth replenishment and sweeps before mid-price shifts. |
| **Regime-Dependent** | `clob_market_maker` | **OFF in high vol / ON in calm chop** | Turn **ON** only when BTC 1s volatility is calm, `spreadBps >= 80`, and `tox < 0.45` to farm maker spreads. Turn **OFF** during trending breakouts to avoid adverse selection. |
| **Regime-Dependent** | `ft_supertrend_rsi` & `hb_macd_bb_v1` | **ON in clean trends / OFF in chop** | Strong confirmation during sustained directional BTC trends; disable if closed trades show `WHIPSAW` tags. |
| **Regime-Dependent** | `perp_polymarket_hedge` & `cross_asset_lead_lag` | **Optional (Perps/Multi-Asset)** | Keep **ON** if you want delta-hedged perp scalping alongside Polymarket; turn **OFF** if concentrating 100% of capital on pure Polymarket BTC 5m/15m markets. |
| **Keep OFF in Live BTC Scalping** | `hb_grid_strike` | **OFF** | Mean-reversion fading fights the microsecond momentum edge and increases whipsaw losses on 5m binaries. |
| **Keep OFF in Live BTC Scalping** | `yes_no_parity_arb` | **OFF** | Live CLOB skips non-atomic dual-leg parity arb; disable to keep traces clean. |
| **Keep OFF in Live BTC Scalping** | `news_event_sniper` | **OFF** | Only enable when actively trading a scheduled macro catalyst (FOMC/CPI/ETF flows). |
| **Keep OFF in Live BTC Scalping** | `funding_carry_arb` | **OFF** | Slow perp-funding carry trade; unnecessary when running short-duration 5m/15m Polymarket scalps. |

### B. Exact Boot Initialization Sequence for Hermes

When Hermes attaches to a freshly started PolyPulse daemon on the VPS, run this initialization checklist once:

```bash
# 1. Inspect health, wallet mode, maxOrderUsd, and active feeds
npm run cli -- pulse

# 2. Enforce conservative starting order cap ($5–$10) and optimal BTC 5m Micro-Arb settings
npm run cli -- maxorder 10
npm run cli -- config --enabled=true --auto-flip=true --quorum=3 --edge=0.011 --entry-ms=650 --flip-ms=500 --flip-impulse=15 --max-flips=4 --max-size=10

# 3. Enable Tier-1 high-edge strategies and disable noisy / conflicting strategies
npm run cli -- strategy btc_latency_scalp on
npm run cli -- strategy pre_res_gamma_scalp on
npm run cli -- strategy apex_crypto_scalper on
npm run cli -- strategy ofi_microstructure on
npm run cli -- strategy hb_grid_strike off
npm run cli -- strategy yes_no_parity_arb off
npm run cli -- strategy news_event_sniper off
npm run cli -- strategy funding_carry_arb off
npm run cli -- strategy clob_market_maker off

# 4. Configure Telegram to Live-Only alerts (if running live CLOB) and persist settings
curl -s -X POST http://127.0.0.1:3000/api/agent/exec \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer $AGENT_API_TOKEN" \
  -d '{"action":"telegram_cmd","command":"/notify live"}'
npm run cli -- flush_disk
```

### C. Hermes Continuous Decision Loop & Regime Adaptation Rules

Hermes should subscribe to `GET /api/agent/stream` (SSE) or poll `GET /api/agent/pulse` and enforce these operating rules:

1. **Pre-Trade Feed & Toxicity Gate**
   - Verify at least 4 of 5 spot exchanges (`binance`, `coinbase`, `bybit`, `okx`, `kraken`) report `LIVE` status.
   - If `btc5m.tox > 0.65` or `btc.spreadBps > 15` (exchange feed divergence), do **not** send manual `enter_5m` orders—let the automated protection shield block toxic fills.
2. **When Hermes Should Fire `enter_5m` or `flip_5m`**
   - **High-Conviction `enter_5m`**: Fire only when `btc.quorumCount >= 4`, `|btc.impulse250ms| >= 18`, `btc.perpCvd10sUsd` agrees with direction (`> +$150k` for `YES`, `< -$150k` for `NO`), `btc5m.liveEdgeBps >= 140` (`>= 1.4%`), `btc5m.secLeft` is between `20s` and `275s`, and the target ask is strictly between `$0.18` and `$0.82`.
   - **High-Conviction `flip_5m`**: The built-in hot loop already flips in `<1ms` on `ODDS_DETERIORATION`, `STRIKE_CROSS`, `QUORUM_SNAP`, and `-$5` hard loss. Hermes should only issue manual `flip_5m` when holding an open position whose side disagrees with a **4/5 or 5/5 quorum snap** + perp CVD flip and `btc5m.secLeft >= 15`.
   - **Never chase the final 10 seconds** unless `pre_res_gamma_scalp` already captured the strike cross; spreads widen sharply right before settlement.
3. **Dynamic Position Sizing (`set_max_order`) Discipline**
   - Keep `maxOrderUsd` at **`$5–$10`** during initial live calibration.
   - **Scale up gradually** (e.g., `$10 -> $15 -> $25`) only when `closedTrades >= 20`, `winRatePct >= 56%`, `profitFactor >= 1.35`, and never let `maxOrderUsd` exceed **5–8% of `availableCashUsd`**.
   - **Scale down immediately** (`set_max_order` back to `$5`) if session drawdown exceeds `4%` or two consecutive `StoplossGuard` locks trigger.
4. **Regime Switching**
   - **High-Volatility Breakout (`|impulse1s| > $45` frequently)**: Keep `clob_market_maker` **OFF**, set `minVenueQuorum: 3`, `flipImpulseUsd: 18`, `maxFlipsPerWindow: 4`, and favor `TAKER_IOC` urgency (`urgencyEdgeThresholdPct: 0.014`).
   - **Tight Low-Volatility Range (`|impulse1s| < $12`)**: Tighten `minMicroEdgePct: 0.015` to filter out noise, optionally enable `clob_market_maker`, and keep `makerFirstEnabled: true` via `update_router`.
   - **Major Scheduled Macro Event (CPI / FOMC / Fed Speech)**: Issue `stop_entry` 2 minutes before release, let open positions close cleanly, then re-`arm` once spreads normalize.
5. **Post-Window Maintenance & Self-Improvement**
   - **Redeem winnings**: After BTC 5m/15m windows settle, if `redeemableCount > 0` (or every 15 minutes), call `redeem_positions` (`npm run cli -- redeem`) so `USDC.e` free cash stays compounded.
   - **AI Post-Mortem Learning**: Every `15–25` closed trades (or after any losing streak), call `learn_run` (`npm run cli -- learn_run`) so the Cold-Plane AI + Stage-2 Risk Critic generates numeric Mistake Guardrails and parameter refinements with zero hot-loop latency impact.
   - **Lock Triage**: Never blindly call `unlock_risk` on `MaxDrawdown` or `StoplossGuard` without first checking `pulse` P&L and identifying why losses occurred; switch to `stop_entry` or reduce `maxOrderUsd` first if market conditions are hostile.
   - **Disk Flush**: Call `flush_disk` after any strategy or `maxOrderUsd` change so state survives VPS restarts.

---

## 8. Maker-First Post-Only Smart Order Router & Slippage Attribution

Controlled live in the **`Pipeline` Tab**, Telegram `/router`, or `update_router` agent action:
- **Post-Only Maker Quoting**: Non-urgent signals rest as Post-Only Maker limit quotes 1 tick inside the spread to earn maker rebates and eliminate taker fee bleed.
- **Adverse Selection Auto-Cancel**: Resting Post-Only quotes automatically cancel within `~400–650ms` (configurable `postOnlyCancelMs` and `adverseSpotMoveCancelBps`) if BTC spot moves sharply against the resting order.
- **Urgent FAK / IOC Bypass**: Time-critical microsecond arb, dynamic flip, gamma scalp, hard `-$5` loss switches, and event sniper legs bypass the resting queue and execute immediately as `FAK` / IOC Taker orders.
- **Slippage & Latency Decay Attribution**: Every fill records execution mode (`MAKER_POST_ONLY` vs `IOC_TAKER`), expected vs. actual fill price, slippage in bps, execution latency in µs, and maker rebate / taker fee, flagging `SLIPPAGE_BLEED` in the AI Trade Journal whenever slippage eats the edge.

---

## 9. 13 Modular Strategy Controllers

Every controller feeds approved signals through the **Maker-First Smart Order Router** into autonomous **TripleBarrier PositionExecutors** (Take Profit, Stop Loss, Dynamic Trailing Stop, Vertical Time Limit, and Universal `-$5` Loss Side-Switch):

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

## 10. Perpetual Futures & Polymarket Delta-Hedge Desk

Available in the **`Apex & Perps` Tab**, Telegram (`/perp`, `/perplong`, `/perpshort`, `/perpclose`), and Hermes CLI/API:
- **Live Perpetuals Tape**: Real-time Mark/Index prices, Perp-Spot basis (bps), 8h funding rate & annualized APR, 10s/30s aggressive Taker CVD, and live liquidation tape for `BTC-PERP`, `ETH-PERP`, and `SOL-PERP`.
- **Isolated-Margin Execution + Hard `-$5` Loss Side-Switch**: Margin and notional sizing obey your active `maxOrderUsd` cap, and any perp losing `>= $5` immediately closes and switches sides.
- **Cross-Venue Delta Neutrality**: Tracks combined Polymarket BTC binary delta + `BTC-PERP` delta and automatically hedges net directional risk when enabled.

---

## 11. AI Self-Learning, Stage-2 Risk Critic, Shadow Tournament & Disk Memory

Available in the **`AI Learning` Tab** (and triggerable via `/learn run` in Telegram or `learn_run` in Hermes):
- **OpenRouter + Gemini Support**: Supports any OpenRouter model slug (`anthropic/claude-3.7-sonnet`, `deepseek/deepseek-r1`, `deepseek/deepseek-chat-v3-0324`, `openai/o3-mini`, `openai/gpt-4o`, `qwen/qwen-2.5-72b-instruct`, `meta-llama/llama-3.3-70b-instruct`, or custom slugs) plus direct Gemini fallback.
- **Stage-2 Multi-Model Adversarial Risk Critic**: Every learning cycle runs a Proposer model followed by a Stage-2 Risk Critic audit (0–100 score) that checks for overfitting, sample size weakness, or win-blocking before rules are recommended.
- **Anti-Repeat Mistake Guardrails**: Pure-numeric veto rules execute in `~1–5µs` inside the Hot Plane with Counterfactual Replay proof (losses prevented vs. wins blocked), plus 1-click rollback on all parameter reworks.
- **Walk-Forward Shadow Tournament**: AI-synthesized zero-`eval()` strategies compete live in shadow mode on real-time **Sharpe Ratio**, **Max Drawdown**, and **Win Rate**—automatically promoting proven winners (`QUALIFYING -> PROMOTED_LIVE`) and pruning chronic losers (`ELIMINATED`).
- **Durable Atomic Disk Persistence (`data/polypulse-memory.json`)**: `maxOrderUsd`, Telegram notification preferences, Trade Journals, armed Guardrails, Rework Proposals, Shadow Tournament strategies, and Router/Micro-Arb/Learning configs survive restarts automatically.

---

## 12. Interactive Telegram Bot RPC, Live/Paper Filter & Multi-Host Safety

When `TELEGRAM_BOT_TOKEN` (from `@BotFather`) and `TELEGRAM_CHAT_ID` are set, PolyPulse registers the native Telegram `/` menu and clickable inline button decks with 35 two-way commands:

- **Dynamic Max Order Cap (`/maxorder [usd]`)**: View or change your maximum USD per order (`$1–$500`) right from Telegram with one-tap preset buttons (`$5`, `$10`, `$15`, `$25`, `$50`, `$100`) or custom values like `/maxorder 12` (aliases `/maxsize`, `/cap`). Persists across restarts.
- **Live / Paper / Both Notification Filter (`/notify [live|paper|both]`)**: Choose whether Telegram sends alerts for **Live Only**, **Paper Only**, or **Both**. Persisted to disk and also toggleable in the `Telegram` tab.
- **Automatic Preview vs. VPS Polling Isolation**:
  - Telegram only allows one host to poll a given bot token (`getUpdates`) at a time.
  - PolyPulse automatically detects AI Studio Preview containers and **pauses live Telegram polling in Preview** so your deployed Linux VPS exclusively receives commands and sends alerts without `409 Conflict` collisions.
  - Every alert is prefixed with `[<TELEGRAM_INSTANCE_NAME>]` (e.g. `[VPS-EU]`) so you always know which host sent it, and any `409 Conflict` is surfaced immediately in the `Telegram` tab.
- **Core Commands**: `/maxorder`, `/notify`, `/status`, `/status table`, `/balance`, `/profit`, `/performance`, `/stats`, `/trades`, `/clob`, `/why`, `/locks`, `/unlock`, `/router`, `/strategies`, `/toggle`, `/apex`, `/perp`, `/perplong`, `/perpshort`, `/perpclose`, `/learn`, `/learn run`, `/forceenter`, `/forcelong`, `/forceshort`, `/forceexit`, `/stopbuy`, `/start`, `/stop`, `/show_config`, `/kill`.

---

## 13. Environment Variables & Server Secrets

All API keys and private credentials are read **server-side only** from environment variables (never entered into the browser UI). Configure them in **Settings -> Secrets** or your VPS `.env` file (see `.env.example`):

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `HEADLESS_MODE` | `"false"` | Set `"true"` (or run `npm run headless`) to disable UI, Vite, and dashboard WS for bare-metal speed |
| `HEADLESS_HOST` | `"127.0.0.1"` | Bind host for `headless.ts` (loopback-only by default for VPS security) |
| `HEADLESS_PORT` | `"3000"` | HTTP port for `headless.ts` |
| `AGENT_API_TOKEN` | `""` | Strong random secret requiring `Authorization: Bearer <token>` on `/api/agent/*` and headless control routes |
| `POLYPULSE_URL` | `"http://127.0.0.1:3000"` | Target daemon URL used by `npm run cli` |
| `DISABLE_TELEGRAM` | `"false"` | Optional (`"true"`) to disable Telegram polling in pure Hermes-only headless setups |
| `TELEGRAM_BOT_TOKEN` | `""` | Connects live two-way Telegram bot and registers native `/` menu |
| `TELEGRAM_CHAT_ID` | `""` | Locks Telegram commands and alerts to your chat ID |
| `TELEGRAM_POLLING_ENABLED` | `""` (auto) | Optional override (`"true"` / `"false"`). Auto-pauses in Preview so your VPS polls exclusively |
| `TELEGRAM_INSTANCE_NAME` | `""` (hostname) | Custom host label shown in Telegram alerts (e.g. `"VPS-EU"` or `"VPS-NYC"`) |
| `OPENROUTER_API_KEY` | `""` | Enables OpenRouter multi-model AI Self-Learning & Stage-2 Risk Critic |
| `OPENROUTER_MODEL` | `"anthropic/claude-3.7-sonnet"` | Default OpenRouter model slug |
| `GEMINI_API_KEY` | `""` | Enables direct Gemini AI Self-Learning fallback |
| `POLYMARKET_LIVE_TRADING` | `"false"` | Must be `"true"` (plus wallet secrets below) to sign & submit real Polymarket CLOB orders |
| `POLYMARKET_PRIVATE_KEY` | `""` | 64-hex Polygon wallet private key for EIP-712 CLOB signing |
| `POLYMARKET_FUNDER_ADDRESS` | `""` | Polymarket proxy/funder Polygon address holding `USDC.e` |
| `POLYMARKET_SIGNATURE_TYPE` | `"1"` | `0` = Direct EOA (MetaMask), `1` = Email / Magic Proxy, `2` = Browser / Gnosis Safe Proxy |
| `POLYMARKET_API_KEY` | `""` | Optional pre-derived Polymarket L2 CLOB API key |
| `POLYMARKET_API_SECRET` | `""` | Optional pre-derived Polymarket L2 CLOB API secret |
| `POLYMARKET_API_PASSPHRASE` | `""` | Optional pre-derived Polymarket L2 CLOB API passphrase |
