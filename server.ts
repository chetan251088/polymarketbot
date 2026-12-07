import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { z } from 'zod';
import {
  isAgentAuthConfigured,
  microArbConfigSchema,
  mountHermesControlPlane,
  verifyAgentBearerToken,
} from './src/server/agent/hermesControlPlane.ts';
import { PolyPulseEngine } from './src/server/engine/hftEngine.ts';
import { TelegramRpcService } from './src/server/telegram/telegramRpc.ts';
import type { StrategyId } from './src/shared/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const HEADLESS_MODE =
  process.env.HEADLESS_MODE === 'true' || process.argv.includes('--headless');
const STRATEGY_IDS = [
  'apex_crypto_scalper',
  'perp_polymarket_hedge',
  'cross_asset_lead_lag',
  'funding_carry_arb',
  'pre_res_gamma_scalp',
  'btc_latency_scalp',
  'clob_market_maker',
  'yes_no_parity_arb',
  'ofi_microstructure',
  'news_event_sniper',
  'hb_macd_bb_v1',
  'ft_supertrend_rsi',
  'hb_grid_strike',
] as const;

const masterControlSchema = z.object({
  action: z.enum(['arm', 'disarm', 'stop_entry', 'kill', 'reset_kill']),
});

const strategyPatchSchema = z.object({
  enabled: z.boolean().optional(),
  maxAllocationUsd: z.number().min(1).max(500).optional(),
  minEdgePct: z.number().min(0.001).max(0.25).optional(),
  cooldownSec: z.number().min(2).max(300).optional(),
  maxSpreadBps: z.number().min(20).max(1500).optional(),
  kellyMultiplier: z.number().min(0.05).max(1.0).optional(),
  tripleBarrier: z
    .object({
      takeProfitPct: z.number().min(0.005).max(0.5).optional(),
      stopLossPct: z.number().min(0.005).max(0.5).optional(),
      trailingActivationPct: z.number().min(0.003).max(0.3).optional(),
      trailingDeltaPct: z.number().min(0.002).max(0.2).optional(),
      timeLimitSec: z.number().min(15).max(900).optional(),
    })
    .optional(),
});

const protectionPatchSchema = z.object({
  stoplossGuard: z
    .object({
      enabled: z.boolean().optional(),
      lookbackSec: z.number().min(60).max(7200).optional(),
      tradeLimit: z.number().min(1).max(20).optional(),
      stopDurationSec: z.number().min(15).max(3600).optional(),
      onlyPerMarket: z.boolean().optional(),
    })
    .optional(),
  maxDrawdown: z
    .object({
      enabled: z.boolean().optional(),
      maxDrawdownPct: z.number().min(0.5).max(50).optional(),
      stopDurationSec: z.number().min(30).max(3600).optional(),
    })
    .optional(),
  cooldownPeriod: z
    .object({
      enabled: z.boolean().optional(),
      cooldownSec: z.number().min(0).max(600).optional(),
    })
    .optional(),
  exposureCap: z
    .object({
      enabled: z.boolean().optional(),
      maxTotalExposureUsd: z.number().min(10).max(50000).optional(),
      maxConcurrentPositions: z.number().min(1).max(25).optional(),
      maxSinglePositionUsd: z.number().min(1).max(500).optional(),
    })
    .optional(),
  toxicityShield: z
    .object({
      enabled: z.boolean().optional(),
      maxToxicityScore: z.number().min(0.2).max(0.99).optional(),
      maxFeedDivergenceBps: z.number().min(2).max(200).optional(),
    })
    .optional(),
});

const telegramCommandSchema = z.object({
  command: z.string().min(1).max(200),
});

const telegramPrefsSchema = z.object({
  alertsEnabled: z.boolean().optional(),
  alertOnEntry: z.boolean().optional(),
  alertOnExit: z.boolean().optional(),
  alertOnProtection: z.boolean().optional(),
  notificationScope: z.enum(['LIVE_ONLY', 'PAPER_ONLY', 'BOTH']).optional(),
  pollingEnabled: z.boolean().optional(),
});

const catalystInjectSchema = z.object({
  headline: z.string().min(4).max(160),
  sentiment: z.enum(['bullish', 'bearish']),
});

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  const server = http.createServer(app);
  const wss = HEADLESS_MODE ? null : new WebSocketServer({ server, path: '/ws' });

  const engine = new PolyPulseEngine({
    headlessMode: HEADLESS_MODE,
    agentAuthRequired: isAgentAuthConfigured(),
  });

  const broadcastState = (): void => {
    if (!wss || wss.clients.size === 0) return;
    const payload = JSON.stringify({
      type: 'snapshot',
      data: engine.getSnapshot(),
    });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  };

  const telegramRpc = new TelegramRpcService(engine, broadcastState);
  engine.setTelegramProviders(
    () => telegramRpc.getStatus(),
    () => telegramRpc.getLog(),
    () => telegramRpc.getPersistedPrefs(),
  );

  // Mount Hermes Agent Control Plane (/api/agent/manifest, /pulse, /stream, /exec)
  const { pushAgentEvent } = mountHermesControlPlane({
    app,
    engine,
    telegramRpc,
    headlessMode: HEADLESS_MODE,
    onMutated: broadcastState,
  });

  engine.setCallbacks({
    onAlert: (kind, msg, meta) => {
      telegramRpc.dispatchAlert(kind, msg, meta);
      pushAgentEvent('alert', { kind, message: msg, meta, ts: Date.now() });
    },
    onAgentEvent: (eventType, data) => {
      pushAgentEvent(eventType, data);
    },
  });

  engine.start();
  telegramRpc.start();

  // Coalesced Cold-Plane WebSocket push every 350ms ONLY when UI mode is enabled
  const broadcastTimer = HEADLESS_MODE ? null : setInterval(broadcastState, 350);

  wss?.on('connection', (ws) => {
    ws.send(
      JSON.stringify({
        type: 'snapshot',
        data: engine.getSnapshot(),
      }),
    );
  });

  // --- REST API Routes ---

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      headlessMode: HEADLESS_MODE,
      agentAuthRequired: isAgentAuthConfigured(),
      uptimeSec: engine.getSnapshot().engine.uptimeSec,
    });
  });

  app.get('/api/state', (req, res) => {
    if (HEADLESS_MODE && !verifyAgentBearerToken(req.headers.authorization)) {
      res.status(401).json({ ok: false, error: 'Unauthorized' });
      return;
    }
    res.json(engine.getSnapshot());
  });

  // --- BTC 5m Micro-Arb & Sub-Second Dynamic Flip Routes ---
  const microFlipSchema = z.object({
    targetSide: z.enum(['YES', 'NO']).optional(),
    sizeUsd: z.number().min(1).max(500).optional(),
    reason: z.string().max(160).optional(),
  });

  const maxOrderSchema = z.object({
    maxOrderUsd: z.number().min(1).max(500),
  });

  app.patch('/api/engine/max-order', (req, res) => {
    if (HEADLESS_MODE && !verifyAgentBearerToken(req.headers.authorization)) {
      res.status(401).json({ ok: false, error: 'Unauthorized' });
      return;
    }
    const parsed = maxOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'maxOrderUsd must be a number between 1 and 500' });
      return;
    }
    const maxOrderUsd = engine.setMaxOrderUsd(parsed.data.maxOrderUsd);
    broadcastState();
    res.json({ ok: true, maxOrderUsd });
  });

  app.patch('/api/micro-arb/config', (req, res) => {
    if (HEADLESS_MODE && !verifyAgentBearerToken(req.headers.authorization)) {
      res.status(401).json({ ok: false, error: 'Unauthorized' });
      return;
    }
    const parsed = microArbConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid BTC 5m Micro-Arb configuration' });
      return;
    }
    const config = engine.updateMicroArbConfig(parsed.data);
    broadcastState();
    res.json({ ok: true, microArbConfig: config });
  });

  app.post('/api/micro-arb/flip', (req, res) => {
    if (HEADLESS_MODE && !verifyAgentBearerToken(req.headers.authorization)) {
      res.status(401).json({ ok: false, error: 'Unauthorized' });
      return;
    }
    const parsed = microFlipSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid flip payload' });
      return;
    }
    const result = engine.forceFlip5m(parsed.data);
    broadcastState();
    if (!result.ok) {
      res.status(409).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/engine/master', (req, res) => {
    const parsed = masterControlSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid master control action' });
      return;
    }
    const result = engine.setMasterControl(parsed.data.action);
    broadcastState();
    res.json({ ok: true, ...result });
  });

  app.patch('/api/strategies/:id', (req, res) => {
    const id = req.params.id as StrategyId;
    if (!STRATEGY_IDS.includes(id)) {
      res.status(404).json({ ok: false, error: 'Unknown strategy controller ID' });
      return;
    }
    const parsed = strategyPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid strategy configuration values' });
      return;
    }
    const updated = engine.updateStrategy(id, parsed.data);
    broadcastState();
    res.json({ ok: true, strategy: updated });
  });

  app.post('/api/executors/:id/close', (req, res) => {
    const closed = engine.closeExecutor(req.params.id, 'Dashboard Manual Force Exit');
    if (!closed) {
      res.status(404).json({ ok: false, error: 'Active executor not found' });
      return;
    }
    broadcastState();
    res.json({ ok: true, executor: closed });
  });

  app.post('/api/executors/flatten', (_req, res) => {
    const count = engine.flattenAll('Dashboard Flatten All');
    broadcastState();
    res.json({ ok: true, closedCount: count });
  });

  app.patch('/api/protections', (req, res) => {
    const parsed = protectionPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid protection parameters' });
      return;
    }
    const updated = engine.protections.updateConfig(parsed.data as never);
    broadcastState();
    res.json({ ok: true, protections: updated });
  });

  app.delete('/api/locks/:target', (req, res) => {
    const removed = engine.protections.unlock(req.params.target);
    broadcastState();
    res.json({ ok: true, removed });
  });

  app.post('/api/telegram/command', (req, res) => {
    const parsed = telegramCommandSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid command text' });
      return;
    }
    const reply = telegramRpc.executeCommand(parsed.data.command, 'console');
    broadcastState();
    res.json({ ok: true, reply });
  });

  app.patch('/api/telegram/prefs', (req, res) => {
    const parsed = telegramPrefsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid Telegram alert preferences' });
      return;
    }
    const status = telegramRpc.updatePrefs(parsed.data);
    broadcastState();
    res.json({ ok: true, telegram: status });
  });

  app.post('/api/catalysts/inject', (req, res) => {
    const parsed = catalystInjectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid catalyst payload' });
      return;
    }
    const catalyst = engine.injectCatalyst(parsed.data.headline, parsed.data.sentiment);
    broadcastState();
    res.json({ ok: true, catalyst });
  });

  app.get('/api/clob/verify', async (_req, res) => {
    const status = await engine.syncClobState();
    broadcastState();
    res.json({ ok: true, clob: status });
  });

  app.post('/api/clob/verify', async (_req, res) => {
    const status = await engine.syncClobState();
    broadcastState();
    res.json({ ok: true, clob: status });
  });

  app.post('/api/clob/redeem', async (_req, res) => {
    const result = await engine.redeemResolvedPositions();
    broadcastState();
    res.json({ ok: true, ...result });
  });

  const perpOrderSchema = z.object({
    symbol: z.enum(['BTC-PERP', 'ETH-PERP', 'SOL-PERP']),
    side: z.enum(['LONG', 'SHORT']),
    leverage: z.number().min(1).max(25).optional(),
    marginUsd: z.number().min(1).max(500).optional(),
  });

  const perpConfigSchema = z.object({
    autoScalpEnabled: z.boolean().optional(),
    autoDeltaHedgeEnabled: z.boolean().optional(),
    defaultLeverage: z.number().min(1).max(25).optional(),
    maxPerpNotionalUsd: z.number().min(10).max(200000).optional(),
    defaultMarginUsd: z.number().min(1).max(500).optional(),
    takeProfitRoePct: z.number().min(0.01).max(1.5).optional(),
    stopLossRoePct: z.number().min(0.01).max(0.8).optional(),
    trailingActivationRoePct: z.number().min(0.005).max(0.8).optional(),
    trailingDeltaPct: z.number().min(0.0005).max(0.05).optional(),
    hedgeRatio: z.number().min(0).max(1).optional(),
  });

  app.post('/api/perp/order', (req, res) => {
    const parsed = perpOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid perpetual order payload' });
      return;
    }
    const pos = engine.openPerpPosition(parsed.data);
    if (!pos) {
      res.status(409).json({ ok: false, error: 'Unable to open perpetual position (margin/notional limit)' });
      return;
    }
    broadcastState();
    res.json({ ok: true, position: pos });
  });

  app.post('/api/perp/:id/close', (req, res) => {
    const closed = engine.closePerpPosition(req.params.id, 'Dashboard Perp Manual Close');
    if (!closed) {
      res.status(404).json({ ok: false, error: 'Perpetual position not found' });
      return;
    }
    broadcastState();
    res.json({ ok: true, position: closed });
  });

  app.post('/api/perp/flatten', (_req, res) => {
    const count = engine.flattenPerpPositions('Dashboard Perp Flatten All');
    broadcastState();
    res.json({ ok: true, closedCount: count });
  });

  app.patch('/api/perp/config', (req, res) => {
    const parsed = perpConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid perpetual desk configuration' });
      return;
    }
    const cfg = engine.updatePerpConfig(parsed.data);
    broadcastState();
    res.json({ ok: true, perpConfig: cfg });
  });

  // --- AI Learning Engine (Cold Plane — Never Blocks HFT Hot Loop) ---

  const learningConfigSchema = z.object({
    provider: z.enum(['openrouter', 'gemini']).optional(),
    openRouterModel: z
      .string()
      .min(3)
      .max(120)
      .regex(/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:-]+$/)
      .optional(),
    ensembleCriticEnabled: z.boolean().optional(),
    criticModel: z
      .string()
      .min(3)
      .max(120)
      .regex(/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:-]+$/)
      .optional(),
    autoLearnEveryNTrades: z.number().min(0).max(100).optional(),
    autoApplyGuardrails: z.boolean().optional(),
    autoApplyReworks: z.boolean().optional(),
    autoPromoteTournamentWinners: z.boolean().optional(),
    tournamentMinShadowTrades: z.number().min(4).max(60).optional(),
  });

  const routerConfigSchema = z.object({
    makerFirstEnabled: z.boolean().optional(),
    postOnlyCancelMs: z.number().min(150).max(5000).optional(),
    urgencyEdgeThresholdPct: z.number().min(0.008).max(0.15).optional(),
    makerRebateBps: z.number().min(0).max(25).optional(),
    takerFeeBps: z.number().min(0).max(50).optional(),
    adverseSpotMoveCancelBps: z.number().min(1.5).max(40).optional(),
  });

  app.patch('/api/router/config', (req, res) => {
    const parsed = routerConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid Smart Order Router settings' });
      return;
    }
    const routerConfig = engine.updateRouterConfig(parsed.data);
    broadcastState();
    res.json({ ok: true, routerConfig });
  });

  app.post('/api/persistence/flush', async (_req, res) => {
    engine.persistence.markDirty();
    await engine.persistence.flushAsync();
    broadcastState();
    res.json({ ok: true, persistence: engine.persistence.getStatus() });
  });

  const guardrailToggleSchema = z.object({
    enabled: z.boolean(),
  });

  const dynamicStrategyPatchSchema = z.object({
    enabled: z.boolean().optional(),
    shadowOnly: z.boolean().optional(),
  });

  const journalNoteSchema = z.object({
    note: z.string().max(280),
  });

  app.patch('/api/learning/config', (req, res) => {
    const parsed = learningConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid AI learning configuration or OpenRouter model slug' });
      return;
    }
    const config = engine.learning.updateConfig(parsed.data);
    broadcastState();
    res.json({ ok: true, config });
  });

  app.post('/api/learning/run', async (_req, res) => {
    const result = await engine.learning.runCycle('manual');
    broadcastState();
    if (!result.ok) {
      res.status(400).json(result);
      return;
    }
    res.json(result);
  });

  app.post('/api/learning/clusters/:id/promote', (req, res) => {
    const rule = engine.learning.promoteClusterToGuardrail(req.params.id);
    if (!rule) {
      res.status(404).json({ ok: false, error: 'Mistake cluster not found' });
      return;
    }
    broadcastState();
    res.json({ ok: true, guardrail: rule });
  });

  app.patch('/api/learning/guardrails/:id', (req, res) => {
    const parsed = guardrailToggleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid guardrail payload' });
      return;
    }
    const updated = engine.learning.toggleGuardrail(req.params.id, parsed.data.enabled);
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Guardrail rule not found' });
      return;
    }
    broadcastState();
    res.json({ ok: true, guardrail: updated });
  });

  app.delete('/api/learning/guardrails/:id', (req, res) => {
    const ok = engine.learning.deleteGuardrail(req.params.id);
    if (!ok) {
      res.status(404).json({ ok: false, error: 'Guardrail rule not found' });
      return;
    }
    broadcastState();
    res.json({ ok: true });
  });

  app.post('/api/learning/proposals/:id/apply', (req, res) => {
    const proposal = engine.learning.applyProposal(req.params.id);
    if (!proposal) {
      res.status(404).json({ ok: false, error: 'Strategy rework proposal not found' });
      return;
    }
    broadcastState();
    res.json({ ok: true, proposal });
  });

  app.post('/api/learning/proposals/:id/rollback', (req, res) => {
    const proposal = engine.learning.rollbackProposal(req.params.id);
    if (!proposal) {
      res.status(404).json({ ok: false, error: 'Unable to rollback proposal' });
      return;
    }
    broadcastState();
    res.json({ ok: true, proposal });
  });

  app.post('/api/learning/proposals/:id/dismiss', (req, res) => {
    const proposal = engine.learning.dismissProposal(req.params.id);
    if (!proposal) {
      res.status(404).json({ ok: false, error: 'Proposal not found' });
      return;
    }
    broadcastState();
    res.json({ ok: true, proposal });
  });

  app.patch('/api/learning/strategies/:id', (req, res) => {
    const parsed = dynamicStrategyPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid AI strategy update payload' });
      return;
    }
    const strategy = engine.learning.updateDynamicStrategy(req.params.id, parsed.data);
    if (!strategy) {
      res.status(404).json({ ok: false, error: 'AI strategy not found' });
      return;
    }
    broadcastState();
    res.json({ ok: true, strategy });
  });

  app.delete('/api/learning/strategies/:id', (req, res) => {
    const ok = engine.learning.deleteDynamicStrategy(req.params.id);
    if (!ok) {
      res.status(404).json({ ok: false, error: 'AI strategy not found' });
      return;
    }
    broadcastState();
    res.json({ ok: true });
  });

  app.post('/api/learning/journal/:id/note', (req, res) => {
    const parsed = journalNoteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Invalid journal note (max 280 chars)' });
      return;
    }
    const entry = engine.learning.addOperatorNote(req.params.id, parsed.data.note);
    if (!entry) {
      res.status(404).json({ ok: false, error: 'Journal entry not found' });
      return;
    }
    broadcastState();
    res.json({ ok: true, entry });
  });

  app.get('/api/export/config', (_req, res) => {
    const bundle = engine.exportConfigBundle();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="polypulse-config.json"');
    res.send(JSON.stringify(bundle, null, 2));
  });

  // --- Vite Middleware (Dev) or Static Assets (Prod) — Skipped Completely in HEADLESS_MODE ---
  if (!HEADLESS_MODE) {
    if (process.env.NODE_ENV !== 'production') {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(__dirname, 'dist');
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(
      HEADLESS_MODE
        ? `PolyPulse HEADLESS HFT Engine listening on http://0.0.0.0:${PORT} (UI disabled)`
        : `PolyPulse HFT Server listening on http://0.0.0.0:${PORT}`,
    );
  });

  const shutdown = (): void => {
    if (broadcastTimer) clearInterval(broadcastTimer);
    telegramRpc.stop();
    engine.stop();
    wss?.close();
    server.close();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void startServer();
