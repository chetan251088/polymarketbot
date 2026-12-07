import type {
  AggregatedBtcState,
  ApexSignalState,
  DecisionTrace,
  EngineMode,
  EngineRuntimeState,
  EngineSnapshot,
  EquityPoint,
  MicroArbConfig,
  MicroFlipEvent,
  NewsCatalystEvent,
  PerpDeskConfig,
  PerpPositionRecord,
  PerpSymbol,
  PolymarketClobStatus,
  PolymarketContract,
  PositionExecutorRecord,
  ProtectionLock,
  ProtectionRulesConfig,
  SmartOrderRouterConfig,
  StrategyControllerConfig,
  StrategyId,
  StrategyMetrics,
  TelegramMessage,
  TelegramStatus,
} from '../../shared/types.ts';
import { PolymarketClobAdapter } from '../execution/polymarketClobAdapter.ts';
import { PerpFeedService } from '../feeds/perpFeed.ts';
import { PolymarketScanner } from '../feeds/polymarketScanner.ts';
import { PriceAggregator } from '../feeds/priceAggregator.ts';
import { AiLearningEngine, type HotMetricContext } from '../learning/aiLearningEngine.ts';
import { PersistenceStore, type PersistedTelegramPrefs } from '../storage/persistenceStore.ts';
import { MicroArbFlipEngine } from './microArbEngine.ts';
import { computeApexSignal, PerpExecutionEngine } from './perpEngine.ts';
import { ProtectionManager } from './protections.ts';
import { SmartOrderRouter, type RoutedFillResult } from './smartOrderRouter.ts';
import { DEFAULT_STRATEGIES, evaluateStrategyControllers } from './strategies.ts';

const STARTING_EQUITY_USD = 10_000;
const DEFAULT_MAX_ORDER_USD = 10;
const MIN_CONFIG_MAX_ORDER_USD = 1;
const MAX_CONFIG_MAX_ORDER_USD = 500;
const HARD_LOSS_SWITCH_USD = 5;
const MAX_TRACES = 120;
const MAX_CLOSED = 100;
const MAX_EQUITY_POINTS = 120;

export interface EngineCallbacks {
  onAlert?: (
    kind: 'entry' | 'exit' | 'protection' | 'kill',
    message: string,
    meta?: { executorId?: string; lockId?: string; sourceMode?: 'LIVE' | 'PAPER' | 'SYSTEM' },
  ) => void;
  onAgentEvent?: (eventType: string, data: Record<string, unknown>) => void;
}

/**
 * PolyPulse Core HFT Engine.
 * Hot Plane: Sub-millisecond tick evaluation, 10 strategy controllers (including Flagship Apex 6-Factor
 *            Microstructure Scalper + Perpetuals/Polymarket Delta Hedge), Freqtrade protections,
 *            and autonomous Hummingbot TripleBarrier PositionExecutors + Isolated Perpetual Engine.
 * Cold Plane: Coalesced state snapshots pushed to WebSocket subscribers & Telegram RPC.
 */
export class PolyPulseEngine {
  public readonly aggregator = new PriceAggregator();
  public readonly scanner = new PolymarketScanner();
  public readonly perpFeed = new PerpFeedService();
  public readonly perpEngine = new PerpExecutionEngine();
  public readonly protections = new ProtectionManager();
  public readonly clobAdapter = new PolymarketClobAdapter();
  public readonly learning = new AiLearningEngine();
  public readonly router = new SmartOrderRouter();
  public readonly microArb = new MicroArbFlipEngine();
  public readonly persistence = new PersistenceStore();

  public readonly headlessMode: boolean;
  public readonly agentAuthRequired: boolean;

  private strategies: StrategyControllerConfig[] = structuredClone(DEFAULT_STRATEGIES);
  private strategyMetrics: Record<StrategyId, StrategyMetrics>;
  private activeExecutors: PositionExecutorRecord[] = [];
  private closedExecutors: PositionExecutorRecord[] = [];
  private traces: DecisionTrace[] = [];
  private equityCurve: EquityPoint[] = [];
  private latestApex: ApexSignalState;

  private latencySamplesUs: number[] = [];
  private lastBlockedTraceByKey = new Map<string, number>();
  private lastStrategyTradeTs = new Map<string, number>();
  private grossProfitUsd = 0;
  private grossLossUsd = 0;
  private clobSyncTimer: NodeJS.Timeout | null = null;
  private clobBootSynced = false;
  private liveCashUsd: number | null = null;
  private livePositionsValueUsd = 0;
  private liveBaselineEquityUsd: number | null = null;
  private liveInitPending =
    (process.env.POLYMARKET_LIVE_TRADING ?? 'false').trim().toLowerCase() === 'true';
  private pendingLiveMarketIds = new Set<string>();
  private pendingCloseExecutorIds = new Set<string>();
  private lastCloseRetryAt = new Map<string, number>();
  private lastLossSwitchAt = new Map<string, number>();
  private lastMarketCloseAt = new Map<string, number>();
  private restoredTelegramPrefs: PersistedTelegramPrefs | null = null;
  private lastBtc5mRolloverBucket = 0;
  private lastBtc15mRolloverBucket = 0;
  private traceSeq = 0;
  private maxOrderUsd = DEFAULT_MAX_ORDER_USD;
  private customMaxOrderConfigured = false;

  private engine: EngineRuntimeState = {
    // Boot DISARMED (2026-12-07): a restart must never silently resume live trading
    // (restart after the day-stop flatten re-armed and re-opened positions). The
    // operator arms explicitly via /api/agent/exec {"action":"arm"} after boot.
    armed: false,
    mode: 'paper',
    killSwitchEngaged: false,
    maxOrderUsd: DEFAULT_MAX_ORDER_USD,
    startingEquityUsd: STARTING_EQUITY_USD,
    equityUsd: STARTING_EQUITY_USD,
    availableCashUsd: STARTING_EQUITY_USD,
    totalExposureUsd: 0,
    realizedPnlUsd: 0,
    unrealizedPnlUsd: 0,
    peakEquityUsd: STARTING_EQUITY_USD,
    currentDrawdownPct: 0,
    totalClosedTrades: 0,
    totalWins: 0,
    winRatePct: 0,
    profitFactor: 0,
    avgTickToTradeUs: 0,
    p99TickToTradeUs: 0,
    ticksProcessed: 0,
    uptimeSec: 0,
    startedAt: Date.now(),
  };

  private telegramStatusProvider: () => TelegramStatus = () => ({
    liveConnected: false,
    pollingEnabled: false,
    isPreviewEnvironment: false,
    instanceLabel: 'local',
    conflictWarning: null,
    botUsername: null,
    chatConfigured: false,
    maskedChatId: null,
    alertsEnabled: true,
    alertOnEntry: true,
    alertOnExit: true,
    alertOnProtection: true,
    notificationScope: 'BOTH',
    messagesProcessed: 0,
  });
  private telegramLogProvider: () => TelegramMessage[] = () => [];
  private telegramPrefsProvider: () => PersistedTelegramPrefs = () => ({});
  private callbacks: EngineCallbacks = {};

  constructor(options?: { headlessMode?: boolean; agentAuthRequired?: boolean }) {
    this.headlessMode = Boolean(options?.headlessMode);
    this.agentAuthRequired = Boolean(options?.agentAuthRequired);
    this.strategyMetrics = this.initMetrics();
    this.latestApex = computeApexSignal({
      btc: this.aggregator.getState(),
      btcPerp: this.perpFeed.getMarket('BTC-PERP'),
      btc5m: this.scanner.getMarket('pm-btc-5m-updown'),
    });
    this.equityCurve.push({
      ts: Date.now(),
      equityUsd: STARTING_EQUITY_USD,
      realizedPnlUsd: 0,
    });
    this.learning.bindContext({
      getStrategies: () => structuredClone(this.strategies),
      getStrategyMetrics: () => structuredClone(this.strategyMetrics),
      getRecentTraces: () => this.traces.slice(0, 40).map((t) => ({ ...t })),
      getExecutionQuality: () => this.router.getQualityMetrics(this.scanner.clobWs.getStats()),
      getPersistenceStatus: () => this.persistence.getStatus(),
      applyStrategyPatch: (id, patch) => this.updateStrategy(id, patch),
      onDirty: () => this.persistence.markDirty(),
      onAlert: (msg) => this.callbacks.onAlert?.('protection', msg),
    });

    // Hydrate durable AI Learning memory, Guardrails, Shadow Tournament & Strategy/Router/MicroArb tuning from disk
    const saved = this.persistence.loadSync();
    if (saved) {
      if (typeof saved.maxOrderUsd === 'number' && Number.isFinite(saved.maxOrderUsd)) {
        this.setMaxOrderUsd(saved.maxOrderUsd, false);
      }
      if (saved.routerConfig) {
        this.router.updateConfig(saved.routerConfig);
      }
      if (saved.microArbConfig) {
        // Automatically align saved MicroArb thresholds to quick-arb anti-whipsaw calibration
        const upgradedMicro = {
          ...saved.microArbConfig,
          minMicroEdgePct: Math.max(0.015, Math.min(0.02, saved.microArbConfig.minMicroEdgePct ?? 0.016)),
          entryCooldownMs: Math.max(4_000, Math.min(8_000, saved.microArbConfig.entryCooldownMs ?? 5_000)),
          minFlipIntervalMs: Math.max(7_000, Math.min(12_000, saved.microArbConfig.minFlipIntervalMs ?? 8_000)),
          flipImpulseUsd: Math.max(18, Math.min(26, saved.microArbConfig.flipImpulseUsd ?? 20)),
          flipProbShiftPct: Math.max(0.065, Math.min(0.1, saved.microArbConfig.flipProbShiftPct ?? 0.075)),
          maxFlipsPerWindow: Math.min(2, saved.microArbConfig.maxFlipsPerWindow ?? 2),
        };
        this.microArb.updateConfig(upgradedMicro);
      }
      if (saved.telegramPrefs) {
        this.restoredTelegramPrefs = saved.telegramPrefs;
      }
      if (Array.isArray(saved.strategies)) {
        const legacyConflictingIds = new Set<StrategyId>([
          'hb_grid_strike',
          'clob_market_maker',
          'yes_no_parity_arb',
          'news_event_sniper',
          'funding_carry_arb',
          'hb_macd_bb_v1',
          'ft_supertrend_rsi',
          'perp_polymarket_hedge',
          'cross_asset_lead_lag',
        ]);
        for (const s of saved.strategies) {
          const isLegacyTightSl = (s.tripleBarrier?.stopLossPct ?? 0) < 0.08;
          const isOverWideTp = (s.tripleBarrier?.takeProfitPct ?? 0) >= 0.19;
          const defStrat = DEFAULT_STRATEGIES.find((d) => d.id === s.id);
          this.updateStrategy(s.id, {
            enabled: isLegacyTightSl && legacyConflictingIds.has(s.id) ? false : s.enabled,
            maxAllocationUsd: Math.min(this.maxOrderUsd, s.maxAllocationUsd),
            minEdgePct: defStrat
              ? Math.max(0.015, Math.min(defStrat.minEdgePct, s.minEdgePct < 0.015 ? defStrat.minEdgePct : s.minEdgePct))
              : s.minEdgePct,
            cooldownSec: Math.max(12, Math.min(20, s.cooldownSec)),
            maxSpreadBps: Math.min(360, s.maxSpreadBps),
            kellyMultiplier: s.kellyMultiplier,
            tripleBarrier: (isLegacyTightSl || isOverWideTp) && defStrat ? defStrat.tripleBarrier : s.tripleBarrier,
          });
        }
      }
      this.learning.hydrateFromDisk(saved);
    }
  }

  public getMaxOrderUsd(): number {
    return this.maxOrderUsd;
  }

  private getEffectiveBtcUpDownCapUsd(): number {
    return this.customMaxOrderConfigured ? this.maxOrderUsd : Math.min(5, this.maxOrderUsd);
  }

  public setMaxOrderUsd(amountUsd: number, markDirty = true): number {
    const prevCap = this.maxOrderUsd;
    const clamped =
      Math.round(
        Math.max(MIN_CONFIG_MAX_ORDER_USD, Math.min(MAX_CONFIG_MAX_ORDER_USD, amountUsd)) * 100,
      ) / 100;
    this.maxOrderUsd = clamped;
    this.customMaxOrderConfigured = true;
    this.engine.maxOrderUsd = clamped;
    this.clobAdapter.setMaxOrderUsd(clamped);
    this.protections.setHardMaxOrderUsd(clamped);
    this.microArb.setHardMaxOrderUsd(clamped);
    this.perpEngine.setHardMaxOrderUsd(clamped);
    for (const s of this.strategies) {
      if (s.maxAllocationUsd > clamped || s.maxAllocationUsd >= prevCap - 0.01) {
        s.maxAllocationUsd = clamped;
      }
    }
    if (markDirty) {
      this.persistence.markDirty();
    }
    return clamped;
  }

  public setCallbacks(cb: EngineCallbacks): void {
    this.callbacks = cb;
  }

  public getRestoredTelegramPrefs(): PersistedTelegramPrefs | null {
    return this.restoredTelegramPrefs;
  }

  public setTelegramProviders(
    statusFn: () => TelegramStatus,
    logFn: () => TelegramMessage[],
    prefsFn?: () => PersistedTelegramPrefs,
  ): void {
    this.telegramStatusProvider = statusFn;
    this.telegramLogProvider = logFn;
    if (prefsFn) this.telegramPrefsProvider = prefsFn;
  }

  private initMetrics(): Record<StrategyId, StrategyMetrics> {
    const map = {} as Record<StrategyId, StrategyMetrics>;
    for (const s of this.strategies) {
      map[s.id] = {
        id: s.id,
        signalsEvaluated: 0,
        signalsApproved: 0,
        signalsBlocked: 0,
        activeExecutors: 0,
        closedTrades: 0,
        wins: 0,
        losses: 0,
        winRatePct: 0,
        realizedPnlUsd: 0,
        unrealizedPnlUsd: 0,
        avgEdgePct: 0,
        avgHoldSec: 0,
        lastSignalTs: null,
      };
    }
    return map;
  }

  public start(): void {
    this.aggregator.onTick((btcState) => {
      this.onHotTick(btcState);
    });
    this.aggregator.start();
    this.scanner.start();
    this.perpFeed.start();
    this.persistence.start(() => ({
      version: 2,
      savedAt: Date.now(),
      maxOrderUsd: this.maxOrderUsd,
      routerConfig: this.router.getConfig(),
      microArbConfig: this.microArb.getConfig(),
      telegramPrefs: this.telegramPrefsProvider(),
      strategies: structuredClone(this.strategies),
      ...this.learning.exportForPersistence(),
    }));
    void this.syncClobState();
    this.clobSyncTimer = setInterval(() => {
      if (this.clobAdapter.getStatus().privateKeyConfigured) {
        void this.syncClobState();
      }
    }, 20_000);
  }

  public stop(): void {
    if (this.clobSyncTimer) {
      clearInterval(this.clobSyncTimer);
      this.clobSyncTimer = null;
    }
    this.persistence.flushSyncAndStop();
    this.aggregator.stop();
    this.scanner.stop();
    this.perpFeed.stop();
  }

  /**
   * Verifies Polymarket CLOB L1/L2 auth + real Polygon USDC.e/pUSD free cash +
   * Polymarket Data API v2 open positions and portfolio value.
   * Reconciles PolyPulse active executors and true total equity (Free Cash + Open Positions)
   * with Polymarket Portfolio so they never diverge or trigger false MaxDrawdown locks.
   */
  public async syncClobState(): Promise<PolymarketClobStatus> {
    try {
      const status = await this.clobAdapter.initializeAndVerify();
      if (status.executionMode === 'live' && typeof status.usdcBalance === 'number') {
        const now = Date.now();
        const freeCashUsd = Math.max(0, Math.round(status.usdcBalance * 100) / 100);
        this.liveCashUsd = freeCashUsd;

        let portfolio = await this.clobAdapter.fetchLivePortfolio();
        if (portfolio.ok) {
          // Automatically redeem any resolved winning positions so USDC.e balance stays up-to-date
          if (portfolio.positions.some((p) => p.redeemable && p.shares > 0.0001)) {
            const redeemRes = await this.clobAdapter.redeemResolvedPositions(portfolio.positions);
            if (redeemRes.redeemedCount > 0) {
              this.callbacks.onAlert?.(
                'exit',
                `[LIVE CLOB REDEEMED] Auto-redeemed ${redeemRes.redeemedCount} resolved position(s) (+$${redeemRes.redeemedUsd.toFixed(2)} USDC.e credited to wallet)`,
                { sourceMode: 'LIVE' },
              );
              const refreshedCash = this.clobAdapter.getStatus().usdcBalance;
              if (typeof refreshedCash === 'number') {
                this.liveCashUsd = Math.max(0, Math.round(refreshedCash * 100) / 100);
              }
              portfolio = await this.clobAdapter.fetchLivePortfolio();
            }
          }
          if (portfolio.ok) {
            this.livePositionsValueUsd = portfolio.positionsValueUsd;
            this.reconcileLivePositions(portfolio.positions, now);
          }
        } else if (typeof status.positionsValueUsd === 'number') {
          this.livePositionsValueUsd = status.positionsValueUsd;
        }

        const effectiveCashUsd = this.liveCashUsd ?? freeCashUsd;
        const totalPortfolioUsd =
          Math.round((effectiveCashUsd + this.livePositionsValueUsd) * 100) / 100;
        const prevStart = this.engine.startingEquityUsd;
        const transitioningFromPaper =
          !this.clobBootSynced ||
          prevStart === STARTING_EQUITY_USD ||
          this.engine.peakEquityUsd > Math.max(10, totalPortfolioUsd) * 4;

        if (transitioningFromPaper) {
          this.liveBaselineEquityUsd = totalPortfolioUsd;
          this.engine.startingEquityUsd = totalPortfolioUsd;
          this.engine.realizedPnlUsd = 0;
          this.engine.peakEquityUsd = totalPortfolioUsd;
          this.engine.currentDrawdownPct = 0;
          this.protections.unlock('all');
          this.equityCurve = [
            {
              ts: now,
              equityUsd: totalPortfolioUsd,
              realizedPnlUsd: 0,
            },
          ];
          this.clobBootSynced = true;
        } else if (this.liveBaselineEquityUsd !== null) {
          this.engine.startingEquityUsd = this.liveBaselineEquityUsd;
        }

        this.recalculatePortfolio(now);
      }
      return this.clobAdapter.getStatus();
    } finally {
      this.liveInitPending = false;
    }
  }

  public async redeemResolvedPositions(): Promise<{
    redeemedCount: number;
    redeemedUsd: number;
    errors: string[];
    clob: PolymarketClobStatus;
  }> {
    const res = await this.clobAdapter.redeemResolvedPositions();
    const clob = await this.syncClobState();
    return { ...res, clob };
  }

  private reconcileLivePositions(
    livePositions: Awaited<ReturnType<PolymarketClobAdapter['fetchLivePortfolio']>>['positions'],
    now: number,
  ): void {
    const liveByToken = new Map(livePositions.map((p) => [p.tokenId, p]));
    const matchedTokens = new Set<string>();
    const markets = this.scanner.getMarkets();

    // 1. Update existing active executors with real Polymarket share counts & mark prices,
    //    and reconcile any live position that has settled or been closed externally on Polymarket.com.
    const resolvedExternally: PositionExecutorRecord[] = [];
    for (const exec of this.activeExecutors) {
      const market = this.scanner.getMarket(exec.marketId);
      const execTokenId =
        exec.tokenId ??
        (market && exec.side !== 'ARB_BOTH'
          ? exec.side === 'YES'
            ? market.yesTokenId
            : market.noTokenId
          : '');
      if (!execTokenId || !/^\d{10,}$/.test(execTokenId)) continue;

      const livePos = liveByToken.get(execTokenId);
      if (livePos) {
        matchedTokens.add(execTokenId);
        exec.tokenId = execTokenId;
        exec.shares = livePos.shares;
        exec.entryPrice = livePos.avgPrice;
        exec.sizeUsd = livePos.initialValueUsd;
        exec.markPrice = livePos.currentPrice;
        if (livePos.currentPrice > exec.peakPrice) {
          exec.peakPrice = livePos.currentPrice;
        }
        exec.unrealizedPnlUsd = livePos.unrealizedPnlUsd;
        exec.unrealizedPnlPct =
          livePos.initialValueUsd > 0 ? livePos.unrealizedPnlUsd / livePos.initialValueUsd : 0;
      } else if (
        !this.pendingCloseExecutorIds.has(exec.id) &&
        now - exec.openedAt > 20_000
      ) {
        resolvedExternally.push(exec);
      }
    }

    for (const exec of resolvedExternally) {
      this.finalizeClosedExecutor(exec.id, 'Reconciled Closed on Polymarket', exec.markPrice, {
        silentAlert: false,
      });
    }

    // 2. Hydrate real Polymarket open positions not yet tracked by PolyPulse (e.g., pre-existing
    //    manual wallet positions or positions surviving a server restart).
    for (const livePos of livePositions) {
      if (matchedTokens.has(livePos.tokenId)) continue;

      const matchedMarket = markets.find(
        (m) => m.yesTokenId === livePos.tokenId || m.noTokenId === livePos.tokenId,
      );
      const execId = `pm-${livePos.tokenId.slice(-8)}`;
      if (this.activeExecutors.some((e) => e.id === execId || e.tokenId === livePos.tokenId)) {
        continue;
      }

      const syncedExec: PositionExecutorRecord = {
        id: execId,
        traceId: `tr-sync-${livePos.tokenId.slice(-8)}`,
        controllerId: 'clob_market_maker',
        controllerName: 'Polymarket Portfolio (Synced)',
        marketId: matchedMarket?.id ?? `pm-ext-${livePos.slug}`,
        marketQuestion: livePos.title,
        side: livePos.side,
        status: 'ACTIVE',
        entryPrice: livePos.avgPrice,
        markPrice: livePos.currentPrice,
        peakPrice: Math.max(livePos.avgPrice, livePos.currentPrice),
        sizeUsd: livePos.initialValueUsd,
        shares: livePos.shares,
        unrealizedPnlUsd: livePos.unrealizedPnlUsd,
        unrealizedPnlPct:
          livePos.initialValueUsd > 0 ? livePos.unrealizedPnlUsd / livePos.initialValueUsd : 0,
        realizedPnlUsd: null,
        openedAt: now,
        closedAt: null,
        closeReason: null,
        tripleBarrier: {
          takeProfitPct: 5,
          stopLossPct: 0.99,
          trailingActivationPct: 5,
          trailingDeltaPct: 0.5,
          timeLimitSec: 86_400 * 30,
        },
        trailingStopPrice: null,
        tokenId: livePos.tokenId,
        syncedFromPolymarket: true,
      };
      this.activeExecutors.push(syncedExec);
    }
  }

  public updateRouterConfig(patch: Partial<SmartOrderRouterConfig>): SmartOrderRouterConfig {
    const updated = this.router.updateConfig(patch);
    this.persistence.markDirty();
    return updated;
  }

  public updateMicroArbConfig(patch: Partial<MicroArbConfig>): MicroArbConfig {
    const updated = this.microArb.updateConfig(patch);
    this.persistence.markDirty();
    return updated;
  }

  /**
   * Hot Execution Loop — runs synchronously in memory on every BTC spot consensus tick.
   */
  private onHotTick(btc: AggregatedBtcState): void {
    const startNs = performance.now();
    const now = Date.now();

    // 1. Update Polymarket fair value, lagging CLOB books, OFI, toxicity & Live Perpetual Feed
    this.scanner.onBtcTick(btc);
    this.perpFeed.onSpotBtcTick(btc);

    const btcPerp = this.perpFeed.getMarket('BTC-PERP');
    const btc5m = this.scanner.getMarket('pm-btc-5m-updown');
    const btc15m = this.scanner.getMarket('pm-btc-15m-updown');
    this.latestApex = computeApexSignal({ btc, btcPerp, btc5m });

    // Hold trading while live Polymarket CLOB verification & wallet balance sync complete at startup
    if (this.liveInitPending) {
      this.engine.ticksProcessed += 1;
      this.engine.uptimeSec = Math.floor((now - this.engine.startedAt) / 1000);
      return;
    }

    // 2. Mark-to-market all active Polymarket PositionExecutors, Post-Only Maker Quotes & Perps
    this.updateActiveExecutors(now);
    const markets = this.scanner.getMarkets();
    const isLiveClob = this.clobAdapter.getStatus().executionMode === 'live';

    // When a 5m or 15m BTC window rolls over in live mode, schedule an automatic CTF redemption & balance sync
    if (isLiveClob) {
      const bucket5m = Math.floor(now / 300_000);
      const bucket15m = Math.floor(now / 900_000);
      const rolled =
        (this.lastBtc5mRolloverBucket > 0 && bucket5m !== this.lastBtc5mRolloverBucket) ||
        (this.lastBtc15mRolloverBucket > 0 && bucket15m !== this.lastBtc15mRolloverBucket);
      this.lastBtc5mRolloverBucket = bucket5m;
      this.lastBtc15mRolloverBucket = bucket15m;
      if (rolled) {
        setTimeout(() => {
          void this.syncClobState();
        }, 35_000);
      }
    }

    if (!isLiveClob) {
      const passiveMakerFills = this.router.onHotTick({ now, btc, markets });
      for (const fill of passiveMakerFills) {
        const m = markets.find((x) => x.id === fill.marketId);
        if (m) {
          this.spawnExecutorFromFill(fill, btc, btcPerp, m, now);
        }
      }
    }

    // 2B. FAST-PATH: Sub-Millisecond BTC 5m/15m Surveillance, Micro-Arb & Dynamic Instant Flip Engine
    const microAction = this.microArb.evaluateHotTick({
      now,
      armed: this.engine.armed && !this.engine.killSwitchEngaged,
      allowEntries: this.engine.mode === 'paper',
      btc,
      btcPerp,
      btc5m,
      btc15m,
      activeExecutors: this.activeExecutors,
      availableCashUsd: this.engine.availableCashUsd,
    });
    if (microAction) {
      const targetMarket = this.scanner.getMarket(microAction.marketId) ?? btc5m;
      if (targetMarket) {
        this.executeMicroArbAction(microAction, btc, btcPerp, targetMarket, now, startNs);
      }
    }

    const apexStrat = this.strategies.find((s) => s.id === 'apex_crypto_scalper');
    const hedgeStrat = this.strategies.find((s) => s.id === 'perp_polymarket_hedge');
    const leadLagStrat = this.strategies.find((s) => s.id === 'cross_asset_lead_lag');
    const fundingCarryStrat = this.strategies.find((s) => s.id === 'funding_carry_arb');
    const perpMarkets = this.perpFeed.getMarkets();
    this.perpEngine.onTick({
      now,
      armed: this.engine.armed && !this.engine.killSwitchEngaged,
      allowNewEntries: this.engine.mode === 'paper',
      apexEnabled: Boolean(apexStrat?.enabled),
      hedgeStrategyEnabled: Boolean(hedgeStrat?.enabled),
      leadLagEnabled: Boolean(leadLagStrat?.enabled),
      fundingCarryEnabled: Boolean(fundingCarryStrat?.enabled),
      apex: this.latestApex,
      perpMarkets,
      activePolymarketExecutors: this.activeExecutors,
      onAlert: (kind, msg) => {
        this.callbacks.onAlert?.(
          kind,
          msg.startsWith('[') ? msg : `[PAPER PERP] ${msg}`,
          { sourceMode: 'PAPER' },
        );
      },
      onPositionOpened: (pos) => {
        this.learning.captureEntrySnapshot(pos.id, {
          btc,
          apex: this.latestApex,
          btcPerp,
          market: btc5m,
        });
      },
      onPositionClosed: (pos) => {
        this.learning.recordClosedPerp(pos, {
          btc,
          apex: this.latestApex,
          btcPerp,
        });
      },
    });

    // 3. Evaluate modular 13-strategy Controller Bus
    const catalysts = this.scanner.getCatalysts();
    const intents = evaluateStrategyControllers({
      strategies: this.strategies,
      btc,
      markets,
      catalysts,
      apex: this.latestApex,
      btcPerp,
      perpMarkets,
    });

    for (const intent of intents) {
      const strat = this.strategies.find((s) => s.id === intent.controllerId);
      const market = markets.find((m) => m.id === intent.marketId);
      if (!strat || !market) continue;

      const metrics = this.strategyMetrics[strat.id];
      metrics.signalsEvaluated += 1;
      metrics.lastSignalTs = now;

      // Strategy-level micro-cooldown to prevent burst spam on identical ticks
      const key = `${strat.id}:${market.id}`;
      const lastExecTs = this.lastStrategyTradeTs.get(key) ?? 0;
      if (now - lastExecTs < strat.cooldownSec * 1000) {
        continue;
      }

      const sizing = this.protections.calculateKellySize(
        intent.netEdgePct,
        intent.entryPrice,
        strat,
        this.engine.availableCashUsd,
      );

      const gateResult = this.protections.evaluateGates({
        engine: this.engine,
        btc,
        market,
        strategy: strat,
        activeExecutors: this.activeExecutors,
        netEdgePct: intent.netEdgePct,
        proposedUsd: sizing.approvedUsd,
      });

      // Atomic Hot-Loop AI Mistake Guardrail Check (<5us, zero I/O)
      const hotCtx: HotMetricContext = {
        toxicityScore: market.toxicityScore,
        spreadBps: market.spreadBps,
        absVelocity: Math.abs(btc.velocityPerSec),
        absOfi: Math.abs(market.ofiScore),
        secondsRemaining: market.secondsRemaining,
        apexComposite: this.latestApex.compositeScore,
        apexAbsScore: Math.abs(this.latestApex.compositeScore),
        perpBasisBps: btcPerp.basisBps,
        cvd10sUsd: btcPerp.cvd10sUsd,
        rsi14: btc.indicators.rsi14,
        bbPercentB: btc.indicators.bbPercentB,
        bbWidthBps: btc.indicators.bbWidthBps,
        feedSpreadBps: btc.feedSpreadBps,
      };
      const aiGuard = this.learning.checkMistakeGuardrails(strat.id, hotCtx);
      gateResult.gates.push({
        gateName: 'AI Mistake Guardrail',
        passed: aiGuard.allowed,
        detail: aiGuard.detail,
      });
      if (!aiGuard.allowed && gateResult.allowed) {
        gateResult.allowed = false;
        gateResult.blockReason = aiGuard.detail;
      }

      if (gateResult.allowed && sizing.approvedUsd >= 1) {
        metrics.signalsApproved += 1;
        this.lastStrategyTradeTs.set(key, now);

        if (isLiveClob) {
          // In live CLOB mode, bypass simulated in-memory paper maker queues and submit directly via CLOB adapter
          const expectedMid = intent.side === 'YES' ? market.yesMid : market.noMid;
          const slippageBps =
            Math.round(((intent.entryPrice - expectedMid) / Math.max(0.01, expectedMid)) * 10_000 * 10) / 10;
          this.spawnExecutorFromFill(
            {
              controllerId: strat.id,
              controllerName: strat.name,
              marketId: market.id,
              marketQuestion: market.question,
              side: intent.side,
              orderType: 'TAKER_IOC',
              fillPrice: intent.entryPrice,
              expectedPrice: expectedMid,
              slippageBps,
              executionLatencyUs: Math.max(10, Math.round((performance.now() - startNs) * 1000)),
              feeOrRebateUsd: 0,
              sizeUsd: sizing.approvedUsd,
              netEdgePct: intent.netEdgePct,
              modelProb: intent.modelProb,
              tripleBarrier: { ...strat.tripleBarrier },
              summary: intent.summary,
            },
            btc,
            btcPerp,
            market,
            now,
            sizing,
            gateResult.gates,
            intent.action,
            intent.rawEdgePct,
          );
        } else {
          const routed = this.router.routeOrder({
            now,
            startPerfMs: startNs,
            strategy: strat,
            market,
            btc,
            side: intent.side,
            takerEntryPrice: intent.entryPrice,
            sizeUsd: sizing.approvedUsd,
            netEdgePct: intent.netEdgePct,
            modelProb: intent.modelProb,
            tripleBarrier: { ...strat.tripleBarrier },
            summary: intent.summary,
          });

          if (routed.immediateFill) {
            this.spawnExecutorFromFill(
              routed.immediateFill,
              btc,
              btcPerp,
              market,
              now,
              sizing,
              gateResult.gates,
              intent.action,
              intent.rawEdgePct,
            );
          } else if (routed.queuedMaker) {
            this.pushTrace({
              id: `tr-mk-${now}-${Math.random().toString(36).slice(2, 5)}`,
              timestamp: now,
              controllerId: strat.id,
              controllerName: strat.name,
              marketId: market.id,
              marketQuestion: market.question,
              action: 'QUOTE_MM',
              outcome: 'EXECUTED',
              summary: `[Maker-First Post-Only Quote @ $${routed.queuedMaker.limitPrice.toFixed(3)}, TTL ${this.router.getConfig().postOnlyCancelMs}ms] ${intent.summary}`,
              inputs: {
                btcSpot: btc.medianPrice,
                priceToBeat: market.priceToBeat,
                distanceUsd: market.priceToBeat > 0 ? btc.medianPrice - market.priceToBeat : 0,
                velocityPerSec: btc.velocityPerSec,
                modelProb: intent.modelProb,
                marketImpliedProb: routed.queuedMaker.limitPrice,
                rawEdgePct: intent.rawEdgePct,
                netEdgePct: intent.netEdgePct,
                ofiScore: market.ofiScore,
                spreadBps: market.spreadBps,
                toxicityScore: market.toxicityScore,
                feedSpreadBps: btc.feedSpreadBps,
              },
              sizing,
              gates: gateResult.gates,
            });
          }
        }
      } else {
        metrics.signalsBlocked += 1;
        // Throttle identical blocked trace logging to max 1 per 8s per strategy+market
        const lastBlocked = this.lastBlockedTraceByKey.get(key) ?? 0;
        if (now - lastBlocked > 8000) {
          this.lastBlockedTraceByKey.set(key, now);
          this.pushTrace({
            id: `blk-${now}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: now,
            controllerId: strat.id,
            controllerName: strat.name,
            marketId: market.id,
            marketQuestion: market.question,
            action: 'SKIP',
            outcome: 'BLOCKED',
            summary: `Blocked — ${gateResult.blockReason}. ${intent.summary}`,
            inputs: {
              btcSpot: btc.medianPrice,
              priceToBeat: market.priceToBeat,
              distanceUsd: market.priceToBeat > 0 ? btc.medianPrice - market.priceToBeat : 0,
              velocityPerSec: btc.velocityPerSec,
              modelProb: intent.modelProb,
              marketImpliedProb: intent.marketImpliedProb,
              rawEdgePct: intent.rawEdgePct,
              netEdgePct: intent.netEdgePct,
              ofiScore: market.ofiScore,
              spreadBps: market.spreadBps,
              toxicityScore: market.toxicityScore,
              feedSpreadBps: btc.feedSpreadBps,
            },
            sizing: { ...sizing, approvedUsd: 0 },
            gates: gateResult.gates,
          });
        }
      }
    }

    // 3b. Evaluate AI-Created Declarative Strategies (Shadow Sandbox + Live Promoted, <10us, zero eval)
    const dynamicIntents = this.learning.evaluateDynamicStrategiesHot({
      now,
      btc,
      apex: this.latestApex,
      btcPerp,
      markets,
    });
    if (dynamicIntents.length > 0 && apexStrat) {
      for (const dIntent of dynamicIntents) {
        const market = markets.find((m) => m.id === dIntent.marketId);
        if (!market) continue;
        const sizing = this.protections.calculateKellySize(
          dIntent.netEdgePct,
          dIntent.entryPrice,
          { ...apexStrat, maxAllocationUsd: dIntent.maxAllocationUsd },
          this.engine.availableCashUsd,
        );
        const gateResult = this.protections.evaluateGates({
          engine: this.engine,
          btc,
          market,
          strategy: { ...apexStrat, maxAllocationUsd: dIntent.maxAllocationUsd },
          activeExecutors: this.activeExecutors,
          netEdgePct: dIntent.netEdgePct,
          proposedUsd: sizing.approvedUsd,
        });
        if (!gateResult.allowed || sizing.approvedUsd < 1) continue;

        this.spawnExecutorFromFill(
          {
            controllerId: 'apex_crypto_scalper',
            controllerName: `AI: ${dIntent.dynamicStrategyName}`,
            marketId: market.id,
            marketQuestion: market.question,
            side: dIntent.side,
            orderType: 'TAKER_IOC',
            expectedPrice: dIntent.entryPrice,
            fillPrice: dIntent.entryPrice,
            sizeUsd: sizing.approvedUsd,
            slippageBps: 0,
            executionLatencyUs: Math.max(15, Math.round((performance.now() - startNs) * 1000)),
            feeOrRebateUsd: -(sizing.approvedUsd * 0.0018),
            netEdgePct: dIntent.netEdgePct,
            modelProb: dIntent.modelProb,
            summary: dIntent.summary,
            tripleBarrier: { ...dIntent.tripleBarrier },
          },
          btc,
          btcPerp,
          market,
          now,
          sizing,
          gateResult.gates,
          dIntent.side === 'YES' ? 'BUY_YES' : 'BUY_NO',
          dIntent.rawEdgePct,
        );
      }
    }

    // 4. Record real microsecond hot-loop latency
    const elapsedUs = Math.max(8, Math.round((performance.now() - startNs) * 1000));
    this.engine.ticksProcessed += 1;
    this.latencySamplesUs.push(elapsedUs);
    if (this.latencySamplesUs.length > 200) this.latencySamplesUs.shift();
    const sum = this.latencySamplesUs.reduce((a, b) => a + b, 0);
    const sorted = [...this.latencySamplesUs].sort((a, b) => a - b);
    this.engine.avgTickToTradeUs = Math.round(sum / this.latencySamplesUs.length);
    this.engine.p99TickToTradeUs = sorted[Math.floor(sorted.length * 0.99)] ?? elapsedUs;
    this.engine.uptimeSec = Math.floor((now - this.engine.startedAt) / 1000);
  }

  private updateActiveExecutors(now: number): void {
    const toClose: Array<{
      exec: PositionExecutorRecord;
      reason: string;
      exitPrice: number;
      switchSide?: boolean;
    }> = [];

    for (const exec of this.activeExecutors) {
      const market = this.scanner.getMarket(exec.marketId);

      // Only mark from scanner market when the market's active token still matches this executor's token
      const marketMatchesToken =
        Boolean(market) &&
        (!exec.tokenId ||
          exec.side === 'ARB_BOTH' ||
          (exec.side === 'YES' && market!.yesTokenId === exec.tokenId) ||
          (exec.side === 'NO' && market!.noTokenId === exec.tokenId));

      if (market && marketMatchesToken) {
        let markPrice = exec.markPrice;
        if (exec.side === 'YES') {
          markPrice = market.yesBid;
        } else if (exec.side === 'NO') {
          markPrice = market.noBid;
        } else {
          // ARB_BOTH converges smoothly toward $0.50 per leg ($1.00 combined payout)
          const ageSec = (now - exec.openedAt) / 1000;
          const convergence = Math.min(1, ageSec / Math.max(15, exec.tripleBarrier.timeLimitSec * 0.45));
          markPrice = exec.entryPrice + (0.5 - exec.entryPrice) * convergence;
        }

        exec.markPrice = Math.round(markPrice * 10000) / 10000;
        if (exec.markPrice > exec.peakPrice) {
          exec.peakPrice = exec.markPrice;
        }

        const pnlPct = (exec.markPrice - exec.entryPrice) / Math.max(0.02, exec.entryPrice);
        const pnlUsd = (exec.markPrice - exec.entryPrice) * exec.shares;
        exec.unrealizedPnlPct = pnlPct;
        exec.unrealizedPnlUsd = Math.round(pnlUsd * 100) / 100;
      }

      // Skip while a live CLOB SELL is already in flight or cooling down after a failed sell attempt
      if (exec.closingPending || this.pendingCloseExecutorIds.has(exec.id)) continue;
      const lastRetry = this.lastCloseRetryAt.get(exec.id) ?? 0;
      if (now - lastRetry < 15_000) continue;

      // UNIVERSAL HARD -$5 LOSS STOP & SIDE-SWITCH RULE:
      // On ANY active directional position losing more than $5, immediately close it and switch sides!
      if (
        (exec.side === 'YES' || exec.side === 'NO') &&
        exec.unrealizedPnlUsd <= -HARD_LOSS_SWITCH_USD &&
        (!exec.syncedFromPolymarket || marketMatchesToken)
      ) {
        const lastSwitch = this.lastLossSwitchAt.get(exec.marketId) ?? 0;
        if (now - lastSwitch >= 5_000) {
          this.lastLossSwitchAt.set(exec.marketId, now);
          toClose.push({
            exec,
            reason: `Hard -$${HARD_LOSS_SWITCH_USD} Loss Stop & Switch (${exec.unrealizedPnlUsd.toFixed(2)})`,
            exitPrice: exec.markPrice,
            switchSide: true,
          });
          continue;
        }
      }

      // Never auto-close pre-existing Polymarket portfolio positions synced from outside the bot
      // via normal TripleBarrier rules; operator can still close them manually via Force Exit / Flatten All.
      if (exec.syncedFromPolymarket || !market) continue;

      const pnlPct = exec.unrealizedPnlPct;
      const tb = exec.tripleBarrier;
      const ageSec = (now - exec.openedAt) / 1000;

      // Trailing stop activation
      if (pnlPct >= tb.trailingActivationPct) {
        exec.status = 'TRAILING';
        const nextTrail = exec.peakPrice * (1 - tb.trailingDeltaPct);
        exec.trailingStopPrice =
          exec.trailingStopPrice === null
            ? Math.round(nextTrail * 10000) / 10000
            : Math.round(Math.max(exec.trailingStopPrice, nextTrail) * 10000) / 10000;
      }

      // Evaluate TripleBarrier exit conditions:
      // - Quick in-and-out arb profit capture (+11% TP / +6% trailing profit lock) during active window
      // - Hold near-certain late-window winners (>=84c & >=85% win odds with <=75s left) straight to $1.00 settlement
      // - 5s spread-jitter floor on normal stop-loss (hard -$5 USD stop + instant flip always runs immediately)
      const isStrongBtcWinner =
        (market.id === 'pm-btc-5m-updown' || market.id === 'pm-btc-15m-updown') &&
        exec.markPrice >= 0.84 &&
        (exec.liveWinProb ?? 0) >= 0.85 &&
        market.secondsRemaining <= 75;

      if (pnlPct >= tb.takeProfitPct && !isStrongBtcWinner) {
        toClose.push({
          exec,
          reason: `Quick Arb Take Profit (+${(pnlPct * 100).toFixed(2)}%)`,
          exitPrice: exec.markPrice,
        });
      } else if (
        exec.trailingStopPrice !== null &&
        exec.markPrice <= exec.trailingStopPrice &&
        !isStrongBtcWinner
      ) {
        toClose.push({
          exec,
          reason: `Quick Arb Trailing Profit Lock ($${exec.trailingStopPrice.toFixed(3)})`,
          exitPrice: exec.markPrice,
        });
      } else if (pnlPct <= -tb.stopLossPct && ageSec >= 5) {
        toClose.push({
          exec,
          reason: `Stop Loss Barrier (${(pnlPct * 100).toFixed(2)}%)`,
          exitPrice: exec.markPrice,
        });
      } else if (ageSec >= tb.timeLimitSec && !isStrongBtcWinner) {
        toClose.push({
          exec,
          reason: `Vertical Time Barrier (${tb.timeLimitSec}s)`,
          exitPrice: exec.markPrice,
        });
      } else if (
        marketMatchesToken &&
        market.windowSeconds <= 900 &&
        market.secondsRemaining <= 8 &&
        !isStrongBtcWinner &&
        (exec.markPrice < 0.75 || (exec.liveWinProb ?? 0.5) < 0.65)
      ) {
        toClose.push({
          exec,
          reason: 'Pre-Resolution Uncertain Position Guard (<8s left)',
          exitPrice: exec.markPrice,
        });
      }
    }

    for (const item of toClose) {
      if (item.switchSide && (item.exec.side === 'YES' || item.exec.side === 'NO')) {
        this.closeAndSwitchSide(item.exec, item.reason, item.exitPrice);
      } else {
        this.closeExecutor(item.exec.id, item.reason, item.exitPrice);
      }
    }

    this.recalculatePortfolio(now);
  }

  /**
   * Immediately closes a losing directional position (via urgent FAK SELL in live mode)
   * and—the moment the close confirms—switches sides to the opposite token on the same market,
   * strictly honoring the global $10 max order cap (and $5 BTC Up/Down cap).
   */
  private closeAndSwitchSide(
    exec: PositionExecutorRecord,
    reason: string,
    exitPrice: number,
  ): void {
    if (exec.side !== 'YES' && exec.side !== 'NO') return;
    const fromSide: 'YES' | 'NO' = exec.side;
    const toSide: 'YES' | 'NO' = fromSide === 'YES' ? 'NO' : 'YES';
    const flipT0 = performance.now();

    this.closeExecutor(exec.id, reason, exitPrice, (closedRec) => {
      if (!this.engine.armed || this.engine.killSwitchEngaged) return;
      const reNow = Date.now();
      const market = this.scanner.getMarket(closedRec.marketId);
      if (!market) return;
      if (market.windowSeconds <= 900 && market.secondsRemaining < 10) return;

      const freshBtc = this.aggregator.getState();
      const freshPerp = this.perpFeed.getMarket('BTC-PERP');
      const oppAsk = toSide === 'YES' ? market.yesAsk : market.noAsk;
      const oppMid = toSide === 'YES' ? market.yesMid : market.noMid;
      const oppFair = toSide === 'YES' ? market.modelUpProb : 1 - market.modelUpProb;
      // Only open the opposite side if its price is reasonable (20c..78c) and odds favor it (>=54%)
      if (oppAsk < 0.2 || oppAsk > 0.78 || oppFair < 0.54) return;

      const isBtcUpDown =
        market.id === 'pm-btc-5m-updown' || market.id === 'pm-btc-15m-updown';
      const maxCapUsd = isBtcUpDown ? this.getEffectiveBtcUpDownCapUsd() : this.maxOrderUsd;
      const switchSizeUsd = Math.round(
        Math.min(maxCapUsd, Math.max(3, Math.min(closedRec.sizeUsd, maxCapUsd))) * 100,
      ) / 100;

      const netEdge = Math.max(0.002, oppFair - oppAsk - 0.014);
      const slippageBps =
        Math.round(((oppAsk - oppMid) / Math.max(0.01, oppMid)) * 10_000 * 10) / 10;
      const flipLatencyUs = Math.max(12, Math.round((performance.now() - flipT0) * 1000));
      const strat =
        this.strategies.find((s) => s.id === closedRec.controllerId) ?? this.strategies[0];

      const fill: RoutedFillResult = {
        controllerId: strat.id,
        controllerName: `Hard -$${HARD_LOSS_SWITCH_USD} Side-Switch`,
        marketId: market.id,
        marketQuestion: market.question,
        side: toSide,
        orderType: 'TAKER_IOC',
        fillPrice: oppAsk,
        expectedPrice: oppMid,
        slippageBps,
        executionLatencyUs: flipLatencyUs,
        feeOrRebateUsd: 0,
        sizeUsd: switchSizeUsd,
        netEdgePct: netEdge,
        modelProb: oppFair,
        tripleBarrier: { ...strat.tripleBarrier },
        summary: `Hard -$${HARD_LOSS_SWITCH_USD} loss stop closed ${fromSide} (${(closedRec.realizedPnlUsd ?? 0).toFixed(2)}) and immediately switched to ${toSide} @ $${oppAsk.toFixed(3)} ($${switchSizeUsd}).`,
      };

      this.spawnExecutorFromFill(
        fill,
        freshBtc,
        freshPerp,
        market,
        reNow,
        { kellyFraction: 0.25, requestedUsd: switchSizeUsd, approvedUsd: switchSizeUsd },
        [
          {
            gateName: `Hard -$${HARD_LOSS_SWITCH_USD} Stop & Side-Switch`,
            passed: true,
            detail: `Closed losing ${fromSide} leg and switched to ${toSide} ($${switchSizeUsd})`,
          },
        ],
        toSide === 'YES' ? 'BUY_YES' : 'BUY_NO',
        netEdge + 0.0018,
      );

      const flipEvent: MicroFlipEvent = {
        id: `flip-${reNow.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        timestamp: reNow,
        marketId: market.id,
        fromSide,
        toSide,
        trigger: 'HARD_LOSS_SWITCH',
        flipLatencyUs,
        closedPnlUsd: closedRec.realizedPnlUsd ?? 0,
        oldExitPrice: closedRec.markPrice,
        newEntryPrice: oppAsk,
        quorumCount: freshBtc.leadQuorumCount,
        impulse250msUsd: freshBtc.impulse250msUsd,
        btcSpot: freshBtc.medianPrice,
        priceToBeat: market.priceToBeat,
        detail: fill.summary,
      };
      this.microArb.recordFlipEvent(flipEvent);
      this.callbacks.onAgentEvent?.('dynamic_flip', flipEvent as unknown as Record<string, unknown>);
      const isLive = this.clobAdapter.getStatus().executionMode === 'live';
      this.callbacks.onAlert?.(
        'entry',
        `${isLive ? '[LIVE CLOB SWITCH]' : '[PAPER SWITCH]'} ${fromSide} -> ${toSide} (Hard -$${HARD_LOSS_SWITCH_USD} Loss Rule)\nMarket: ${market.question}\nClosed ${fromSide}: ${(closedRec.realizedPnlUsd ?? 0) >= 0 ? '+' : ''}$${(closedRec.realizedPnlUsd ?? 0).toFixed(2)}\nSwitched to ${toSide} @ $${oppAsk.toFixed(3)} · Size $${switchSizeUsd}`,
        { sourceMode: isLive ? 'LIVE' : 'PAPER' },
      );
    });
  }

  public closeExecutor(
    executorId: string,
    reason: string,
    overrideExitPrice?: number,
    onConfirmedClose?: (closed: PositionExecutorRecord) => void,
  ): PositionExecutorRecord | null {
    const exec = this.activeExecutors.find((e) => e.id === executorId);
    if (!exec) return null;

    const isLive = this.clobAdapter.getStatus().executionMode === 'live';
    const market = this.scanner.getMarket(exec.marketId);
    const tokenId =
      exec.tokenId ??
      (market && exec.side !== 'ARB_BOTH'
        ? exec.side === 'YES'
          ? market.yesTokenId
          : market.noTokenId
        : '');

    // In live mode, NEVER close a real Polymarket position locally until the CLOB confirms the SELL fill!
    if (isLive && exec.side !== 'ARB_BOTH' && /^\d{10,}$/.test(tokenId)) {
      if (this.pendingCloseExecutorIds.has(exec.id)) {
        return { ...exec, closingPending: true };
      }

      const targetExitPrice = overrideExitPrice ?? exec.markPrice;
      this.pendingCloseExecutorIds.add(exec.id);
      exec.closingPending = true;

      void this.clobAdapter
        .submitLiveOrder({
          tokenId,
          side: 'SELL',
          price: targetExitPrice,
          sizeUsd: exec.shares * targetExitPrice,
          shares: exec.shares,
          urgentClose: true,
          useMarketOrder: true,
        })
        .then((res) => {
          this.pendingCloseExecutorIds.delete(exec.id);
          const current = this.activeExecutors.find((e) => e.id === exec.id);
          if (!res.ok) {
            if (current) {
              current.closingPending = false;
            }
            this.lastCloseRetryAt.set(exec.id, Date.now());
            const btc = this.aggregator.getState();
            this.pushTrace({
              id: `tr-sell-fail-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              timestamp: Date.now(),
              controllerId: exec.controllerId,
              controllerName: exec.controllerName,
              marketId: exec.marketId,
              marketQuestion: exec.marketQuestion,
              action: 'SKIP',
              outcome: 'BLOCKED',
              summary: `Live CLOB SELL failed (position kept open): ${res.reason ?? 'Unfilled'} · Trigger: ${reason}`,
              inputs: {
                btcSpot: btc.medianPrice,
                priceToBeat: market?.priceToBeat ?? 0,
                distanceUsd: market && market.priceToBeat > 0 ? btc.medianPrice - market.priceToBeat : 0,
                velocityPerSec: btc.velocityPerSec,
                modelProb: exec.markPrice,
                marketImpliedProb: targetExitPrice,
                rawEdgePct: 0,
                netEdgePct: 0,
                ofiScore: market?.ofiScore ?? 0,
                spreadBps: market?.spreadBps ?? 0,
                toxicityScore: market?.toxicityScore ?? 0,
                feedSpreadBps: btc.feedSpreadBps,
              },
              sizing: { kellyFraction: 0, requestedUsd: exec.sizeUsd, approvedUsd: 0 },
              gates: [
                {
                  gateName: 'Polymarket CLOB Live SELL Confirmation',
                  passed: false,
                  detail: res.reason ?? 'SELL order did not fill against bids',
                },
              ],
            });
            this.callbacks.onAlert?.(
              'exit',
              `[LIVE CLOB SELL FAILED] ${exec.side} · ${exec.controllerName}\nMarket: ${exec.marketQuestion}\nPosition remains OPEN (${exec.shares} shares)\nReason: ${res.reason ?? 'unknown'}`,
              { executorId: exec.id, sourceMode: 'LIVE' },
            );
            return;
          }

          // Confirmed fill on Polymarket CLOB!
          if (res.partial && res.shares && current && current.shares - res.shares >= 1) {
            // Partial fill: reduce remaining open shares and resync with Polymarket Data API
            const remaining = Math.round((current.shares - res.shares) * 100) / 100;
            current.shares = remaining;
            current.sizeUsd = Math.round(remaining * current.entryPrice * 100) / 100;
            current.closingPending = false;
            this.lastCloseRetryAt.set(exec.id, Date.now());
            this.recalculatePortfolio(Date.now());
          } else {
            const finalized = this.finalizeClosedExecutor(
              exec.id,
              reason,
              res.price ?? targetExitPrice,
              {
                actualSharesSold: res.shares ?? exec.shares,
                liveOrderId: res.orderId,
              },
            );
            if (finalized && onConfirmedClose) {
              onConfirmedClose(finalized);
            }
          }

          setTimeout(() => {
            void this.syncClobState();
          }, 2500);
        })
        .catch(() => {
          this.pendingCloseExecutorIds.delete(exec.id);
          const current = this.activeExecutors.find((e) => e.id === exec.id);
          if (current) current.closingPending = false;
          this.lastCloseRetryAt.set(exec.id, Date.now());
        });

      return { ...exec, closingPending: true };
    }

    const closed = this.finalizeClosedExecutor(executorId, reason, overrideExitPrice ?? exec.markPrice);
    if (closed && onConfirmedClose) {
      onConfirmedClose(closed);
    }
    return closed;
  }

  private finalizeClosedExecutor(
    executorId: string,
    reason: string,
    exitPrice: number,
    opts?: { actualSharesSold?: number; liveOrderId?: string; silentAlert?: boolean },
  ): PositionExecutorRecord | null {
    const idx = this.activeExecutors.findIndex((e) => e.id === executorId);
    if (idx === -1) return null;

    const now = Date.now();
    const [exec] = this.activeExecutors.splice(idx, 1);
    this.pendingCloseExecutorIds.delete(exec.id);
    this.lastCloseRetryAt.delete(exec.id);
    this.lastMarketCloseAt.set(exec.marketId, now);
    exec.closingPending = false;

    const sharesClosed = opts?.actualSharesSold ?? exec.shares;
    const isLive = this.clobAdapter.getStatus().executionMode === 'live';
    const netFeeOrRebate = isLive
      ? 0
      : typeof exec.feeOrRebateUsd === 'number'
        ? exec.feeOrRebateUsd
        : -(exec.sizeUsd * 0.0015);
    const realized =
      Math.round(((exitPrice - exec.entryPrice) * sharesClosed + netFeeOrRebate) * 100) / 100;

    exec.status = 'CLOSED';
    exec.markPrice = exitPrice;
    exec.closedAt = now;
    exec.closeReason = opts?.liveOrderId
      ? `${reason} [LIVE SELL #${opts.liveOrderId.slice(0, 8)}]`
      : reason;
    exec.realizedPnlUsd = realized;
    exec.unrealizedPnlUsd = 0;

    this.closedExecutors.unshift(exec);
    if (this.closedExecutors.length > MAX_CLOSED) this.closedExecutors.pop();

    if (isLive && opts?.liveOrderId && this.liveCashUsd !== null) {
      this.liveCashUsd =
        Math.round((this.liveCashUsd + sharesClosed * exitPrice) * 100) / 100;
    }

    // Update associated DecisionTrace exit summary
    const trace = this.traces.find((t) => t.id === exec.traceId);
    if (trace) {
      const liveNote = opts?.liveOrderId ? ` [CLOB LIVE SELL #${opts.liveOrderId}]` : '';
      trace.exitSummary = `${reason} at $${exitPrice.toFixed(3)} · Realized ${realized >= 0 ? '+' : ''}$${realized.toFixed(2)} after ${Math.round((now - exec.openedAt) / 1000)}s hold.${liveNote}`;
    }

    // Update portfolio & strategy metrics
    this.engine.realizedPnlUsd = Math.round((this.engine.realizedPnlUsd + realized) * 100) / 100;
    this.engine.totalClosedTrades += 1;
    if (realized >= 0) {
      this.engine.totalWins += 1;
      this.grossProfitUsd += realized;
    } else {
      this.grossLossUsd += Math.abs(realized);
    }
    this.engine.winRatePct =
      this.engine.totalClosedTrades > 0
        ? Math.round((this.engine.totalWins / this.engine.totalClosedTrades) * 1000) / 10
        : 0;
    this.engine.profitFactor =
      this.grossLossUsd > 0
        ? Math.round((this.grossProfitUsd / this.grossLossUsd) * 100) / 100
        : this.grossProfitUsd > 0
          ? 9.99
          : 0;

    const m = this.strategyMetrics[exec.controllerId];
    m.closedTrades += 1;
    if (realized >= 0) m.wins += 1;
    else m.losses += 1;
    m.winRatePct = Math.round((m.wins / m.closedTrades) * 1000) / 10;
    m.realizedPnlUsd = Math.round((m.realizedPnlUsd + realized) * 100) / 100;
    const holdSec = Math.max(1, (now - exec.openedAt) / 1000);
    m.avgHoldSec = Math.round(((m.avgHoldSec * (m.closedTrades - 1) + holdSec) / m.closedTrades) * 10) / 10;

    this.recalculatePortfolio(now);

    // Feed close event into Freqtrade ProtectionManager
    this.protections.onTradeClosed(exec, this.engine, (lock: ProtectionLock) => {
      this.callbacks.onAlert?.(
        'protection',
        `${isLive ? '[LIVE]' : '[PAPER]'} PROTECTION TRIGGERED · ${lock.rule}\nScope: ${lock.scopeLabel}\nReason: ${lock.reason}\nDuration: ${Math.ceil((lock.expiresAt - Date.now()) / 1000)}s`,
        { lockId: lock.id, sourceMode: isLive ? 'LIVE' : 'PAPER' },
      );
    });

    if (!opts?.silentAlert) {
      const modeTag = isLive
        ? `[LIVE CLOB${opts?.liveOrderId ? ` #${opts.liveOrderId.slice(0, 8)}` : ''}]`
        : '[PAPER]';
      this.callbacks.onAlert?.(
        'exit',
        `${modeTag} CLOSED ${exec.side} · ${exec.controllerName}\nP&L: ${realized >= 0 ? '+' : ''}$${realized.toFixed(2)}\nTrigger: ${reason}\nHold: ${Math.round(holdSec)}s`,
        { executorId: exec.id, sourceMode: isLive ? 'LIVE' : 'PAPER' },
      );
    }

    // O(1) push into Cold-Plane AI Learning Trade Journal (zero hot-loop blocking)
    if (exec.controllerName.startsWith('AI: ')) {
      this.learning.recordDynamicStrategyLiveClose(exec.controllerName.slice(4), realized);
    }
    this.learning.recordClosedPolymarket(exec, {
      btc: this.aggregator.getState(),
      apex: this.latestApex,
      btcPerp: this.perpFeed.getMarket('BTC-PERP'),
      market: this.scanner.getMarket(exec.marketId),
    });

    return exec;
  }

  public flattenAll(reason = 'Manual Flatten All'): number {
    const ids = this.activeExecutors.map((e) => e.id);
    for (const id of ids) {
      this.closeExecutor(id, reason);
    }
    const perpClosed = this.perpEngine.flattenAll(reason);
    return ids.length + perpClosed;
  }

  public openPerpPosition(params: {
    symbol: PerpSymbol;
    side: 'LONG' | 'SHORT';
    leverage?: number;
    marginUsd?: number;
    rationale?: string;
  }): PerpPositionRecord | null {
    const market = this.perpFeed.getMarket(params.symbol);
    const opened = this.perpEngine.openPosition({
      symbol: params.symbol,
      side: params.side,
      leverage: params.leverage,
      marginUsd: params.marginUsd,
      market,
      source: 'MANUAL_OPERATOR',
      rationale:
        params.rationale ??
        `Operator manual ${params.side} ${params.symbol} (${params.leverage ?? this.perpEngine.getConfig().defaultLeverage}x) at $${market.markPrice.toFixed(2)}.`,
    });
    if (opened) {
      this.learning.captureEntrySnapshot(opened.id, {
        btc: this.aggregator.getState(),
        apex: this.latestApex,
        btcPerp: this.perpFeed.getMarket('BTC-PERP'),
        market: this.scanner.getMarket('pm-btc-5m-updown'),
      });
      this.callbacks.onAlert?.(
        'entry',
        `[PAPER PERP] OPENED ${opened.side} ${opened.symbol} ${opened.leverage}x\nEntry: $${opened.entryPrice.toFixed(2)} · Margin: $${opened.marginUsd} (Notional $${opened.notionalUsd})\nTP: $${opened.takeProfitPrice.toFixed(2)} · SL: $${opened.stopLossPrice.toFixed(2)}`,
        { sourceMode: 'PAPER' },
      );
    }
    return opened;
  }

  public closePerpPosition(id: string, reason = 'Operator Manual Close'): PerpPositionRecord | null {
    const closed = this.perpEngine.closePosition(id, reason);
    if (closed) {
      this.learning.recordClosedPerp(closed, {
        btc: this.aggregator.getState(),
        apex: this.latestApex,
        btcPerp: this.perpFeed.getMarket('BTC-PERP'),
      });
    }
    return closed;
  }

  public flattenPerpPositions(reason = 'Perp Desk Flatten All'): number {
    return this.perpEngine.flattenAll(reason);
  }

  public updatePerpConfig(patch: Partial<PerpDeskConfig>): PerpDeskConfig {
    return this.perpEngine.updateConfig(patch);
  }

  private recalculatePortfolio(now: number): void {
    let totalExposure = 0;
    let totalUnrealized = 0;
    let totalPositionsCurrentValue = 0;

    for (const s of this.strategies) {
      this.strategyMetrics[s.id].activeExecutors = 0;
      this.strategyMetrics[s.id].unrealizedPnlUsd = 0;
    }

    for (const exec of this.activeExecutors) {
      totalExposure += exec.sizeUsd;
      totalUnrealized += exec.unrealizedPnlUsd;
      totalPositionsCurrentValue += Math.max(0, exec.shares * exec.markPrice);
      const m = this.strategyMetrics[exec.controllerId];
      m.activeExecutors += 1;
      m.unrealizedPnlUsd = Math.round((m.unrealizedPnlUsd + exec.unrealizedPnlUsd) * 100) / 100;
    }

    this.engine.totalExposureUsd = Math.round(totalExposure * 100) / 100;
    this.engine.unrealizedPnlUsd = Math.round(totalUnrealized * 100) / 100;

    const isLive =
      this.clobAdapter.getStatus().executionMode === 'live' && this.liveCashUsd !== null;
    if (isLive) {
      // Exact Polymarket Portfolio truth: Free on-chain USDC.e/pUSD + Current Open Positions Value
      const livePosVal =
        this.activeExecutors.length > 0
          ? Math.round(totalPositionsCurrentValue * 100) / 100
          : this.livePositionsValueUsd;
      this.engine.availableCashUsd = this.liveCashUsd!;
      this.engine.equityUsd = Math.round((this.liveCashUsd! + livePosVal) * 100) / 100;
    } else {
      this.engine.equityUsd =
        Math.round((this.engine.startingEquityUsd + this.engine.realizedPnlUsd + totalUnrealized) * 100) / 100;
      this.engine.availableCashUsd = Math.max(
        0,
        Math.round((this.engine.equityUsd - totalExposure) * 100) / 100,
      );
    }

    if (this.engine.equityUsd > this.engine.peakEquityUsd) {
      this.engine.peakEquityUsd = this.engine.equityUsd;
    }
    this.engine.currentDrawdownPct =
      this.engine.peakEquityUsd > 0
        ? Math.max(
            0,
            Math.round(
              ((this.engine.peakEquityUsd - this.engine.equityUsd) / this.engine.peakEquityUsd) *
                10000,
            ) / 100,
          )
        : 0;

    const lastEq = this.equityCurve[this.equityCurve.length - 1];
    if (!lastEq || now - lastEq.ts >= 2000) {
      this.equityCurve.push({
        ts: now,
        equityUsd: this.engine.equityUsd,
        realizedPnlUsd: this.engine.realizedPnlUsd,
      });
      if (this.equityCurve.length > MAX_EQUITY_POINTS) this.equityCurve.shift();
    }
  }

  private pushTrace(trace: DecisionTrace): void {
    const uniqueTrace = this.traces.some((t) => t.id === trace.id)
      ? { ...trace, id: `${trace.id}-${++this.traceSeq}` }
      : trace;
    this.traces.unshift(uniqueTrace);
    if (this.traces.length > MAX_TRACES) this.traces.pop();
  }

  public setMasterControl(action: 'arm' | 'disarm' | 'stop_entry' | 'kill' | 'reset_kill'): {
    mode: EngineMode;
    armed: boolean;
    closedCount: number;
  } {
    let closedCount = 0;
    if (action === 'kill') {
      this.engine.armed = false;
      this.engine.killSwitchEngaged = true;
      this.engine.mode = 'halted';
      this.router.cancelAllPending();
      closedCount = this.flattenAll('Emergency Kill Switch');
      void this.clobAdapter.cancelAllLiveOrders();
      this.callbacks.onAlert?.(
        'kill',
        `EMERGENCY KILL SWITCH ENGAGED\nAll trading halted immediately. Flattened ${closedCount} open Polymarket & Perpetual position(s). Send /start after review to re-arm.`,
      );
    } else if (action === 'reset_kill' || action === 'arm') {
      this.engine.killSwitchEngaged = false;
      this.engine.armed = true;
      this.engine.mode = 'paper';
    } else if (action === 'disarm') {
      this.engine.armed = false;
      this.engine.mode = 'halted';
      this.router.cancelAllPending();
    } else if (action === 'stop_entry') {
      this.engine.killSwitchEngaged = false;
      this.engine.armed = true;
      this.engine.mode = 'stop_entry';
      this.router.cancelAllPending();
    }
    return { mode: this.engine.mode, armed: this.engine.armed, closedCount };
  }

  private spawnExecutorFromFill(
    fill: RoutedFillResult,
    btc: AggregatedBtcState,
    btcPerp: ReturnType<PerpFeedService['getMarket']>,
    market: NonNullable<ReturnType<PolymarketScanner['getMarket']>>,
    now: number,
    sizingOverride?: { kellyFraction: number; requestedUsd: number; approvedUsd: number },
    gatesOverride?: DecisionTrace['gates'],
    actionOverride?: DecisionTrace['action'],
    rawEdgeOverride?: number,
  ): void {
    const clobStatus = this.clobAdapter.getStatus();
    if (clobStatus.liveTradingEnabled && clobStatus.executionMode !== 'live') {
      const blockKey = `live-not-ready:${market.id}`;
      if (now - (this.lastBlockedTraceByKey.get(blockKey) ?? 0) > 15_000) {
        this.lastBlockedTraceByKey.set(blockKey, now);
        this.pushTrace({
          id: `tr-live-wait-${now}-${++this.traceSeq}`,
          timestamp: now,
          controllerId: fill.controllerId,
          controllerName: fill.controllerName,
          marketId: market.id,
          marketQuestion: market.question,
          action: fill.side === 'YES' ? 'BUY_YES' : fill.side === 'NO' ? 'BUY_NO' : 'ARB_PAIR',
          outcome: 'BLOCKED',
          summary: `Blocked — Live trading enabled but CLOB not ready: ${clobStatus.lastError ?? 'initializing'}`,
          inputs: {
            btcSpot: btc.medianPrice,
            priceToBeat: market.priceToBeat,
            distanceUsd: market.priceToBeat > 0 ? btc.medianPrice - market.priceToBeat : 0,
            velocityPerSec: btc.velocityPerSec,
            modelProb: fill.modelProb,
            marketImpliedProb: fill.fillPrice,
            rawEdgePct: rawEdgeOverride ?? fill.netEdgePct + 0.0025,
            netEdgePct: fill.netEdgePct,
            ofiScore: market.ofiScore,
            spreadBps: market.spreadBps,
            toxicityScore: market.toxicityScore,
            feedSpreadBps: btc.feedSpreadBps,
          },
          sizing: { kellyFraction: 0.15, requestedUsd: fill.sizeUsd, approvedUsd: 0 },
          gates: [
            {
              gateName: 'Live CLOB Readiness',
              passed: false,
              detail: clobStatus.lastError ?? 'CLOB executionMode is not live',
            },
          ],
        });
      }
      return;
    }

    const isLiveClob = clobStatus.executionMode === 'live';

    if (isLiveClob) {
      if (fill.side === 'ARB_BOTH') {
        return; // Live parity arb requires dual atomic leg routing
      }
      const tokenId = fill.side === 'YES' ? market.yesTokenId : market.noTokenId;
      if (!/^\d{10,}$/.test(tokenId)) {
        const blockKey = `live-token:${market.id}`;
        if (now - (this.lastBlockedTraceByKey.get(blockKey) ?? 0) > 15_000) {
          this.lastBlockedTraceByKey.set(blockKey, now);
          this.pushTrace({
            id: `tr-live-tok-${now}-${++this.traceSeq}`,
            timestamp: now,
            controllerId: fill.controllerId,
            controllerName: fill.controllerName,
            marketId: market.id,
            marketQuestion: market.question,
            action: fill.side === 'YES' ? 'BUY_YES' : 'BUY_NO',
            outcome: 'BLOCKED',
            summary: `Blocked — Waiting for live Polymarket CLOB token ID sync on ${market.slug}.`,
            inputs: {
              btcSpot: btc.medianPrice,
              priceToBeat: market.priceToBeat,
              distanceUsd: market.priceToBeat > 0 ? btc.medianPrice - market.priceToBeat : 0,
              velocityPerSec: btc.velocityPerSec,
              modelProb: fill.modelProb,
              marketImpliedProb: fill.fillPrice,
              rawEdgePct: rawEdgeOverride ?? fill.netEdgePct + 0.0025,
              netEdgePct: fill.netEdgePct,
              ofiScore: market.ofiScore,
              spreadBps: market.spreadBps,
              toxicityScore: market.toxicityScore,
              feedSpreadBps: btc.feedSpreadBps,
            },
            sizing: sizingOverride ?? { kellyFraction: 0.15, requestedUsd: fill.sizeUsd, approvedUsd: 0 },
            gates: [
              {
                gateName: 'Live Polymarket Token Check',
                passed: false,
                detail: `Token "${tokenId}" is not a live Polymarket CLOB asset ID`,
              },
            ],
          });
        }
        return;
      }

      if (!this.scanner.hasLiveClobBook(market.id)) {
        const blockKey = `live-book:${market.id}`;
        if (now - (this.lastBlockedTraceByKey.get(blockKey) ?? 0) > 15_000) {
          this.lastBlockedTraceByKey.set(blockKey, now);
          this.pushTrace({
            id: `tr-live-book-${now}-${++this.traceSeq}`,
            timestamp: now,
            controllerId: fill.controllerId,
            controllerName: fill.controllerName,
            marketId: market.id,
            marketQuestion: market.question,
            action: fill.side === 'YES' ? 'BUY_YES' : 'BUY_NO',
            outcome: 'BLOCKED',
            summary: `Blocked — Waiting for live Polymarket CLOB L2 WebSocket book on ${market.slug} (no modeled quotes in live mode).`,
            inputs: {
              btcSpot: btc.medianPrice,
              priceToBeat: market.priceToBeat,
              distanceUsd: market.priceToBeat > 0 ? btc.medianPrice - market.priceToBeat : 0,
              velocityPerSec: btc.velocityPerSec,
              modelProb: fill.modelProb,
              marketImpliedProb: fill.fillPrice,
              rawEdgePct: rawEdgeOverride ?? fill.netEdgePct + 0.0025,
              netEdgePct: fill.netEdgePct,
              ofiScore: market.ofiScore,
              spreadBps: market.spreadBps,
              toxicityScore: market.toxicityScore,
              feedSpreadBps: btc.feedSpreadBps,
            },
            sizing: sizingOverride ?? { kellyFraction: 0.15, requestedUsd: fill.sizeUsd, approvedUsd: 0 },
            gates: [
              {
                gateName: 'Live CLOB L2 Book Check',
                passed: false,
                detail: `Awaiting live WebSocket orderbook snapshot for ${market.slug}`,
              },
            ],
          });
        }
        return;
      }

      if (this.pendingLiveMarketIds.has(market.id)) return;

      const isBtcUpDown = market.id === 'pm-btc-5m-updown' || market.id === 'pm-btc-15m-updown';
      const isFlipOrder =
        fill.controllerName.includes('Micro-Flip') || fill.controllerName.includes('Side-Switch');

      // Block live BTC 5m/15m trading until exact window open priceToBeat is verified from exchange klines
      if (isBtcUpDown && !this.scanner.hasVerifiedStrike(market.id)) {
        const blockKey = `live-strike:${market.id}`;
        if (now - (this.lastBlockedTraceByKey.get(blockKey) ?? 0) > 15_000) {
          this.lastBlockedTraceByKey.set(blockKey, now);
          this.pushTrace({
            id: `tr-live-strike-${now}-${++this.traceSeq}`,
            timestamp: now,
            controllerId: fill.controllerId,
            controllerName: fill.controllerName,
            marketId: market.id,
            marketQuestion: market.question,
            action: fill.side === 'YES' ? 'BUY_YES' : 'BUY_NO',
            outcome: 'BLOCKED',
            summary: `Blocked — Awaiting verified exact window open priceToBeat for ${market.slug} before live entry.`,
            inputs: {
              btcSpot: btc.medianPrice,
              priceToBeat: market.priceToBeat,
              distanceUsd: market.priceToBeat > 0 ? btc.medianPrice - market.priceToBeat : 0,
              velocityPerSec: btc.velocityPerSec,
              modelProb: fill.modelProb,
              marketImpliedProb: fill.fillPrice,
              rawEdgePct: rawEdgeOverride ?? fill.netEdgePct + 0.014,
              netEdgePct: fill.netEdgePct,
              ofiScore: market.ofiScore,
              spreadBps: market.spreadBps,
              toxicityScore: market.toxicityScore,
              feedSpreadBps: btc.feedSpreadBps,
            },
            sizing: sizingOverride ?? { kellyFraction: 0.15, requestedUsd: fill.sizeUsd, approvedUsd: 0 },
            gates: [
              {
                gateName: 'Verified Window Strike Check',
                passed: false,
                detail: `Syncing exact 5m/15m open price for ${market.slug}`,
              },
            ],
          });
        }
        return;
      }

      // Guard against extreme-odds lottery/overpriced entries (<24c or >78c), static model-vs-book mismatches (>18c),
      // double-stacking on the same market, and immediate re-entry churn after a close
      if (fill.fillPrice < 0.24 || fill.fillPrice > 0.78) {
        return;
      }
      if (isBtcUpDown && (fill.modelProb < 0.55 || fill.modelProb - fill.fillPrice > 0.18)) {
        return;
      }
      const openOnMarket = this.activeExecutors.filter((e) => e.marketId === market.id).length;
      if (openOnMarket >= 1) {
        return;
      }
      if (!isFlipOrder && now - (this.lastMarketCloseAt.get(market.id) ?? 0) < 10_000) {
        return;
      }

      // Dynamic global max order cap (configurable via Telegram /maxorder; default $10 / $5 on BTC Up/Down)
      const minOrderUsd = Math.ceil(5 * Math.max(0.22, fill.fillPrice) * 100) / 100;
      const maxWalletSliceUsd = Math.floor(this.engine.availableCashUsd * 0.25 * 100) / 100;
      const maxTradeUsd = isBtcUpDown ? this.getEffectiveBtcUpDownCapUsd() : this.maxOrderUsd;
      const effectiveCapUsd = Math.min(
        this.maxOrderUsd,
        Math.max(minOrderUsd, maxWalletSliceUsd),
        maxTradeUsd,
      );
      if (this.engine.availableCashUsd < minOrderUsd || effectiveCapUsd < minOrderUsd) {
        const blockKey = `live-cash:${market.id}`;
        if (now - (this.lastBlockedTraceByKey.get(blockKey) ?? 0) > 15_000) {
          this.lastBlockedTraceByKey.set(blockKey, now);
          this.pushTrace({
            id: `tr-live-cash-${now}-${++this.traceSeq}`,
            timestamp: now,
            controllerId: fill.controllerId,
            controllerName: fill.controllerName,
            marketId: market.id,
            marketQuestion: market.question,
            action: fill.side === 'YES' ? 'BUY_YES' : 'BUY_NO',
            outcome: 'BLOCKED',
            summary: `Blocked — Insufficient live USDC.e ($${this.engine.availableCashUsd.toFixed(2)} free; min 5-share order needs $${minOrderUsd.toFixed(2)}, cap $${effectiveCapUsd.toFixed(2)}).`,
            inputs: {
              btcSpot: btc.medianPrice,
              priceToBeat: market.priceToBeat,
              distanceUsd: market.priceToBeat > 0 ? btc.medianPrice - market.priceToBeat : 0,
              velocityPerSec: btc.velocityPerSec,
              modelProb: fill.modelProb,
              marketImpliedProb: fill.fillPrice,
              rawEdgePct: rawEdgeOverride ?? fill.netEdgePct + 0.0025,
              netEdgePct: fill.netEdgePct,
              ofiScore: market.ofiScore,
              spreadBps: market.spreadBps,
              toxicityScore: market.toxicityScore,
              feedSpreadBps: btc.feedSpreadBps,
            },
            sizing: { kellyFraction: 0.15, requestedUsd: fill.sizeUsd, approvedUsd: 0 },
            gates: [
              {
                gateName: 'Live USDC.e Balance Check',
                passed: false,
                detail: `$${this.engine.availableCashUsd.toFixed(2)} free (cap $${effectiveCapUsd.toFixed(2)}) < $${minOrderUsd.toFixed(2)} min order`,
              },
            ],
          });
        }
        return;
      }
      const liveSizeUsd = Math.min(
        this.maxOrderUsd,
        isBtcUpDown
          ? Math.min(maxTradeUsd, Math.max(minOrderUsd, Math.round(Math.min(fill.sizeUsd, effectiveCapUsd) * 100) / 100))
          : Math.round(Math.max(minOrderUsd, Math.min(fill.sizeUsd, effectiveCapUsd)) * 100) / 100,
      );

      this.pendingLiveMarketIds.add(market.id);
      void this.clobAdapter
        .submitLiveOrder({
          tokenId,
          side: 'BUY',
          price: fill.fillPrice,
          sizeUsd: liveSizeUsd,
          postOnly: fill.orderType === 'MAKER_POST_ONLY',
          useMarketOrder: fill.orderType === 'TAKER_IOC',
          cancelAfterMs: this.router.getConfig().postOnlyCancelMs,
        })
        .then((res) => {
          this.pendingLiveMarketIds.delete(market.id);
          const commitNow = Date.now();
          if (!res.ok || !res.shares || res.shares <= 0) {
            this.pushTrace({
              id: `tr-clob-err-${commitNow}-${Math.random().toString(36).slice(2, 5)}`,
              timestamp: commitNow,
              controllerId: fill.controllerId,
              controllerName: fill.controllerName,
              marketId: market.id,
              marketQuestion: market.question,
              action: fill.side === 'YES' ? 'BUY_YES' : 'BUY_NO',
              outcome: 'BLOCKED',
              summary: `Blocked — Polymarket CLOB Rejected: ${res.reason ?? 'Order unfilled'}`,
              inputs: {
                btcSpot: btc.medianPrice,
                priceToBeat: market.priceToBeat,
                distanceUsd: market.priceToBeat > 0 ? btc.medianPrice - market.priceToBeat : 0,
                velocityPerSec: btc.velocityPerSec,
                modelProb: fill.modelProb,
                marketImpliedProb: fill.fillPrice,
                rawEdgePct: rawEdgeOverride ?? fill.netEdgePct + 0.0025,
                netEdgePct: fill.netEdgePct,
                ofiScore: market.ofiScore,
                spreadBps: market.spreadBps,
                toxicityScore: market.toxicityScore,
                feedSpreadBps: btc.feedSpreadBps,
              },
              sizing: { kellyFraction: 0.15, requestedUsd: liveSizeUsd, approvedUsd: 0 },
              gates: [
                {
                  gateName: 'Polymarket CLOB Live Submission',
                  passed: false,
                  detail: res.reason ?? 'Rejected or unfilled on CLOB',
                },
              ],
            });
            return;
          }

          const confirmedPrice = res.price ?? fill.fillPrice;
          const confirmedShares = res.shares;
          const confirmedFill: RoutedFillResult = {
            ...fill,
            fillPrice: confirmedPrice,
            sizeUsd: Math.round(confirmedShares * confirmedPrice * 100) / 100,
            summary: `${fill.summary} [LIVE CLOB #${res.orderId}]`,
          };
          if (this.liveCashUsd !== null) {
            this.liveCashUsd = Math.max(
              0,
              Math.round((this.liveCashUsd - confirmedFill.sizeUsd) * 100) / 100,
            );
          }
          this.commitExecutorRecord(
            confirmedFill,
            btc,
            btcPerp,
            market,
            commitNow,
            true,
            res.orderId,
            { kellyFraction: sizingOverride?.kellyFraction ?? 0.15, requestedUsd: liveSizeUsd, approvedUsd: confirmedFill.sizeUsd },
            gatesOverride,
            actionOverride,
            rawEdgeOverride,
            tokenId,
            confirmedShares,
          );
          setTimeout(() => {
            void this.syncClobState();
          }, 2500);
        })
        .catch(() => {
          this.pendingLiveMarketIds.delete(market.id);
        });
      return;
    }

    const paperCappedSize = Math.round(Math.min(this.maxOrderUsd, Math.max(1, fill.sizeUsd)) * 100) / 100;
    const paperFill: RoutedFillResult = { ...fill, sizeUsd: paperCappedSize };
    const paperSizing = sizingOverride
      ? { ...sizingOverride, approvedUsd: Math.min(this.maxOrderUsd, sizingOverride.approvedUsd) }
      : undefined;

    this.commitExecutorRecord(
      paperFill,
      btc,
      btcPerp,
      market,
      now,
      false,
      undefined,
      paperSizing,
      gatesOverride,
      actionOverride,
      rawEdgeOverride,
    );
  }

  private commitExecutorRecord(
    fill: RoutedFillResult,
    btc: AggregatedBtcState,
    btcPerp: ReturnType<PerpFeedService['getMarket']>,
    market: NonNullable<ReturnType<PolymarketScanner['getMarket']>>,
    now: number,
    isLiveClob: boolean,
    liveOrderId: string | undefined,
    sizingOverride?: { kellyFraction: number; requestedUsd: number; approvedUsd: number },
    gatesOverride?: DecisionTrace['gates'],
    actionOverride?: DecisionTrace['action'],
    rawEdgeOverride?: number,
    tokenIdOverride?: string,
    exactSharesOverride?: number,
  ): void {
    const traceId = `tr-${now}-${Math.random().toString(36).slice(2, 6)}`;
    const sizing = sizingOverride ?? {
      kellyFraction: 0.15,
      requestedUsd: fill.sizeUsd,
      approvedUsd: fill.sizeUsd,
    };
    const gates = gatesOverride ?? [
      {
        gateName: isLiveClob ? 'Polymarket CLOB Live Fill' : 'Maker-First Post-Only Fill',
        passed: true,
        detail: isLiveClob
          ? `Signed & filled live CLOB order #${liveOrderId ?? 'ok'} @ $${fill.fillPrice.toFixed(3)}`
          : `Passive quote filled @ $${fill.fillPrice.toFixed(3)} (${fill.slippageBps >= 0 ? '+' : ''}${fill.slippageBps} bps vs mid, rebate +$${fill.feeOrRebateUsd.toFixed(2)})`,
      },
    ];
    this.pushTrace({
      id: traceId,
      timestamp: now,
      controllerId: fill.controllerId,
      controllerName: fill.controllerName,
      marketId: market.id,
      marketQuestion: market.question,
      action:
        actionOverride ??
        (fill.side === 'YES' ? 'BUY_YES' : fill.side === 'NO' ? 'BUY_NO' : 'ARB_PAIR'),
      outcome: 'EXECUTED',
      summary: fill.summary,
      inputs: {
        btcSpot: btc.medianPrice,
        priceToBeat: market.priceToBeat,
        distanceUsd: market.priceToBeat > 0 ? btc.medianPrice - market.priceToBeat : 0,
        velocityPerSec: btc.velocityPerSec,
        modelProb: fill.modelProb,
        marketImpliedProb: fill.fillPrice,
        rawEdgePct: rawEdgeOverride ?? fill.netEdgePct + 0.0025,
        netEdgePct: fill.netEdgePct,
        ofiScore: market.ofiScore,
        spreadBps: market.spreadBps,
        toxicityScore: market.toxicityScore,
        feedSpreadBps: btc.feedSpreadBps,
      },
      sizing,
      gates,
    });

    const execId = `ex-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const shares = exactSharesOverride ?? fill.sizeUsd / Math.max(0.03, fill.fillPrice);
    const resolvedTokenId =
      tokenIdOverride ??
      (fill.side === 'YES'
        ? market.yesTokenId
        : fill.side === 'NO'
          ? market.noTokenId
          : undefined);
    const executor: PositionExecutorRecord = {
      id: execId,
      traceId,
      controllerId: fill.controllerId,
      controllerName: fill.controllerName,
      marketId: market.id,
      marketQuestion: market.question,
      side: fill.side,
      status: 'ACTIVE',
      entryPrice: fill.fillPrice,
      markPrice: fill.fillPrice,
      peakPrice: fill.fillPrice,
      sizeUsd: fill.sizeUsd,
      shares: Math.round(shares * 100) / 100,
      unrealizedPnlUsd: 0,
      unrealizedPnlPct: 0,
      realizedPnlUsd: null,
      openedAt: now,
      closedAt: null,
      closeReason: null,
      tripleBarrier: { ...fill.tripleBarrier },
      trailingStopPrice: null,
      orderType: fill.orderType,
      expectedEntryPrice: fill.expectedPrice,
      slippageBps: fill.slippageBps,
      executionLatencyUs: fill.executionLatencyUs,
      feeOrRebateUsd: fill.feeOrRebateUsd,
      tokenId: resolvedTokenId,
      liveOrderId,
    };
    this.activeExecutors.unshift(executor);
    this.learning.captureEntrySnapshot(executor.id, {
      btc,
      apex: this.latestApex,
      btcPerp,
      market,
    });
    this.recalculatePortfolio(now);

    const modeTag = isLiveClob ? `[LIVE CLOB #${liveOrderId ?? 'ok'}]` : '[PAPER]';
    this.callbacks.onAlert?.(
      'entry',
      `${modeTag} OPENED ${executor.side} [${fill.orderType === 'MAKER_POST_ONLY' ? 'MAKER' : 'IOC'}] · ${fill.controllerName}\nMarket: ${market.question}\nEntry: $${executor.entryPrice.toFixed(3)} · Shares: ${executor.shares} · Size: $${executor.sizeUsd}\nEdge: +${(fill.netEdgePct * 100).toFixed(2)}% · ID: ${execId}`,
      { executorId: execId, sourceMode: isLiveClob ? 'LIVE' : 'PAPER' },
    );
  }

  public updateStrategy(
    id: StrategyId,
    patch: Partial<Omit<StrategyControllerConfig, 'id' | 'tripleBarrier'>> & {
      tripleBarrier?: Partial<StrategyControllerConfig['tripleBarrier']>;
    },
  ): StrategyControllerConfig | null {
    const strat = this.strategies.find((s) => s.id === id);
    if (!strat) return null;
    if (typeof patch.enabled === 'boolean') strat.enabled = patch.enabled;
    if (typeof patch.maxAllocationUsd === 'number') {
      strat.maxAllocationUsd = Math.max(1, Math.min(this.maxOrderUsd, patch.maxAllocationUsd));
    }
    if (typeof patch.minEdgePct === 'number') strat.minEdgePct = patch.minEdgePct;
    if (typeof patch.cooldownSec === 'number') strat.cooldownSec = patch.cooldownSec;
    if (typeof patch.maxSpreadBps === 'number') strat.maxSpreadBps = patch.maxSpreadBps;
    if (typeof patch.kellyMultiplier === 'number') strat.kellyMultiplier = patch.kellyMultiplier;
    if (patch.tripleBarrier) {
      strat.tripleBarrier = { ...strat.tripleBarrier, ...patch.tripleBarrier };
    }
    this.persistence.markDirty();
    return structuredClone(strat);
  }

  public forceEnter(
    side: 'YES' | 'NO',
    marketId = 'pm-btc-5m-updown',
    sizeUsd = this.maxOrderUsd,
  ): PositionExecutorRecord | null {
    const market =
      this.scanner.getMarket(marketId) ?? this.scanner.getMarkets()[0];
    if (!market) return null;
    const btc = this.aggregator.getState();
    const now = Date.now();
    const entryPrice = side === 'YES' ? market.yesAsk : market.noAsk;
    const isBtcUpDown = market.id === 'pm-btc-5m-updown' || market.id === 'pm-btc-15m-updown';
    const hardCap =
      isBtcUpDown && this.clobAdapter.getStatus().executionMode === 'live'
        ? this.getEffectiveBtcUpDownCapUsd()
        : this.maxOrderUsd;
    const approvedUsd =
      Math.round(
        Math.min(
          hardCap,
          this.maxOrderUsd,
          Math.max(1, sizeUsd),
          Math.max(1, this.engine.availableCashUsd),
        ) * 100,
      ) / 100;
    const traceId = `tr-force-${now}-${Math.random().toString(36).slice(2, 5)}`;
    const execId = `ex-f-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const modelProb = side === 'YES' ? market.modelUpProb : 1 - market.modelUpProb;

    this.pushTrace({
      id: traceId,
      timestamp: now,
      controllerId: 'apex_crypto_scalper',
      controllerName: 'Manual Force Entry (Telegram RPC)',
      marketId: market.id,
      marketQuestion: market.question,
      action: side === 'YES' ? 'BUY_YES' : 'BUY_NO',
      outcome: 'EXECUTED',
      summary: `Operator triggered /force${side === 'YES' ? 'long' : 'short'} on ${market.question} at $${entryPrice.toFixed(3)} ($${approvedUsd}). Managed by TripleBarrier executor.`,
      inputs: {
        btcSpot: btc.medianPrice,
        priceToBeat: market.priceToBeat,
        distanceUsd: market.priceToBeat > 0 ? btc.medianPrice - market.priceToBeat : 0,
        velocityPerSec: btc.velocityPerSec,
        modelProb,
        marketImpliedProb: entryPrice,
        rawEdgePct: modelProb - entryPrice,
        netEdgePct: modelProb - entryPrice - 0.0025,
        ofiScore: market.ofiScore,
        spreadBps: market.spreadBps,
        toxicityScore: market.toxicityScore,
        feedSpreadBps: btc.feedSpreadBps,
      },
      sizing: {
        kellyFraction: 0.1,
        requestedUsd: sizeUsd,
        approvedUsd,
      },
      gates: [
        {
          gateName: 'Operator Force Entry Override',
          passed: true,
          detail: 'Manual Telegram /forcelong or /forceshort override authorized',
        },
      ],
    });

    const strat = this.strategies[0];
    const tokenId = side === 'YES' ? market.yesTokenId : market.noTokenId;
    const executor: PositionExecutorRecord = {
      id: execId,
      traceId,
      controllerId: strat.id,
      controllerName: 'Force Entry (RPC)',
      marketId: market.id,
      marketQuestion: market.question,
      side,
      status: 'ACTIVE',
      entryPrice,
      markPrice: entryPrice,
      peakPrice: entryPrice,
      sizeUsd: approvedUsd,
      shares: Math.round((approvedUsd / Math.max(0.03, entryPrice)) * 100) / 100,
      unrealizedPnlUsd: 0,
      unrealizedPnlPct: 0,
      realizedPnlUsd: null,
      openedAt: now,
      closedAt: null,
      closeReason: null,
      tripleBarrier: { ...strat.tripleBarrier },
      trailingStopPrice: null,
      tokenId,
    };
    if (this.clobAdapter.getStatus().executionMode === 'live') {
      void this.clobAdapter
        .submitLiveOrder({ tokenId, side: 'BUY', price: entryPrice, sizeUsd: approvedUsd })
        .then((res) => {
          const trace = this.traces.find((t) => t.id === traceId);
          if (trace) {
            trace.summary = `${trace.summary} ${res.ok ? `[LIVE CLOB #${res.orderId}]` : `[CLOB REJECTED: ${res.reason}]`}`;
          }
          if (res.ok && res.shares && res.shares > 0) {
            const filledPrice = res.price ?? entryPrice;
            executor.entryPrice = filledPrice;
            executor.markPrice = filledPrice;
            executor.peakPrice = filledPrice;
            executor.shares = res.shares;
            executor.sizeUsd = Math.round(res.shares * filledPrice * 100) / 100;
            executor.liveOrderId = res.orderId;
            this.activeExecutors.unshift(executor);
            this.recalculatePortfolio(Date.now());
            setTimeout(() => {
              void this.syncClobState();
            }, 2500);
          }
        });
      return executor;
    }
    this.activeExecutors.unshift(executor);
    this.recalculatePortfolio(now);
    return executor;
  }

  public injectCatalyst(headline: string, sentiment: 'bullish' | 'bearish'): NewsCatalystEvent {
    const ev: NewsCatalystEvent = {
      id: `manual-cat-${Date.now()}`,
      timestamp: Date.now(),
      source: 'Operator Event Trigger',
      headline,
      sentiment,
      impactScore: 0.84,
      marketTag: 'BTC 5m',
    };
    this.scanner.pushCatalyst(ev);
    return ev;
  }

  public findTraceOrExecutor(refId: string): {
    trace?: DecisionTrace;
    executor?: PositionExecutorRecord;
  } {
    const clean = refId.trim().toLowerCase();
    const executor =
      this.activeExecutors.find((e) => e.id.toLowerCase() === clean || e.traceId.toLowerCase() === clean) ??
      this.closedExecutors.find((e) => e.id.toLowerCase() === clean || e.traceId.toLowerCase() === clean);
    const trace =
      (executor ? this.traces.find((t) => t.id === executor.traceId) : undefined) ??
      this.traces.find((t) => t.id.toLowerCase() === clean) ??
      this.traces[0];
    return { trace, executor };
  }

  public exportConfigBundle(): Record<string, unknown> {
    return {
      exportedAt: new Date().toISOString(),
      architecture: 'PolyPulse Hybrid (Apex Quant Scalper + Perpetuals + Hummingbot V2 + Freqtrade)',
      executionMode: this.engine.mode,
      strategies: this.strategies,
      perpConfig: this.perpEngine.getConfig(),
      protections: this.protections.getConfig(),
    };
  }

  /**
   * Executes a sub-millisecond BTC 5m/15m Micro-Arb FAK entry, emergency feed cut-loss,
   * or atomic YES <-> NO Dynamic Flip (closing the losing leg via FAK SELL and immediately
   * opening the opposite winning side via FAK BUY upon fill confirmation).
   */
  private executeMicroArbAction(
    action: NonNullable<ReturnType<MicroArbFlipEngine['evaluateHotTick']>>,
    btc: AggregatedBtcState,
    btcPerp: ReturnType<PerpFeedService['getMarket']>,
    targetMarket: NonNullable<ReturnType<PolymarketScanner['getMarket']>>,
    now: number,
    startNs: number,
  ): void {
    const strat =
      this.strategies.find((s) => s.id === 'btc_latency_scalp') ?? this.strategies[0];

    if (action.kind === 'EMERGENCY_EXIT' && action.closeExecutorId) {
      const existing = this.activeExecutors.find((e) => e.id === action.closeExecutorId);
      if (!existing || (existing.side !== 'YES' && existing.side !== 'NO')) return;
      const exitPrice = existing.side === 'YES' ? targetMarket.yesBid : targetMarket.noBid;
      this.closeExecutor(existing.id, action.detail, exitPrice);
      return;
    }

    if (action.kind === 'DYNAMIC_FLIP' && action.closeExecutorId) {
      const flipT0 = performance.now();
      const existing = this.activeExecutors.find((e) => e.id === action.closeExecutorId);
      if (!existing || (existing.side !== 'YES' && existing.side !== 'NO')) return;

      const fromSide = existing.side;
      const exitPrice = fromSide === 'YES' ? targetMarket.yesBid : targetMarket.noBid;

      const executeOppositeReEntry = (closedRec: PositionExecutorRecord): void => {
        const reNow = Date.now();
        const freshBtc = this.aggregator.getState();
        const freshPerp = this.perpFeed.getMarket('BTC-PERP');
        const freshMarket = this.scanner.getMarket(targetMarket.id) ?? targetMarket;
        if (freshMarket.secondsRemaining < 12) return;

        const freshFairUp = this.microArb.computeFastFairUpProb(freshBtc, freshPerp, freshMarket);
        const freshOppFair = action.side === 'YES' ? freshFairUp : 1 - freshFairUp;
        const freshOppAsk = action.side === 'YES' ? freshMarket.yesAsk : freshMarket.noAsk;
        const freshOppMid = action.side === 'YES' ? freshMarket.yesMid : freshMarket.noMid;
        const freshNetEdge = Math.max(0.002, freshOppFair - freshOppAsk - 0.0018);

        // Confirm opposite side still has strong winning odds & sane price (22c..75c) before firing re-entry leg
        if (freshOppFair < 0.55 || freshOppAsk < 0.22 || freshOppAsk > 0.75) return;

        const slippageBps =
          Math.round(((freshOppAsk - freshOppMid) / Math.max(0.01, freshOppMid)) * 10_000 * 10) / 10;
        const flipLatencyUs = Math.max(12, Math.round((performance.now() - flipT0) * 1000));
        const flipSizeUsd =
          Math.round(
            Math.min(this.maxOrderUsd, Math.max(3, Math.min(action.sizeUsd, Math.max(3, this.engine.availableCashUsd)))) * 100,
          ) / 100;

        const fill: RoutedFillResult = {
          controllerId: strat.id,
          controllerName: `Micro-Flip (${action.trigger})`,
          marketId: freshMarket.id,
          marketQuestion: freshMarket.question,
          side: action.side,
          orderType: 'TAKER_IOC',
          fillPrice: freshOppAsk,
          expectedPrice: freshOppMid,
          slippageBps,
          executionLatencyUs: flipLatencyUs,
          feeOrRebateUsd: 0,
          sizeUsd: flipSizeUsd,
          netEdgePct: freshNetEdge,
          modelProb: freshOppFair,
          tripleBarrier: {
            takeProfitPct: 0.11,
            stopLossPct: 0.12,
            trailingActivationPct: 0.06,
            trailingDeltaPct: 0.025,
            timeLimitSec: Math.min(95, Math.max(45, freshMarket.secondsRemaining - 6)),
          },
          summary: action.detail,
        };

        this.spawnExecutorFromFill(
          fill,
          freshBtc,
          freshPerp,
          freshMarket,
          reNow,
          { kellyFraction: 0.25, requestedUsd: flipSizeUsd, approvedUsd: flipSizeUsd },
          [
            {
              gateName: 'Active Feed Reversal Engine',
              passed: true,
              detail: `Confirmed ${fromSide}->${action.side} flip (${action.trigger}) · opp win odds ${(freshOppFair * 100).toFixed(1)}%`,
            },
          ],
          action.side === 'YES' ? 'BUY_YES' : 'BUY_NO',
          freshNetEdge + 0.0018,
        );

        const flipEvent: MicroFlipEvent = {
          id: `flip-${reNow.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          timestamp: reNow,
          marketId: freshMarket.id,
          fromSide,
          toSide: action.side,
          trigger: action.trigger === 'QUORUM_LAG_SNIPE' ? 'QUORUM_SNAP' : action.trigger,
          flipLatencyUs,
          closedPnlUsd: closedRec.realizedPnlUsd ?? 0,
          oldExitPrice: closedRec.markPrice,
          newEntryPrice: freshOppAsk,
          quorumCount: freshBtc.leadQuorumCount,
          impulse250msUsd: freshBtc.impulse250msUsd,
          btcSpot: freshBtc.medianPrice,
          priceToBeat: freshMarket.priceToBeat,
          detail: action.detail,
        };
        this.microArb.recordFlipEvent(flipEvent);
        this.callbacks.onAgentEvent?.('dynamic_flip', flipEvent as unknown as Record<string, unknown>);
        const isLiveFlip = this.clobAdapter.getStatus().executionMode === 'live';
        const modeTag = isLiveFlip ? '[LIVE CLOB FLIP]' : '[PAPER FLIP]';
        this.callbacks.onAlert?.(
          'entry',
          `${modeTag} ${fromSide} -> ${action.side} (${action.trigger}) · ${freshMarket.category}\nClosed ${fromSide}: ${(closedRec.realizedPnlUsd ?? 0) >= 0 ? '+' : ''}$${(closedRec.realizedPnlUsd ?? 0).toFixed(2)}\nRe-entered ${action.side} @ $${freshOppAsk.toFixed(3)} · Opp Win Odds ${(freshOppFair * 100).toFixed(1)}%`,
          { sourceMode: isLiveFlip ? 'LIVE' : 'PAPER' },
        );
      };

      // Close losing side immediately (via FAK SELL in live mode) and chain straight into opposite side on fill!
      this.closeExecutor(
        existing.id,
        `Dynamic Flip ${fromSide}->${action.side} (${action.trigger})`,
        exitPrice,
        executeOppositeReEntry,
      );
      return;
    }

    // MICRO_ENTRY IOC fast path
    const gateCheck = this.protections.evaluateGates({
      engine: this.engine,
      btc,
      market: targetMarket,
      strategy: strat,
      activeExecutors: this.activeExecutors,
      netEdgePct: action.netEdgePct,
      proposedUsd: action.sizeUsd,
    });
    if (!gateCheck.allowed) return;

    const expectedMid = action.side === 'YES' ? targetMarket.yesMid : targetMarket.noMid;
    const slippageBps = Math.round(((action.entryPrice - expectedMid) / Math.max(0.01, expectedMid)) * 10_000 * 10) / 10;
    const execUs = Math.max(10, Math.round((performance.now() - startNs) * 1000));
    const fill: RoutedFillResult = {
      controllerId: strat.id,
      controllerName: 'BTC 5m Micro-Arb (5-Venue)',
      marketId: targetMarket.id,
      marketQuestion: targetMarket.question,
      side: action.side,
      orderType: 'TAKER_IOC',
      fillPrice: action.entryPrice,
      expectedPrice: expectedMid,
      slippageBps,
      executionLatencyUs: execUs,
      feeOrRebateUsd: -Math.round(action.sizeUsd * 0.0015 * 1000) / 1000,
      sizeUsd: action.sizeUsd,
      netEdgePct: action.netEdgePct,
      modelProb: action.fairProb,
      tripleBarrier: {
        takeProfitPct: 0.11,
        stopLossPct: 0.12,
        trailingActivationPct: 0.06,
        trailingDeltaPct: 0.025,
        timeLimitSec: Math.min(95, Math.max(45, targetMarket.secondsRemaining - 6)),
      },
      summary: action.detail,
    };
    this.microArb.recordMicroEntry();
    this.spawnExecutorFromFill(
      fill,
      btc,
      btcPerp,
      targetMarket,
      now,
      { kellyFraction: 0.25, requestedUsd: action.sizeUsd, approvedUsd: action.sizeUsd },
      gateCheck.gates,
      action.side === 'YES' ? 'BUY_YES' : 'BUY_NO',
      action.netEdgePct + 0.0018,
    );
    this.callbacks.onAgentEvent?.('micro_entry', {
      marketId: targetMarket.id,
      side: action.side,
      entryPrice: action.entryPrice,
      sizeUsd: action.sizeUsd,
      edgeBps: Math.round(action.netEdgePct * 10_000),
      quorumCount: btc.leadQuorumCount,
      latencyUs: execUs,
    });
  }

  /**
   * Instant atomic YES <-> NO reversal for BTC 5m triggered by Hermes Agent or Operator.
   * If no 5m position is open, enters in the requested target side (or current live micro-arb bias).
   */
  public forceFlip5m(params?: {
    targetSide?: 'YES' | 'NO';
    sizeUsd?: number;
    reason?: string;
  }): { ok: boolean; flip?: MicroFlipEvent; opened?: PositionExecutorRecord; error?: string } {
    const t0 = performance.now();
    const now = Date.now();
    const btc5m = this.scanner.getMarket('pm-btc-5m-updown');
    if (!btc5m) return { ok: false, error: 'BTC 5m contract unavailable' };
    const btc = this.aggregator.getState();
    const btcPerp = this.perpFeed.getMarket('BTC-PERP');
    const fairUp = this.microArb.computeFastFairUpProb(btc, btcPerp, btc5m);

    const open5m = this.activeExecutors.find(
      (e) => e.marketId === btc5m.id && (e.side === 'YES' || e.side === 'NO'),
    );

    if (open5m && (open5m.side === 'YES' || open5m.side === 'NO')) {
      const fromSide = open5m.side;
      const toSide: 'YES' | 'NO' =
        params?.targetSide && params.targetSide !== fromSide
          ? params.targetSide
          : fromSide === 'YES'
            ? 'NO'
            : 'YES';
      const exitPrice = fromSide === 'YES' ? btc5m.yesBid : btc5m.noBid;
      const closed = this.closeExecutor(
        open5m.id,
        params?.reason ?? `Agent/Operator Atomic Flip ${fromSide}->${toSide}`,
        exitPrice,
      );
      const entryPrice = toSide === 'YES' ? btc5m.yesAsk : btc5m.noAsk;
      const sizeUsd = Math.min(this.maxOrderUsd, params?.sizeUsd ?? open5m.sizeUsd);
      const opened = this.forceEnter(toSide, btc5m.id, sizeUsd);
      const flipLatencyUs = Math.max(12, Math.round((performance.now() - t0) * 1000));
      const flipEvent: MicroFlipEvent = {
        id: `flip-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        timestamp: now,
        marketId: btc5m.id,
        fromSide,
        toSide,
        trigger: 'AGENT_OVERRIDE',
        flipLatencyUs,
        closedPnlUsd: closed?.realizedPnlUsd ?? 0,
        oldExitPrice: exitPrice,
        newEntryPrice: entryPrice,
        quorumCount: btc.leadQuorumCount,
        impulse250msUsd: btc.impulse250msUsd,
        btcSpot: btc.medianPrice,
        priceToBeat: btc5m.priceToBeat,
        detail: params?.reason ?? `Instant atomic ${fromSide}->${toSide} reversal executed in ${flipLatencyUs}µs.`,
      };
      this.microArb.recordFlipEvent(flipEvent);
      this.callbacks.onAgentEvent?.('dynamic_flip', flipEvent as unknown as Record<string, unknown>);
      return { ok: true, flip: flipEvent, opened: opened ?? undefined };
    }

    const side: 'YES' | 'NO' = params?.targetSide ?? (fairUp >= 0.5 ? 'YES' : 'NO');
    const opened = this.forceEnter(side, btc5m.id, params?.sizeUsd ?? this.microArb.getConfig().maxSizeUsd);
    if (!opened) return { ok: false, error: 'Unable to open BTC 5m position' };
    return { ok: true, opened };
  }

  /**
   * Ultra-compact ~1KB JSON pulse for Headless Hermes Agent control loops.
   * Zero heavy arrays, zero UI formatting overhead.
   */
  public getAgentPulse(): Record<string, unknown> {
    const btc = this.aggregator.getState();
    const btc5m = this.scanner.getMarket('pm-btc-5m-updown');
    const btcPerp = this.perpFeed.getMarket('BTC-PERP');
    const micro = this.microArb.getTelemetry(this.headlessMode, this.agentAuthRequired);
    const execQ = this.router.getQualityMetrics(this.scanner.clobWs.getStats());

    return {
      ts: Date.now(),
      headlessMode: this.headlessMode,
      agentAuthRequired: this.agentAuthRequired,
      engine: {
        armed: this.engine.armed,
        mode: this.engine.mode,
        killSwitch: this.engine.killSwitchEngaged,
        maxOrderUsd: this.maxOrderUsd,
        equityUsd: this.engine.equityUsd,
        availableCashUsd: this.engine.availableCashUsd,
        exposureUsd: this.engine.totalExposureUsd,
        realizedPnlUsd: this.engine.realizedPnlUsd,
        unrealizedPnlUsd: this.engine.unrealizedPnlUsd,
        winRatePct: this.engine.winRatePct,
        closedTrades: this.engine.totalClosedTrades,
        avgTickUs: this.engine.avgTickToTradeUs,
        p99TickUs: this.engine.p99TickToTradeUs,
        uptimeSec: this.engine.uptimeSec,
      },
      feeds: [
        ...this.aggregator.getFeedStatuses(),
        this.perpFeed.getFeedStatus(),
        ...this.scanner.getFeedStatuses(),
      ].map((f) => ({
        id: f.id,
        status: f.status,
        price: f.lastPrice,
        latMs: f.latencyMs,
        tps: f.ticksPerSec,
      })),
      btc: {
        median: btc.medianPrice,
        vel: btc.velocityPerSec,
        impulse250ms: btc.impulse250msUsd,
        impulse1s: btc.impulse1sUsd,
        quorumDir: btc.leadQuorumDirection,
        quorumCount: btc.leadQuorumCount,
        fastestVenue: btc.fastestVenue,
        spreadBps: btc.feedSpreadBps,
        perpBasisBps: btcPerp.basisBps,
        perpCvd10sUsd: btcPerp.cvd10sUsd,
        fundingAprPct: btcPerp.fundingAprPct,
      },
      btc5m: btc5m
        ? {
            id: btc5m.id,
            priceToBeat: btc5m.priceToBeat,
            distUsd: Math.round((btc.medianPrice - btc5m.priceToBeat) * 100) / 100,
            secLeft: btc5m.secondsRemaining,
            yesBid: btc5m.yesBid,
            yesAsk: btc5m.yesAsk,
            noBid: btc5m.noBid,
            noAsk: btc5m.noAsk,
            spreadBps: btc5m.spreadBps,
            ofi: btc5m.ofiScore,
            tox: btc5m.toxicityScore,
            fairUpProb: micro.fairUpProb,
            liveBias: micro.liveBias,
            liveEdgeBps: micro.liveEdgeBps,
          }
        : null,
      microArb: {
        config: micro.config,
        decisionUs: micro.decisionLatencyUs,
        flipsThisWindow: micro.flipsThisWindow,
        totalMicroEntries: micro.totalMicroEntries,
        totalDynamicFlips: micro.totalDynamicFlips,
        avgFlipUs: micro.avgFlipLatencyUs,
        lastFlip: micro.recentFlips[0] ?? null,
      },
      apex: {
        score: this.latestApex.compositeScore,
        regime: this.latestApex.regime,
        bias: this.latestApex.bias,
        actionable: this.latestApex.actionable,
      },
      router: {
        makerFillRatePct: execQ.makerFillRatePct,
        avgSlipBps: execQ.avgSlippageBps,
        netFeeSavingsUsd: execQ.netFeeSavingsUsd,
        l2WsUps: execQ.l2WsUpdatesPerSec,
      },
      openPositions: this.activeExecutors.map((e) => ({
        id: e.id,
        marketId: e.marketId,
        controller: e.controllerId,
        side: e.side,
        entry: e.entryPrice,
        mark: e.markPrice,
        sizeUsd: e.sizeUsd,
        uPnlUsd: e.unrealizedPnlUsd,
        ageSec: Math.round((Date.now() - e.openedAt) / 1000),
      })),
      openPerps: this.perpEngine.getOpenPositions().map((p) => ({
        id: p.id,
        symbol: p.symbol,
        side: p.side,
        lev: p.leverage,
        marginUsd: p.marginUsd,
        uPnlUsd: p.unrealizedPnlUsd,
      })),
      locks: this.protections.getActiveLocks().map((l) => ({
        id: l.id,
        rule: l.rule,
        scope: l.scope,
        secLeft: Math.max(0, Math.round((l.expiresAt - Date.now()) / 1000)),
      })),
      strategiesEnabled: this.strategies.filter((s) => s.enabled).map((s) => s.id),
    };
  }

  public getSnapshot(): EngineSnapshot {
    return {
      engine: { ...this.engine },
      btc: this.aggregator.getState(),
      feeds: [
        ...this.aggregator.getFeedStatuses(),
        this.perpFeed.getFeedStatus(),
        ...this.scanner.getFeedStatuses(),
      ],
      markets: this.scanner.getMarkets(),
      strategies: structuredClone(this.strategies),
      strategyMetrics: structuredClone(this.strategyMetrics),
      activeExecutors: this.activeExecutors.map((e) => ({ ...e })),
      closedExecutors: this.closedExecutors.slice(0, 40).map((e) => ({ ...e })),
      pendingMakerOrders: this.router.getPendingAndRecentOrders(),
      routerConfig: this.router.getConfig(),
      executionQuality: this.router.getQualityMetrics(this.scanner.clobWs.getStats()),
      microArb: this.microArb.getTelemetry(this.headlessMode, this.agentAuthRequired),
      traces: this.traces.slice(0, 60).map((t) => ({ ...t })),
      protections: this.protections.getConfig(),
      locks: this.protections.getActiveLocks(),
      telegram: this.telegramStatusProvider(),
      telegramLog: this.telegramLogProvider(),
      clob: this.clobAdapter.getStatus(),
      catalysts: this.scanner.getCatalysts(),
      equityCurve: this.equityCurve.slice(-80),
      apex: structuredClone(this.latestApex),
      perpMarkets: this.perpFeed.getMarkets(),
      perpLiquidations: this.perpFeed.getLiquidations(),
      perpPositions: this.perpEngine.getOpenPositions(),
      perpClosedPositions: this.perpEngine.getClosedPositions(),
      perpConfig: this.perpEngine.getConfig(),
      perpSummary: this.perpEngine.getSummary(this.activeExecutors),
      learning: this.learning.getState(),
    };
  }
}
