# Hermes Agent Skill — PolyPulse Headless HFT Control Plane & Strategy Playbook

Use this operating manual whenever controlling **PolyPulse** on a Linux VPS to maximize risk-adjusted edge on **Polymarket 5m/15m BTC Up/Down markets** and **Perpetual Futures**.

---

## 1. Runtime & Connection Modes
- **Bare-Metal Headless Daemon (Recommended for VPS)**:
  ```bash
  npm run headless
  ```
  Or via `systemd`: copy `deploy/polypulse-headless.service` to `/etc/systemd/system/` and run `sudo systemctl enable --now polypulse-headless`.
- **Zero-TCP Stdio IPC Mode (Direct Stdin/Stdout NDJSON Pipe)**:
  ```bash
  npx tsx headless.ts --stdio
  ```
- **Authentication**: Set `AGENT_API_TOKEN` in `.env` on the VPS. Pass `Authorization: Bearer <AGENT_API_TOKEN>` on all `/api/agent/*` requests. Default bind host is `127.0.0.1:3000`.

---

## 2. Core Endpoints & CLI Commands
- `GET /api/agent/manifest` — Machine-readable schema of all 22 actions.
- `GET /api/agent/pulse` — Compact (~1–3KB) live telemetry: `engine.maxOrderUsd`, 5-exchange BTC spot (`binance`, `coinbase`, `bybit`, `okx`, `kraken`), `quorumCount` (`0..5`), `impulse250ms`, `impulse1s`, `BTC-PERP` basis & 10s CVD, BTC 5m `priceToBeat` / `yesAsk` / `noAsk` / `fairUpProb` / `liveEdgeBps` / `tox` / `secLeft`, open positions, recent dynamic flips, and active risk locks.
- `GET /api/agent/stream` — Real-time SSE stream pushing `dynamic_flip`, `micro_entry`, `alert`, and 250ms `pulse` updates.
- `POST /api/agent/exec` — Unified command bus supporting 22 actions (`pulse`, `arm`, `disarm`, `stop_entry`, `kill`, `reset_kill`, `set_max_order`, `redeem_positions`, `enter_5m`, `flip_5m`, `close_position`, `flatten_all`, `set_micro_arb`, `toggle_strategy`, `update_router`, `perp_open`, `perp_close`, `perp_flatten`, `unlock_risk`, `learn_run`, `flush_disk`, `telegram_cmd`).

```bash
# Inspect live 5-venue quorum, 5m edge, maxOrderUsd & open positions
npm run cli -- pulse

# Configure dynamic max order cap ($1 - $500; synced across CLOB, Protections, Micro-Arb & Perps)
npm run cli -- maxorder 10

# Redeem resolved winning Polymarket CTF positions back to USDC.e
npm run cli -- redeem

# Instant BTC 5m UP (YES) or DOWN (NO) entry (respects active maxorder cap)
npm run cli -- enter YES 10
npm run cli -- enter NO 10

# Atomic fraction-of-a-second YES <-> NO reversal
npm run cli -- flip
npm run cli -- flip NO 10

# Tune BTC 5m/15m micro-arb & dynamic reversal thresholds live
npm run cli -- config --enabled=true --auto-flip=true --quorum=3 --edge=0.011 --entry-ms=650 --flip-ms=500 --flip-impulse=15 --max-flips=4 --max-size=10

# Toggle strategy controllers
npm run cli -- strategy btc_latency_scalp on
npm run cli -- strategy hb_grid_strike off

# Risk & lifecycle controls
npm run cli -- arm
npm run cli -- stop_entry
npm run cli -- flatten
npm run cli -- kill
npm run cli -- learn_run
npm run cli -- flush_disk
npm run cli -- watch
```

---

## 3. Optimal Strategy Stack (What to Keep ON vs. OFF)

Do **not** run conflicting momentum and mean-reversion strategies together in live mode. Configure this baseline stack immediately on startup:

### Keep ON (Core Live Edge)
1. **BTC 5m/15m Micro-Arb + Dynamic Flip Engine (`set_micro_arb`)**: Primary microsecond edge. Captures stale Polymarket CLOB odds against 5 live spot feeds + perp CVD and auto-flips on `ODDS_DETERIORATION`, `STRIKE_CROSS`, `QUORUM_SNAP`, and `PERP_CVD_FLIP`.
2. **`btc_latency_scalp`**: Multi-exchange BTC spot velocity + strike distance vs. lagging Polymarket 5m/15m asks.
3. **`pre_res_gamma_scalp`**: Highest signal-to-noise strategy; triggers exclusively in the final `12s–92s` pin zone (`< 18 bps` from `priceToBeat`) with confirmed spot velocity + CVD crossings.
4. **`apex_crypto_scalper`**: 6-factor confluence gate (basis, 10s/30s CVD, liquidations, OFI, squeeze, funding) that improves entry precision.
5. **`ofi_microstructure`**: Reads live Polymarket L2 order book imbalance & aggressive sweeps.

### Toggle by Regime
- **`clob_market_maker`**: Turn **ON** only during calm low-volatility ranges (`spreadBps >= 80`, `tox < 0.45`). Turn **OFF** during trending breakouts so you do not get run over by toxic directional flow.
- **`ft_supertrend_rsi` & `hb_macd_bb_v1`**: Turn **ON** during clean sustained BTC trends; turn **OFF** if recent closed trades show `WHIPSAW` losses.
- **`perp_polymarket_hedge` & `cross_asset_lead_lag`**: Enable only when intentionally trading perpetual delta hedges or ETH/SOL breakouts alongside Polymarket.

### Keep OFF (for Live BTC 5m/15m Focus)
- **`hb_grid_strike`**: Fades momentum and conflicts with microsecond latency scalping.
- **`yes_no_parity_arb`**: Skipped in live single-leg CLOB routing; disable to reduce log noise.
- **`news_event_sniper`**: Keep OFF unless actively trading an explicit macro news catalyst.
- **`funding_carry_arb`**: Slow perp-funding carry trade unrelated to 5m/15m Polymarket speed edge.

---

## 4. Built-In Hard Safeguards (Always Active)
- **Global Max Order Cap (`set_max_order`)**: Defaults to `$10` (and `$5` on BTC 5m/15m until explicitly configured). Enforced identically across Polymarket CLOB, Protections, Micro-Arb, and Perps.
- **Universal `-$5` Loss Immediate Close & Side-Switch**: Any Polymarket or Perp position losing `>= $5.00` unrealized PnL is immediately closed (`FAK` market sell in live mode) and reversed onto the opposite side.
- **Extreme-Odds Guard**: Live orders outside `$0.15–$0.85` are blocked automatically.
- **Auto-Redemption**: Winning resolved CTF positions redeem automatically during CLOB sync and `~35s` after BTC 5m/15m window rollover (or immediately via `redeem_positions`).

---

## 5. Autonomous Decision Loop & Operating Rules for Hermes
1. **Subscribe to `GET /api/agent/stream` (or poll `pulse` every 500–1000ms)** and confirm `>= 4/5` spot venues are `LIVE` and `btc5m.tox < 0.65`.
2. **Manual `enter_5m` Criteria**: Only fire when `quorumCount >= 4`, `|impulse250ms| >= 18`, `perpCvd10sUsd` confirms direction (`> +$150k` YES / `< -$150k` NO), `liveEdgeBps >= 140`, `secLeft` is `20–275s`, and target ask is `$0.18–$0.82`.
3. **Manual `flip_5m` Criteria**: Let the sub-ms hot loop handle routine flips; trigger manual `flip_5m` only if an open position directly opposes a confirmed `4/5` or `5/5` quorum snap + CVD reversal with `secLeft >= 15`.
4. **Capital Scaling Discipline**:
   - Start at `maxOrderUsd: 5` or `10`.
   - Only raise `set_max_order` (`10 -> 15 -> 25`) after `>= 20` live trades with `winRatePct >= 56%` and `profitFactor >= 1.35`, never exceeding `5–8%` of `availableCashUsd`.
   - Cut `set_max_order` back to `5` immediately if drawdown exceeds `4%`.
5. **Maintenance Cadence**:
   - Call `redeem_positions` every 15 minutes (or after settled windows) to keep `USDC.e` available cash compounded.
   - Call `learn_run` every `15–25` closed trades so the Cold-Plane AI + Stage-2 Risk Critic builds numeric Mistake Guardrails.
   - Call `stop_entry` 2 minutes before major macro news (CPI/FOMC), then `arm` once spreads normalize.
   - Call `flush_disk` after changing strategies, micro-arb config, or `maxOrderUsd`.
   - Never blindly call `unlock_risk` on `MaxDrawdown` / `StoplossGuard` without first diagnosing recent trade losses and reducing `maxOrderUsd`.
