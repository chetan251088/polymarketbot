# Hermes Agent Skill — PolyPulse Headless HFT Control Plane

Use this guide when controlling **PolyPulse** in ultra-low-latency **Headless Bare-Metal Mode** on a Linux VPS.

## 1. Runtime Modes on Your VPS
- **Pure Headless (Maximum Speed, Zero UI, Zero Vite, Zero Dashboard WS)**:
  ```bash
  npm run headless
  ```
  Or with `systemd`: copy `deploy/polypulse-headless.service` to `/etc/systemd/system/` and run `sudo systemctl enable --now polypulse-headless`.
- **Zero-TCP Stdio IPC Mode (Direct Stdin/Stdout NDJSON Pipe)**:
  ```bash
  npx tsx headless.ts --stdio
  ```
- **On-Demand UI Mode (Whenever the human wants to inspect the browser dashboard)**:
  ```bash
  npm run build && npm start
  ```

## 2. Authentication (Remote VPS Security)
Set `AGENT_API_TOKEN` in `.env` on the VPS. Every HTTP request must pass:
```http
Authorization: Bearer <AGENT_API_TOKEN>
```
When `HEADLESS_HOST=127.0.0.1` (default), the control plane is only reachable locally by Hermes on the same VPS.

## 3. Core Agent Endpoints
- **Tool Discovery**: `GET /api/agent/manifest`
- **Sub-ms Compact Pulse (~1KB JSON)**: `GET /api/agent/pulse`
  Returns: 5-exchange BTC spot (`binance`, `coinbase`, `bybit`, `okx`, `kraken`), `quorumCount` (0..5), `impulse250ms`, `impulse1s`, `BTC-PERP` basis & 10s CVD, BTC 5m `priceToBeat` / `yesAsk` / `noAsk` / `fairUpProb` / `liveEdgeBps`, open positions, recent dynamic flips, and active risk locks.
- **Real-Time Event Push (SSE)**: `GET /api/agent/stream`
  Pushes `dynamic_flip`, `micro_entry`, `alert`, and 250ms compact `pulse` events immediately.
- **Unified Command Bus**: `POST /api/agent/exec`

## 4. Direct Hermes CLI Commands
```bash
# Inspect live 5-venue quorum, 5m edge & open positions (~1KB JSON)
npm run cli -- pulse

# Instantly enter BTC 5m UP (YES) or DOWN (NO)
npm run cli -- enter YES 250
npm run cli -- enter NO 250

# Atomic fraction-of-a-second YES <-> NO dynamic position reversal
npm run cli -- flip

# Tune sub-second BTC 5m micro-arb & dynamic reversal thresholds live
npm run cli -- config --auto-flip=true --quorum=3 --edge=0.011 --flip-ms=450 --flip-impulse=14 --max-flips=5

# Master risk controls
npm run cli -- arm
npm run cli -- stop_entry
npm run cli -- flatten
npm run cli -- kill

# Stream live flips & pulses
npm run cli -- watch
```
