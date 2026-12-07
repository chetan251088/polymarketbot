import 'dotenv/config';
import express from 'express';
import http from 'http';
import readline from 'readline';
import {
  executeAgentCommand,
  isAgentAuthConfigured,
  mountHermesControlPlane,
  verifyAgentBearerToken,
} from './src/server/agent/hermesControlPlane.ts';
import { PolyPulseEngine } from './src/server/engine/hftEngine.ts';
import { TelegramRpcService } from './src/server/telegram/telegramRpc.ts';

/**
 * PolyPulse Bare-Metal Headless HFT Daemon (Zero UI / Zero Vite / Zero Dashboard WS Overhead).
 *
 * Designed for remote Linux VPS deployments controlled autonomously by a Hermes Agent:
 *   - Runs all 9 live feeds (Binance, Coinbase, Bybit, OKX, Kraken, Binance Perp,
 *     Polymarket Gamma, Polymarket CLOB REST, Polymarket CLOB L2 WS)
 *   - Runs sub-millisecond BTC 5m Micro-Arb & Dynamic Fraction-of-a-Second Flip Engine
 *   - Exposes compact ~1KB /api/agent/pulse, real-time SSE /api/agent/stream, and /api/agent/exec
 *   - Optional --stdio NDJSON mode for zero-TCP-overhead local IPC with Hermes Agent
 *   - Binds to 127.0.0.1 by default (set HEADLESS_HOST=0.0.0.0 + AGENT_API_TOKEN for remote access)
 */
async function startHeadlessDaemon(): Promise<void> {
  const port = Number(process.env.HEADLESS_PORT || process.env.PORT || 3000);
  const host = (process.env.HEADLESS_HOST || '127.0.0.1').trim();
  const stdioMode = process.argv.includes('--stdio') || process.env.HEADLESS_STDIO === 'true';
  const disableTelegram = process.env.DISABLE_TELEGRAM === 'true';
  const authRequired = isAgentAuthConfigured();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '128kb' }));

  const engine = new PolyPulseEngine({
    headlessMode: true,
    agentAuthRequired: authRequired,
  });

  const telegramRpc = disableTelegram ? null : new TelegramRpcService(engine, () => {});
  if (telegramRpc) {
    engine.setTelegramProviders(
      () => telegramRpc.getStatus(),
      () => telegramRpc.getLog(),
      () => telegramRpc.getPersistedPrefs(),
    );
  }

  const { pushAgentEvent } = mountHermesControlPlane({
    app,
    engine,
    telegramRpc,
    headlessMode: true,
  });

  engine.setCallbacks({
    onAlert: (kind, msg, meta) => {
      telegramRpc?.dispatchAlert(kind, msg, meta);
      pushAgentEvent('alert', { kind, message: msg, meta, ts: Date.now() });
      if (stdioMode) {
        process.stdout.write(`${JSON.stringify({ event: 'alert', kind, message: msg, ts: Date.now() })}\n`);
      }
    },
    onAgentEvent: (eventType, data) => {
      pushAgentEvent(eventType, data);
      if (stdioMode) {
        process.stdout.write(`${JSON.stringify({ event: eventType, data, ts: Date.now() })}\n`);
      }
    },
  });

  app.get('/api/health', (_req, res) => {
    const snap = engine.getAgentPulse();
    res.json({
      ok: true,
      mode: 'headless_bare_metal',
      authRequired,
      engine: snap.engine,
    });
  });

  // Protected full-state inspection endpoint if operator wants an occasional raw JSON dump
  app.get('/api/state', (req, res) => {
    if (!verifyAgentBearerToken(req.headers.authorization)) {
      res.status(401).json({ ok: false, error: 'Unauthorized' });
      return;
    }
    res.json(engine.getSnapshot());
  });

  engine.start();
  telegramRpc?.start();

  const server = http.createServer(app);
  server.listen(port, host, () => {
    const bootMsg = {
      event: 'ready',
      mode: 'headless_bare_metal',
      url: `http://${host}:${port}`,
      authRequired,
      stdioMode,
      endpoints: ['/api/health', '/api/agent/manifest', '/api/agent/pulse', '/api/agent/stream', '/api/agent/exec'],
    };
    if (stdioMode) {
      process.stdout.write(`${JSON.stringify(bootMsg)}\n`);
    } else {
      console.log(`[PolyPulse HEADLESS] Bare-metal HFT engine live at http://${host}:${port} (UI disabled, auth=${authRequired ? 'BEARER' : 'LOCAL_OPEN'})`);
    }
  });

  // Optional zero-network NDJSON stdin/stdout command loop for Hermes Agent IPC
  if (stdioMode) {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      void (async () => {
        try {
          const parsed = JSON.parse(trimmed) as { id?: string; [k: string]: unknown };
          const reqId = typeof parsed.id === 'string' ? parsed.id : undefined;
          const result = await executeAgentCommand(parsed, engine, telegramRpc);
          process.stdout.write(`${JSON.stringify({ id: reqId, status: result.status, ...result.body })}\n`);
        } catch {
          process.stdout.write(`${JSON.stringify({ ok: false, error: 'Invalid JSON line on stdin' })}\n`);
        }
      })();
    });
  }

  const shutdown = (): void => {
    telegramRpc?.stop();
    engine.stop();
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void startHeadlessDaemon();
