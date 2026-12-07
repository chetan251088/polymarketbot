import crypto from 'crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import type { PolyPulseEngine } from '../engine/hftEngine.ts';
import type { TelegramRpcService } from '../telegram/telegramRpc.ts';
import type { StrategyId } from '../../shared/types.ts';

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

export const microArbConfigSchema = z.object({
  enabled: z.boolean().optional(),
  dynamicFlipEnabled: z.boolean().optional(),
  minVenueQuorum: z.number().min(2).max(5).optional(),
  minMicroEdgePct: z.number().min(0.003).max(0.12).optional(),
  entryCooldownMs: z.number().min(150).max(10_000).optional(),
  minFlipIntervalMs: z.number().min(150).max(10_000).optional(),
  flipImpulseUsd: z.number().min(4).max(150).optional(),
  flipProbShiftPct: z.number().min(0.015).max(0.25).optional(),
  maxFlipsPerWindow: z.number().min(1).max(12).optional(),
  maxSizeUsd: z.number().min(1).max(500).optional(),
});

const agentExecSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('pulse') }),
  z.object({ action: z.literal('arm') }),
  z.object({ action: z.literal('disarm') }),
  z.object({ action: z.literal('stop_entry') }),
  z.object({ action: z.literal('kill') }),
  z.object({ action: z.literal('reset_kill') }),
  z.object({
    action: z.literal('set_max_order'),
    maxOrderUsd: z.number().min(1).max(500),
  }),
  z.object({ action: z.literal('redeem_positions') }),
  z.object({
    action: z.literal('enter_5m'),
    side: z.enum(['YES', 'NO']),
    sizeUsd: z.number().min(1).max(500).optional(),
  }),
  z.object({
    action: z.literal('flip_5m'),
    targetSide: z.enum(['YES', 'NO']).optional(),
    sizeUsd: z.number().min(1).max(500).optional(),
    reason: z.string().max(160).optional(),
  }),
  z.object({
    action: z.literal('close_position'),
    executorId: z.string().min(2).max(80),
    reason: z.string().max(120).optional(),
  }),
  z.object({
    action: z.literal('flatten_all'),
    reason: z.string().max(120).optional(),
  }),
  z.object({
    action: z.literal('set_micro_arb'),
    patch: microArbConfigSchema,
  }),
  z.object({
    action: z.literal('toggle_strategy'),
    strategyId: z.enum(STRATEGY_IDS),
    enabled: z.boolean(),
  }),
  z.object({
    action: z.literal('update_router'),
    patch: z.object({
      makerFirstEnabled: z.boolean().optional(),
      postOnlyCancelMs: z.number().min(150).max(5000).optional(),
      urgencyEdgeThresholdPct: z.number().min(0.008).max(0.15).optional(),
      adverseSpotMoveCancelBps: z.number().min(1.5).max(40).optional(),
    }),
  }),
  z.object({
    action: z.literal('perp_open'),
    symbol: z.enum(['BTC-PERP', 'ETH-PERP', 'SOL-PERP']),
    side: z.enum(['LONG', 'SHORT']),
    leverage: z.number().min(1).max(25).optional(),
    marginUsd: z.number().min(1).max(500).optional(),
  }),
  z.object({
    action: z.literal('perp_close'),
    positionId: z.string().min(2).max(80),
  }),
  z.object({ action: z.literal('perp_flatten') }),
  z.object({
    action: z.literal('unlock_risk'),
    target: z.string().min(1).max(60),
  }),
  z.object({ action: z.literal('learn_run') }),
  z.object({ action: z.literal('flush_disk') }),
  z.object({
    action: z.literal('telegram_cmd'),
    command: z.string().min(1).max(160),
  }),
]);

export type AgentExecRequest = z.infer<typeof agentExecSchema>;

/**
 * Constant-time Bearer token check when AGENT_API_TOKEN is configured in process.env.
 * Protects remote VPS deployments so only authorized Hermes agents can command the bot.
 */
export function verifyAgentBearerToken(authHeader: string | undefined): boolean {
  const expected = (process.env.AGENT_API_TOKEN ?? '').trim();
  if (!expected) return true; // Local / preview mode when unset
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const provided = authHeader.slice(7).trim();
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function isAgentAuthConfigured(): boolean {
  return Boolean((process.env.AGENT_API_TOKEN ?? '').trim());
}

/**
 * Shared synchronous/async command executor usable by BOTH HTTP `/api/agent/exec`
 * AND Headless NDJSON stdio (`--stdio`) for zero-network-hop local Hermes Agent integration.
 */
export async function executeAgentCommand(
  rawInput: unknown,
  engine: PolyPulseEngine,
  telegramRpc: TelegramRpcService | null,
  onMutated?: () => void,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const parsed = agentExecSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      status: 400,
      body: { ok: false, error: 'Invalid agent command payload', issues: parsed.error.issues },
    };
  }

  const cmd = parsed.data;
  const t0 = performance.now();

  switch (cmd.action) {
    case 'pulse':
      return {
        status: 200,
        body: { ok: true, execUs: Math.round((performance.now() - t0) * 1000), pulse: engine.getAgentPulse() },
      };

    case 'arm':
    case 'disarm':
    case 'stop_entry':
    case 'kill':
    case 'reset_kill': {
      const result = engine.setMasterControl(cmd.action);
      onMutated?.();
      return {
        status: 200,
        body: { ok: true, action: cmd.action, ...result, execUs: Math.round((performance.now() - t0) * 1000) },
      };
    }

    case 'set_max_order': {
      const maxOrderUsd = engine.setMaxOrderUsd(cmd.maxOrderUsd);
      onMutated?.();
      return {
        status: 200,
        body: { ok: true, action: 'set_max_order', maxOrderUsd, execUs: Math.round((performance.now() - t0) * 1000) },
      };
    }

    case 'redeem_positions': {
      const redeem = await engine.redeemResolvedPositions();
      onMutated?.();
      return {
        status: 200,
        body: { ok: true, action: 'redeem_positions', ...redeem, execUs: Math.round((performance.now() - t0) * 1000) },
      };
    }

    case 'enter_5m': {
      const opened = engine.forceEnter(cmd.side, 'pm-btc-5m-updown', cmd.sizeUsd ?? engine.getMaxOrderUsd());
      if (!opened) {
        return { status: 409, body: { ok: false, error: 'Unable to enter BTC 5m position' } };
      }
      onMutated?.();
      return {
        status: 200,
        body: { ok: true, action: 'enter_5m', executor: opened, execUs: Math.round((performance.now() - t0) * 1000) },
      };
    }

    case 'flip_5m': {
      const res = engine.forceFlip5m({
        targetSide: cmd.targetSide,
        sizeUsd: cmd.sizeUsd,
        reason: cmd.reason,
      });
      if (!res.ok) return { status: 409, body: res };
      onMutated?.();
      return {
        status: 200,
        body: { ...res, action: 'flip_5m', execUs: Math.round((performance.now() - t0) * 1000) },
      };
    }

    case 'close_position': {
      const closed = engine.closeExecutor(cmd.executorId, cmd.reason ?? 'Hermes Agent Close');
      if (!closed) return { status: 404, body: { ok: false, error: 'Active executor not found' } };
      onMutated?.();
      return { status: 200, body: { ok: true, executor: closed } };
    }

    case 'flatten_all': {
      const closedCount = engine.flattenAll(cmd.reason ?? 'Hermes Agent Flatten All');
      onMutated?.();
      return { status: 200, body: { ok: true, closedCount } };
    }

    case 'set_micro_arb': {
      const microArbConfig = engine.updateMicroArbConfig(cmd.patch);
      onMutated?.();
      return { status: 200, body: { ok: true, microArbConfig } };
    }

    case 'toggle_strategy': {
      const strategy = engine.updateStrategy(cmd.strategyId as StrategyId, { enabled: cmd.enabled });
      onMutated?.();
      return { status: 200, body: { ok: true, strategy } };
    }

    case 'update_router': {
      const routerConfig = engine.updateRouterConfig(cmd.patch);
      onMutated?.();
      return { status: 200, body: { ok: true, routerConfig } };
    }

    case 'perp_open': {
      const pos = engine.openPerpPosition({
        symbol: cmd.symbol,
        side: cmd.side,
        leverage: cmd.leverage,
        marginUsd: cmd.marginUsd,
        rationale: 'Hermes Agent Autonomous Perpetual Order',
      });
      if (!pos) return { status: 409, body: { ok: false, error: 'Perp margin/notional cap reached' } };
      onMutated?.();
      return { status: 200, body: { ok: true, position: pos } };
    }

    case 'perp_close': {
      const pos = engine.closePerpPosition(cmd.positionId, 'Hermes Agent Perp Close');
      if (!pos) return { status: 404, body: { ok: false, error: 'Perp position not found' } };
      onMutated?.();
      return { status: 200, body: { ok: true, position: pos } };
    }

    case 'perp_flatten': {
      const closedCount = engine.flattenPerpPositions('Hermes Agent Perp Flatten');
      onMutated?.();
      return { status: 200, body: { ok: true, closedCount } };
    }

    case 'unlock_risk': {
      const removed = engine.protections.unlock(cmd.target);
      onMutated?.();
      return { status: 200, body: { ok: true, removed } };
    }

    case 'learn_run': {
      const result = await engine.learning.runCycle('manual');
      onMutated?.();
      return { status: result.ok ? 200 : 400, body: result as unknown as Record<string, unknown> };
    }

    case 'flush_disk': {
      engine.persistence.markDirty();
      await engine.persistence.flushAsync();
      return { status: 200, body: { ok: true, persistence: engine.persistence.getStatus() } };
    }

    case 'telegram_cmd': {
      if (!telegramRpc) {
        return { status: 400, body: { ok: false, error: 'Telegram RPC disabled in current headless session' } };
      }
      const reply = telegramRpc.executeCommand(cmd.command, 'console');
      onMutated?.();
      return { status: 200, body: { ok: true, reply } };
    }
  }
}

export function buildAgentManifest(headlessMode: boolean): Record<string, unknown> {
  return {
    name: 'PolyPulse HFT Headless Agent Control Plane',
    version: '2.5.0',
    runtimeMode: headlessMode ? 'headless_bare_metal' : 'hybrid_ui_and_agent',
    auth: {
      bearerRequired: isAgentAuthConfigured(),
      header: 'Authorization: Bearer <AGENT_API_TOKEN>',
    },
    endpoints: {
      manifest: 'GET /api/agent/manifest',
      pulse: 'GET /api/agent/pulse (compact ~1KB sub-ms telemetry)',
      stream: 'GET /api/agent/stream (real-time SSE push for flips, entries, exits, 250ms pulses)',
      exec: 'POST /api/agent/exec (single unified tool execution bus)',
    },
    actions: [
      { action: 'pulse', description: 'Return compact real-time 5-exchange spot, quorum, BTC 5m book, open positions, flips, maxOrderUsd, and P&L.' },
      { action: 'set_max_order', params: { maxOrderUsd: '1..500 (default 10)' }, description: 'Dynamically update global max USD order size across CLOB, Protections, Micro-Arb, and Perps (persisted to disk).' },
      { action: 'redeem_positions', description: 'Redeem all resolved winning Polymarket CTF positions on-chain back to USDC.e and refresh wallet balance.' },
      { action: 'enter_5m', params: { side: 'YES | NO', sizeUsd: '1..maxOrderUsd' }, description: 'Immediately snipe BTC 5m UP (YES) or DOWN (NO) IOC.' },
      { action: 'flip_5m', params: { targetSide: 'optional YES | NO', sizeUsd: 'optional', reason: 'optional' }, description: 'Atomically close open BTC 5m position and reverse into opposite side in <1ms.' },
      { action: 'set_micro_arb', params: { patch: 'MicroArbConfig partial' }, description: 'Tune quorum threshold, micro-edge %, flip impulse $, flip interval ms, max flips per window, or toggle auto-flip.' },
      { action: 'arm', description: 'Arm trading engine (live paper or live CLOB mode).' },
      { action: 'disarm', description: 'Disarm engine immediately and cancel resting quotes.' },
      { action: 'stop_entry', description: 'Drain mode: block new entries while letting TripleBarrier manage open positions.' },
      { action: 'kill', description: 'Emergency kill switch: halt trading, cancel all orders, flatten all Polymarket & Perp positions.' },
      { action: 'reset_kill', description: 'Reset kill switch and re-arm.' },
      { action: 'flatten_all', description: 'Close all active Polymarket & Perpetual positions immediately.' },
      { action: 'close_position', params: { executorId: 'string' }, description: 'Force close a specific Polymarket PositionExecutor.' },
      { action: 'toggle_strategy', params: { strategyId: STRATEGY_IDS, enabled: 'boolean' }, description: 'Enable or disable any of the 13 modular strategy controllers.' },
      { action: 'update_router', params: { patch: 'SmartOrderRouterConfig partial' }, description: 'Update Maker-First Post-Only Smart Order Router settings.' },
      { action: 'perp_open', params: { symbol: 'BTC-PERP|ETH-PERP|SOL-PERP', side: 'LONG|SHORT', leverage: '1..25', marginUsd: '1..maxOrderUsd' }, description: 'Open isolated perpetual futures position.' },
      { action: 'perp_close', params: { positionId: 'string' }, description: 'Close a perpetual position.' },
      { action: 'perp_flatten', description: 'Flatten all open perpetual positions.' },
      { action: 'unlock_risk', params: { target: 'all | lockId' }, description: 'Clear active Freqtrade risk protection locks.' },
      { action: 'learn_run', description: 'Trigger asynchronous Cold-Plane AI Post-Mortem + Stage-2 Risk Critic cycle.' },
      { action: 'flush_disk', description: 'Force immediate atomic flush to data/polypulse-memory.json.' },
    ],
  };
}

/**
 * Mounts the ultra-fast Hermes Agent Control Plane onto an Express app.
 * Also supports real-time SSE event pushing for dynamic flips and micro-entries.
 */
export function mountHermesControlPlane(params: {
  app: Express;
  engine: PolyPulseEngine;
  telegramRpc: TelegramRpcService | null;
  headlessMode: boolean;
  onMutated?: () => void;
}): { pushAgentEvent: (eventType: string, data: Record<string, unknown>) => void } {
  const { app, engine, telegramRpc, headlessMode, onMutated } = params;
  const sseClients = new Set<Response>();

  const pushAgentEvent = (eventType: string, data: Record<string, unknown>): void => {
    if (sseClients.size === 0) return;
    const frame = `event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(frame);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  // Compact 250ms pulse push strictly when an SSE agent client is subscribed
  const sseTimer = setInterval(() => {
    if (sseClients.size === 0) return;
    pushAgentEvent('pulse', engine.getAgentPulse());
  }, 250);
  sseTimer.unref?.();

  const agentAuthGuard = (req: Request, res: Response, next: NextFunction): void => {
    if (!verifyAgentBearerToken(req.headers.authorization)) {
      res.status(401).json({
        ok: false,
        error: 'Unauthorized: valid Authorization: Bearer <AGENT_API_TOKEN> required',
      });
      return;
    }
    next();
  };

  app.get('/api/agent/manifest', agentAuthGuard, (_req, res) => {
    res.json(buildAgentManifest(headlessMode));
  });

  app.get('/api/agent/pulse', agentAuthGuard, (_req, res) => {
    res.json(engine.getAgentPulse());
  });

  app.get('/api/agent/stream', agentAuthGuard, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    sseClients.add(res);
    res.write(`event: pulse\ndata: ${JSON.stringify(engine.getAgentPulse())}\n\n`);
    req.on('close', () => {
      sseClients.delete(res);
    });
  });

  app.post('/api/agent/exec', agentAuthGuard, async (req, res) => {
    const out = await executeAgentCommand(req.body, engine, telegramRpc, onMutated);
    res.status(out.status).json(out.body);
  });

  return { pushAgentEvent };
}
