import type {
  AggregatedBtcState,
  EngineRuntimeState,
  GateEvaluation,
  PolymarketContract,
  PositionExecutorRecord,
  ProtectionLock,
  ProtectionRulesConfig,
  StrategyControllerConfig,
} from '../../shared/types.ts';

export const DEFAULT_PROTECTIONS: ProtectionRulesConfig = {
  stoplossGuard: {
    enabled: true,
    lookbackSec: 600,
    tradeLimit: 3,
    stopDurationSec: 180,
    onlyPerMarket: true,
  },
  maxDrawdown: {
    enabled: true,
    maxDrawdownPct: 4.5,
    stopDurationSec: 300,
  },
  cooldownPeriod: {
    enabled: true,
    cooldownSec: 18,
  },
  exposureCap: {
    enabled: true,
    maxTotalExposureUsd: 2500,
    maxConcurrentPositions: 5,
    maxSinglePositionUsd: 10,
  },
  toxicityShield: {
    enabled: true,
    maxToxicityScore: 0.78,
    maxFeedDivergenceBps: 18,
  },
};

interface StopLossEvent {
  ts: number;
  marketId: string;
}

/**
 * Freqtrade-inspired Protections Manager + Risk Gatekeeper.
 * Evaluates every ExecutionIntent against Master Switch, StoplossGuard,
 * MaxDrawdown, CooldownPeriod, ExposureCap, and VPIN-Lite ToxicityShield.
 */
export class ProtectionManager {
  private config: ProtectionRulesConfig = structuredClone(DEFAULT_PROTECTIONS);
  private locks: ProtectionLock[] = [];
  private recentStopLosses: StopLossEvent[] = [];
  private consecutiveLosses = 0;
  private hardMaxOrderUsd = 10;

  public setHardMaxOrderUsd(usd: number): number {
    this.hardMaxOrderUsd = Math.round(Math.max(1, Math.min(500, usd)) * 100) / 100;
    this.config.exposureCap.maxSinglePositionUsd = this.hardMaxOrderUsd;
    return this.hardMaxOrderUsd;
  }

  public getHardMaxOrderUsd(): number {
    return this.hardMaxOrderUsd;
  }

  public getConfig(): ProtectionRulesConfig {
    return structuredClone(this.config);
  }

  public updateConfig(patch: Partial<ProtectionRulesConfig>): ProtectionRulesConfig {
    const nextExposure = { ...this.config.exposureCap, ...(patch.exposureCap ?? {}) };
    nextExposure.maxSinglePositionUsd = Math.max(
      1,
      Math.min(this.hardMaxOrderUsd, nextExposure.maxSinglePositionUsd),
    );
    this.config = {
      stoplossGuard: { ...this.config.stoplossGuard, ...(patch.stoplossGuard ?? {}) },
      maxDrawdown: { ...this.config.maxDrawdown, ...(patch.maxDrawdown ?? {}) },
      cooldownPeriod: { ...this.config.cooldownPeriod, ...(patch.cooldownPeriod ?? {}) },
      exposureCap: nextExposure,
      toxicityShield: { ...this.config.toxicityShield, ...(patch.toxicityShield ?? {}) },
    };
    return this.getConfig();
  }

  public pruneExpiredLocks(now = Date.now()): void {
    this.locks = this.locks.filter((l) => l.expiresAt > now);
  }

  public getActiveLocks(now = Date.now()): ProtectionLock[] {
    this.pruneExpiredLocks(now);
    return this.locks.map((l) => ({ ...l }));
  }

  public addLock(lock: Omit<ProtectionLock, 'id'>): ProtectionLock {
    const existing = this.locks.find(
      (l) => l.rule === lock.rule && l.scope === lock.scope && l.expiresAt > Date.now(),
    );
    if (existing) {
      existing.expiresAt = Math.max(existing.expiresAt, lock.expiresAt);
      existing.reason = lock.reason;
      return existing;
    }
    const created: ProtectionLock = {
      ...lock,
      id: `lock-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    };
    this.locks.unshift(created);
    return created;
  }

  public unlock(target: string): number {
    const before = this.locks.length;
    if (target === '*' || target.toLowerCase() === 'all') {
      this.locks = [];
      return before;
    }
    this.locks = this.locks.filter(
      (l) =>
        l.id !== target &&
        l.scope !== target &&
        l.scopeLabel.toLowerCase() !== target.toLowerCase(),
    );
    return before - this.locks.length;
  }

  public onTradeClosed(
    executor: PositionExecutorRecord,
    engine: EngineRuntimeState,
    onLockTriggered?: (lock: ProtectionLock) => void,
  ): void {
    const now = Date.now();
    const pnl = executor.realizedPnlUsd ?? 0;
    if (pnl < 0) {
      this.consecutiveLosses += 1;
    } else {
      this.consecutiveLosses = 0;
    }

    // 1. CooldownPeriod per market
    if (this.config.cooldownPeriod.enabled && this.config.cooldownPeriod.cooldownSec > 0) {
      const lock = this.addLock({
        rule: 'CooldownPeriod',
        scope: executor.marketId,
        scopeLabel: executor.marketQuestion.slice(0, 34),
        reason: `Post-exit cooldown (${this.config.cooldownPeriod.cooldownSec}s) preventing whipsaw re-entry`,
        triggeredAt: now,
        expiresAt: now + this.config.cooldownPeriod.cooldownSec * 1000,
      });
      if (executor.closeReason?.includes('Stop Loss')) {
        onLockTriggered?.(lock);
      }
    }

    // 2. StoplossGuard
    if (
      this.config.stoplossGuard.enabled &&
      executor.closeReason &&
      (executor.closeReason.includes('Stop Loss') || executor.closeReason.includes('Trailing Stop')) &&
      pnl < 0
    ) {
      this.recentStopLosses.push({ ts: now, marketId: executor.marketId });
      const cutoff = now - this.config.stoplossGuard.lookbackSec * 1000;
      this.recentStopLosses = this.recentStopLosses.filter((e) => e.ts >= cutoff);

      const relevant = this.config.stoplossGuard.onlyPerMarket
        ? this.recentStopLosses.filter((e) => e.marketId === executor.marketId)
        : this.recentStopLosses;

      if (relevant.length >= this.config.stoplossGuard.tradeLimit) {
        const scope = this.config.stoplossGuard.onlyPerMarket ? executor.marketId : '*';
        const lock = this.addLock({
          rule: 'StoplossGuard',
          scope,
          scopeLabel: scope === '*' ? 'Global (All Markets)' : executor.marketQuestion.slice(0, 34),
          reason: `${relevant.length} stop-loss exits within ${this.config.stoplossGuard.lookbackSec}s window`,
          triggeredAt: now,
          expiresAt: now + this.config.stoplossGuard.stopDurationSec * 1000,
        });
        onLockTriggered?.(lock);
      }
    }

    // 3. MaxDrawdown global protection
    if (
      this.config.maxDrawdown.enabled &&
      engine.currentDrawdownPct >= this.config.maxDrawdown.maxDrawdownPct
    ) {
      const lock = this.addLock({
        rule: 'MaxDrawdown',
        scope: '*',
        scopeLabel: 'Global (All Markets)',
        reason: `Drawdown ${engine.currentDrawdownPct.toFixed(2)}% breached ${this.config.maxDrawdown.maxDrawdownPct}% limit`,
        triggeredAt: now,
        expiresAt: now + this.config.maxDrawdown.stopDurationSec * 1000,
      });
      onLockTriggered?.(lock);
    }
  }

  public calculateKellySize(
    netEdgePct: number,
    entryPrice: number,
    strategy: StrategyControllerConfig,
    availableCashUsd: number,
  ): { kellyFraction: number; requestedUsd: number; approvedUsd: number } {
    // Binary payoff odds b = (1 - p_entry) / p_entry
    const p = Math.max(0.05, Math.min(0.95, entryPrice));
    const winProb = Math.min(0.95, p + Math.max(0.005, netEdgePct));
    const b = (1 - p) / p;
    const rawKelly = Math.max(0, (b * winProb - (1 - winProb)) / Math.max(0.1, b));
    const scaledKelly = Math.min(0.25, rawKelly * strategy.kellyMultiplier);

    // Consecutive loss throttle (reduces stake smoothly on losing streak)
    const streakFactor = Math.max(0.35, 1 - this.consecutiveLosses * 0.18);
    const requestedUsd = Math.max(
      3,
      Math.min(
        this.hardMaxOrderUsd,
        Math.round(availableCashUsd * Math.max(0.015, scaledKelly) * streakFactor * 100) / 100,
      ),
    );
    const hardCap = Math.min(
      this.hardMaxOrderUsd,
      strategy.maxAllocationUsd,
      this.config.exposureCap.maxSinglePositionUsd,
      availableCashUsd * 0.45,
    );
    const approvedUsd = Math.max(0, Math.round(Math.min(requestedUsd, hardCap) * 100) / 100);

    return {
      kellyFraction: Math.round(scaledKelly * 10000) / 10000,
      requestedUsd,
      approvedUsd,
    };
  }

  /**
   * Evaluates every risk gate in deterministic order and returns full audit trail.
   */
  public evaluateGates(params: {
    engine: EngineRuntimeState;
    btc: AggregatedBtcState;
    market: PolymarketContract;
    strategy: StrategyControllerConfig;
    activeExecutors: PositionExecutorRecord[];
    netEdgePct: number;
    proposedUsd: number;
  }): { allowed: boolean; gates: GateEvaluation[]; blockReason: string } {
    const { engine, btc, market, strategy, activeExecutors, netEdgePct, proposedUsd } = params;
    const now = Date.now();
    this.pruneExpiredLocks(now);
    const gates: GateEvaluation[] = [];

    // Gate 1: Master Control Switch
    const masterOk = engine.armed && !engine.killSwitchEngaged && engine.mode === 'paper';
    gates.push({
      gateName: 'Master Control Switch',
      passed: masterOk,
      detail: masterOk
        ? 'Engine armed in Paper Live-Feed mode'
        : engine.killSwitchEngaged
          ? 'Emergency Kill Switch is engaged'
          : engine.mode === 'stop_entry'
            ? 'Stop-Entry drain mode active (/stopbuy)'
            : 'Engine disarmed (Standby)',
    });

    // Gate 2: Active Freqtrade Locks (Global or Market)
    const activeLock = this.locks.find((l) => l.scope === '*' || l.scope === market.id);
    gates.push({
      gateName: 'Freqtrade Protection Locks',
      passed: !activeLock,
      detail: activeLock
        ? `${activeLock.rule} active (${Math.ceil((activeLock.expiresAt - now) / 1000)}s left)`
        : 'No global or market locks active',
    });

    // Gate 3: Net Edge & Spread Threshold
    const edgeOk = netEdgePct >= strategy.minEdgePct;
    gates.push({
      gateName: 'Minimum Net Edge',
      passed: edgeOk,
      detail: `${(netEdgePct * 100).toFixed(2)}% net edge vs ${(strategy.minEdgePct * 100).toFixed(2)}% threshold`,
    });

    const spreadOk = market.spreadBps <= strategy.maxSpreadBps;
    gates.push({
      gateName: 'CLOB Spread Cap',
      passed: spreadOk,
      detail: `${market.spreadBps} bps spread vs ${strategy.maxSpreadBps} bps max`,
    });

    // Gate 4: VPIN-Lite Toxicity & Feed Divergence Shield
    if (this.config.toxicityShield.enabled) {
      const toxOk =
        market.toxicityScore <= this.config.toxicityShield.maxToxicityScore &&
        btc.feedSpreadBps <= this.config.toxicityShield.maxFeedDivergenceBps;
      gates.push({
        gateName: 'Toxicity & Feed Consensus Shield',
        passed: toxOk,
        detail: `Toxicity ${(market.toxicityScore * 100).toFixed(0)}% (max ${(this.config.toxicityShield.maxToxicityScore * 100).toFixed(0)}%) · Feed Δ ${btc.feedSpreadBps.toFixed(1)} bps`,
      });
    }

    // Gate 5: Exposure & Concurrency Cap
    const sameMarketControllerActive = activeExecutors.some(
      (e) => e.marketId === market.id && e.controllerId === strategy.id,
    );
    const exposureOk =
      !this.config.exposureCap.enabled ||
      (!sameMarketControllerActive &&
        activeExecutors.length < this.config.exposureCap.maxConcurrentPositions &&
        engine.totalExposureUsd + proposedUsd <= this.config.exposureCap.maxTotalExposureUsd &&
        proposedUsd >= 1 &&
        proposedUsd <= this.hardMaxOrderUsd + 0.01);
    gates.push({
      gateName: 'Exposure & Concurrency Cap',
      passed: exposureOk,
      detail: sameMarketControllerActive
        ? `Active executor already open for ${strategy.shortName} on this contract`
        : `$${Math.round(engine.totalExposureUsd + proposedUsd)} / $${this.config.exposureCap.maxTotalExposureUsd} exposure · ${activeExecutors.length}/${this.config.exposureCap.maxConcurrentPositions} slots`,
    });

    const firstFailed = gates.find((g) => !g.passed);
    return {
      allowed: !firstFailed,
      gates,
      blockReason: firstFailed ? `${firstFailed.gateName}: ${firstFailed.detail}` : '',
    };
  }
}
