# PolyPulse — Modular HFT Polymarket Engine & Command Center

PolyPulse is a full-stack, low-latency Polymarket trading engine and institutional terminal that combines your Polymarket BTC scalping workflow with **Hummingbot V2's Controller → Executor architecture** and **Freqtrade's Protections & interactive Telegram RPC**.

---

## Key Capabilities

### 1. Ultra-Low-Latency Market Pipeline
- **Multi-Exchange BTC Consensus**: Streams live ticks from Binance, Coinbase, and Bybit into zero-allocation `Float64Array` ring buffers to compute median spot price, velocity ($/s), acceleration, EMA (5/15), Wilder RSI-14, MACD, Bollinger Bands %B, NATR volatility, and Supertrend.
- **Polymarket Gamma & CLOB Scanner**: Tracks active rolling 5m/15m BTC Up/Down windows (`priceToBeat`, countdown, digital option fair probability) alongside live Polymarket Gamma/CLOB prediction contracts, Order Flow Imbalance (OFI), and VPIN-Lite toxicity scores.
- **Dual-Plane Design**: The Hot Execution Loop runs completely in memory (sub-millisecond tick-to-trade), while WebSocket UI broadcasts and Telegram alerts run asynchronously on a non-blocking Cold Plane.

### 2. Eight Modular Strategy Controllers
Every controller emits structured signals into autonomous **Hummingbot TripleBarrier PositionExecutors** (Take Profit, Stop Loss, Dynamic Trailing Stop, and Vertical Time Barrier):

| Controller | Origin | Core Signal |
| :--- | :--- | :--- |
| **BTC 5m/15m Latency Scalp** | Upgraded Repo | Spot velocity & `priceToBeat` fair digital probability vs. lagging CLOB odds |
| **PMM Dynamic (Avellaneda-Stoikov)** | Hummingbot V2 | NATR-scaled spread quoting with inventory/fair-value skew and VPIN toxicity guard |
| **XEMM & Yes/No Parity Arb** | Cross-Venue Arb | Structural `YES_ask + NO_ask < $1.00` arb + 5m vs. 15m cross-window divergence |
| **OFI Microstructure Momentum** | Microstructure V2 | Multi-level CLOB bid/ask depth imbalance and aggressive sweep detection |
| **News & Sentiment Event Sniper** | Event Engine | Rapid odds repricing capture on cross-venue liquidation sweeps & operator catalysts |
| **MACD + Bollinger V1** | Hummingbot V2 | Concurrent MACD histogram crossover + Bollinger Band %B breakout |
| **Supertrend + RSI Confluence** | Freqtrade Core | Supertrend direction + EMA(5/15) alignment filtered by non-exhausted Wilder RSI-14 |
| **Grid Strike Mean Reversion** | Hummingbot V2 | Fades extreme Bollinger probability overshoots as independent TripleBarrier legs |

### 3. Freqtrade Protections & Glass-Box Reasoning
- **Composable Risk Circuit Breakers**: `StoplossGuard`, `MaxDrawdown`, `CooldownPeriod`, `ExposureCap`, and `ToxicityShield` with live lock countdowns and instant unlock overrides.
- **Trade Reasoning Inspector**: Click any open position, closed trade, or blocked signal to inspect exact model probability vs. market odds, net edge, Quarter-Kelly sizing, and every risk gate result (`PASS` / `FAIL`).
- **Master Control Switch**: Arm engine, engage graceful Stop-Entry Drain (`/stopbuy`), Standby, Flatten All, or trigger a two-step guarded Emergency Kill Switch.

### 4. Interactive Freqtrade-Style Telegram RPC
- Supports 24 two-way commands (`/status`, `/status table`, `/profit`, `/performance`, `/stats`, `/daily`, `/count`, `/balance`, `/trades`, `/indicators`, `/whitelist`, `/strategies`, `/toggle`, `/why`, `/forceenter`, `/forcelong`, `/forceshort`, `/forceexit`, `/locks`, `/unlock`, `/show_config`, `/reload_config`, `/stopbuy`, `/start`, `/kill`).
- Includes clickable **inline keyboards** under trade alerts & replies (one-tap Why Trace, Force Exit, Strategy Toggle Deck, Force Entry picker, and 2-step Kill confirmation) plus a categorized **Reply Keyboard Deck**.

---

## Quick Start

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Configure environment secrets** (copy `.env.example` to `.env` or add via your platform Secrets panel):
   - Optional Telegram Bridge: `TELEGRAM_BOT_TOKEN` (from `@BotFather`) and `TELEGRAM_CHAT_ID`.
3. **Run in development** (Express + WebSocket HFT Engine + Vite dashboard on port `3000`):
   ```bash
   npm run dev
   ```
4. **Build for production**:
   ```bash
   npm run build
   npm start
   ```

---

## Enabling Real Live Polymarket Execution

By default, PolyPulse runs in **Paper Live-Feed Mode** against live market prices with zero risk to real funds. To wire real live order placement via Polymarket's official CLOB SDK (`@polymarket/clob-client`), configure these **server-side Secrets only** (never share private keys in chat or expose them to the frontend):

1. **`POLYMARKET_PRIVATE_KEY`** — 64-hex Polygon wallet private key used to sign EIP-712 CLOB orders and derive L2 API credentials.
2. **`POLYMARKET_FUNDER_ADDRESS`** — Your Polymarket proxy/funder wallet address on Polygon holding `USDC.e`.
3. **`POLYMARKET_SIGNATURE_TYPE`** — Wallet signature mode:
   - `0` = Direct EOA wallet (MetaMask / hardware wallet trading directly)
   - `1` = Polymarket Email / Magic Proxy wallet
   - `2` = Polymarket Browser / Gnosis Safe Proxy wallet
4. **Optional L2 API Credentials** (if pre-derived instead of auto-derived):
   - `POLYMARKET_API_KEY`, `POLYMARKET_API_SECRET`, `POLYMARKET_API_PASSPHRASE`
5. **Wallet & Deployment Requirements**:
   - Funded `USDC.e` balance on Polygon + approved Polymarket Exchange/CTF token allowances.
   - A small amount of `POL` (MATIC) for one-time approval transactions.
   - Server hosted in a Polymarket CLOB-eligible region (Polymarket blocks order submission from restricted jurisdictions).
   - Set `POLYMARKET_LIVE_TRADING=true` only after verifying dry-run performance and setting strict `ExposureCap` / `MaxDrawdown` limits.
