import type {
  AggregatedBtcState,
  ExecutionQualityMetrics,
  OrderExecutionType,
  PendingMakerOrder,
  PolymarketContract,
  SmartOrderRouterConfig,
  StrategyControllerConfig,
  StrategyId,
  TripleBarrierConfig,
} from '../../shared/types.ts';

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

export interface RoutedFillResult {
  orderType: OrderExecutionType;
  controllerId: StrategyId;
  controllerName: string;
  marketId: string;
  marketQuestion: string;
  side: 'YES' | 'NO' | 'ARB_BOTH';
  fillPrice: number;
  expectedPrice: number;
  slippageBps: number;
  sizeUsd: number;
  netEdgePct: number;
  modelProb: number;
  executionLatencyUs: number;
  feeOrRebateUsd: number;
  tripleBarrier: TripleBarrierConfig;
  summary: string;
}

interface InternalPendingQuote {
  order: PendingMakerOrder;
  tripleBarrier: TripleBarrierConfig;
  summary: string;
  startPerfMs: number;
}

/**
 * Maker-First Post-Only Smart Order Router + Slippage & Latency Decay Attribution Engine.
 *
 * - Non-urgent signals enter as Post-Only passive maker quotes pegged 1 tick inside best bid/ask,
 *   earning modeled Polymarket maker rebates (+5 bps) instead of paying taker fees (-15 bps).
 * - Adverse Selection Cancel Guard automatically pulls resting quotes if BTC spot moves against
 *   the quote or if the quote ages past `postOnlyCancelMs` (default 550ms).
 * - High-urgency / Arbitrage / Pre-Resolution Gamma signals route immediately as IOC Taker.
 */
export class SmartOrderRouter {
  private config: SmartOrderRouterConfig = {
    makerFirstEnabled: true,
    postOnlyCancelMs: 650,
    urgencyEdgeThresholdPct: 0.032,
    makerRebateBps: 5,
    takerFeeBps: 15,
    adverseSpotMoveCancelBps: 5.5,
  };

  private pending: InternalPendingQuote[] = [];
  private recentQuotes: PendingMakerOrder[] = [];

  private totalOrdersRouted = 0;
  private makerOrdersSubmitted = 0;
  private makerOrdersFilled = 0;
  private makerCancelledAdverse = 0;
  private makerCancelledTimeout = 0;
  private takerOrdersFilled = 0;

  private slippageSamplesBps: number[] = [];
  private makerSlippageSamplesBps: number[] = [];
  private takerSlippageSamplesBps: number[] = [];
  private latencySamplesUs: number[] = [];
  private totalMakerRebatesUsd = 0;
  private totalTakerFeesUsd = 0;

  public getConfig(): SmartOrderRouterConfig {
    return { ...this.config };
  }

  public updateConfig(patch: Partial<SmartOrderRouterConfig>): SmartOrderRouterConfig {
    if (typeof patch.makerFirstEnabled === 'boolean') {
      this.config.makerFirstEnabled = patch.makerFirstEnabled;
    }
    if (typeof patch.postOnlyCancelMs === 'number') {
      this.config.postOnlyCancelMs = clamp(Math.round(patch.postOnlyCancelMs), 150, 5000);
    }
    if (typeof patch.urgencyEdgeThresholdPct === 'number') {
      this.config.urgencyEdgeThresholdPct = clamp(patch.urgencyEdgeThresholdPct, 0.008, 0.15);
    }
    if (typeof patch.makerRebateBps === 'number') {
      this.config.makerRebateBps = clamp(patch.makerRebateBps, 0, 25);
    }
    if (typeof patch.takerFeeBps === 'number') {
      this.config.takerFeeBps = clamp(patch.takerFeeBps, 0, 50);
    }
    if (typeof patch.adverseSpotMoveCancelBps === 'number') {
      this.config.adverseSpotMoveCancelBps = clamp(patch.adverseSpotMoveCancelBps, 1.5, 40);
    }
    return this.getConfig();
  }

  public getPendingAndRecentOrders(): PendingMakerOrder[] {
    return [
      ...this.pending.map((p) => ({ ...p.order })),
      ...this.recentQuotes.slice(0, 14).map((q) => ({ ...q })),
    ].slice(0, 20);
  }

  /**
   * Decides whether an approved signal routes immediately as IOC Taker or rests as a Post-Only Maker Quote.
   */
  public routeOrder(params: {
    now: number;
    startPerfMs: number;
    strategy: StrategyControllerConfig;
    controllerNameOverride?: string;
    market: PolymarketContract;
    btc: AggregatedBtcState;
    side: 'YES' | 'NO' | 'ARB_BOTH';
    takerEntryPrice: number;
    sizeUsd: number;
    netEdgePct: number;
    modelProb: number;
    tripleBarrier: TripleBarrierConfig;
    summary: string;
  }): { immediateFill: RoutedFillResult | null; queuedMaker: PendingMakerOrder | null } {
    const {
      now,
      startPerfMs,
      strategy,
      controllerNameOverride,
      market,
      btc,
      side,
      takerEntryPrice,
      sizeUsd,
      netEdgePct,
      modelProb,
      tripleBarrier,
      summary,
    } = params;

    this.totalOrdersRouted += 1;

    const isUrgent =
      !this.config.makerFirstEnabled ||
      side === 'ARB_BOTH' ||
      strategy.id === 'yes_no_parity_arb' ||
      strategy.id === 'pre_res_gamma_scalp' ||
      strategy.id === 'news_event_sniper' ||
      netEdgePct >= this.config.urgencyEdgeThresholdPct ||
      (market.windowSeconds <= 900 && market.secondsRemaining < 35);

    if (isUrgent) {
      // IOC Taker execution — fast guaranteed fill with modeled market impact slippage
      const expectedMid = side === 'YES' ? market.yesMid : side === 'NO' ? market.noMid : takerEntryPrice;
      const impactTick = side === 'ARB_BOTH' ? 0 : Math.min(0.004, (sizeUsd / Math.max(10_000, market.liquidityUsd)) * 0.08);
      const actualFill = clamp(Math.round((takerEntryPrice + impactTick) * 10000) / 10000, 0.02, 0.98);
      const slippageBps = Math.round(((actualFill - expectedMid) / Math.max(0.05, expectedMid)) * 10_000);
      const execUs = Math.max(25, Math.round((performance.now() - startPerfMs) * 1000));
      const feeUsd = -(Math.round(sizeUsd * (this.config.takerFeeBps / 10_000) * 100) / 100);

      this.takerOrdersFilled += 1;
      this.totalTakerFeesUsd = Math.round((this.totalTakerFeesUsd + Math.abs(feeUsd)) * 100) / 100;
      this.recordExecutionMetrics(slippageBps, execUs, 'TAKER_IOC');

      return {
        queuedMaker: null,
        immediateFill: {
          orderType: 'TAKER_IOC',
          controllerId: strategy.id,
          controllerName: controllerNameOverride ?? strategy.name,
          marketId: market.id,
          marketQuestion: market.question,
          side,
          fillPrice: actualFill,
          expectedPrice: expectedMid,
          slippageBps,
          sizeUsd,
          netEdgePct,
          modelProb,
          executionLatencyUs: execUs,
          feeOrRebateUsd: feeUsd,
          tripleBarrier,
          summary,
        },
      };
    }

    // Maker-First Post-Only Quote: peg 1 tick inside best ask (improving bid without crossing spread)
    const bestBid = side === 'YES' ? market.yesBid : market.noBid;
    const bestAsk = side === 'YES' ? market.yesAsk : market.noAsk;
    const expectedMid = side === 'YES' ? market.yesMid : market.noMid;
    const postOnlyPrice = clamp(
      Math.round(Math.min(bestAsk - 0.001, bestBid + 0.002) * 10000) / 10000,
      0.02,
      0.98,
    );

    const order: PendingMakerOrder = {
      id: `mk-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      controllerId: strategy.id,
      controllerName: controllerNameOverride ?? strategy.name,
      marketId: market.id,
      marketQuestion: market.question,
      side,
      limitPrice: postOnlyPrice,
      expectedMid,
      sizeUsd,
      netEdgePct,
      modelProb,
      placedAt: now,
      expiresAt: now + this.config.postOnlyCancelMs,
      btcAnchorPrice: btc.medianPrice,
      status: 'RESTING',
    };

    this.makerOrdersSubmitted += 1;
    this.pending.push({
      order,
      tripleBarrier,
      summary,
      startPerfMs,
    });
    if (this.pending.length > 24) {
      const dropped = this.pending.shift();
      if (dropped) {
        dropped.order.status = 'CANCELLED_TIMEOUT';
        this.pushRecent(dropped.order);
      }
    }

    return { immediateFill: null, queuedMaker: { ...order } };
  }

  /**
   * HOT LOOP (<5µs): Evaluates resting Post-Only Maker quotes for passive fills,
   * adverse-selection auto-cancels, or millisecond TTL expiry.
   */
  public onHotTick(params: {
    now: number;
    btc: AggregatedBtcState;
    markets: PolymarketContract[];
  }): RoutedFillResult[] {
    const { now, btc, markets } = params;
    if (this.pending.length === 0) return [];

    const fills: RoutedFillResult[] = [];
    for (let i = this.pending.length - 1; i >= 0; i -= 1) {
      const item = this.pending[i];
      const o = item.order;
      const market = markets.find((m) => m.id === o.marketId);
      if (!market) {
        this.pending.splice(i, 1);
        continue;
      }

      // 1. Adverse Selection Cancel Guard: pull quote if BTC spot moves sharply against our side
      const spotMoveBps =
        o.btcAnchorPrice > 0
          ? ((btc.medianPrice - o.btcAnchorPrice) / o.btcAnchorPrice) * 10_000
          : 0;
      const adverseMove =
        o.side === 'YES'
          ? spotMoveBps < -this.config.adverseSpotMoveCancelBps
          : spotMoveBps > this.config.adverseSpotMoveCancelBps;

      if (adverseMove || market.toxicityScore > 0.82) {
        o.status = 'CANCELLED_ADVERSE';
        this.makerCancelledAdverse += 1;
        this.pushRecent(o);
        this.pending.splice(i, 1);
        continue;
      }

      // 2. Passive Maker Fill Check: market ask touches our quote OR tight spread passive queue fill
      const currentAsk = o.side === 'YES' ? market.yesAsk : market.noAsk;
      const currentBid = o.side === 'YES' ? market.yesBid : market.noBid;
      const ageMs = now - o.placedAt;
      const touched = currentAsk <= o.limitPrice + 0.002;
      const queueFilled =
        ageMs >= 160 &&
        currentBid <= o.limitPrice &&
        (o.side === 'YES' ? market.ofiScore < 0.35 : market.ofiScore > -0.35);

      if (touched || queueFilled) {
        o.status = 'FILLED';
        this.makerOrdersFilled += 1;
        const slippageBps = Math.round(
          ((o.limitPrice - o.expectedMid) / Math.max(0.05, o.expectedMid)) * 10_000,
        );
        const execUs = Math.max(35, Math.round((performance.now() - item.startPerfMs) * 1000));
        const rebateUsd = Math.round(o.sizeUsd * (this.config.makerRebateBps / 10_000) * 100) / 100;
        this.totalMakerRebatesUsd = Math.round((this.totalMakerRebatesUsd + rebateUsd) * 100) / 100;
        this.recordExecutionMetrics(slippageBps, execUs, 'MAKER_POST_ONLY');
        this.pushRecent(o);
        this.pending.splice(i, 1);

        fills.push({
          orderType: 'MAKER_POST_ONLY',
          controllerId: o.controllerId,
          controllerName: o.controllerName,
          marketId: o.marketId,
          marketQuestion: o.marketQuestion,
          side: o.side,
          fillPrice: o.limitPrice,
          expectedPrice: o.expectedMid,
          slippageBps,
          sizeUsd: o.sizeUsd,
          netEdgePct: o.netEdgePct,
          modelProb: o.modelProb,
          executionLatencyUs: execUs,
          feeOrRebateUsd: rebateUsd,
          tripleBarrier: item.tripleBarrier,
          summary: `[Post-Only Maker Fill +${this.config.makerRebateBps}bps rebate] ${item.summary}`,
        });
        continue;
      }

      // 3. TTL Timeout Cancel
      if (now >= o.expiresAt) {
        o.status = 'CANCELLED_TIMEOUT';
        this.makerCancelledTimeout += 1;
        this.pushRecent(o);
        this.pending.splice(i, 1);
      }
    }

    return fills;
  }

  public cancelAllPending(): number {
    const n = this.pending.length;
    for (const item of this.pending) {
      item.order.status = 'CANCELLED_TIMEOUT';
      this.pushRecent(item.order);
    }
    this.pending = [];
    return n;
  }

  private pushRecent(order: PendingMakerOrder): void {
    this.recentQuotes.unshift({ ...order });
    if (this.recentQuotes.length > 30) this.recentQuotes.pop();
  }

  private recordExecutionMetrics(
    slippageBps: number,
    latencyUs: number,
    type: OrderExecutionType,
  ): void {
    this.slippageSamplesBps.push(slippageBps);
    if (this.slippageSamplesBps.length > 150) this.slippageSamplesBps.shift();

    const target = type === 'MAKER_POST_ONLY' ? this.makerSlippageSamplesBps : this.takerSlippageSamplesBps;
    target.push(slippageBps);
    if (target.length > 100) target.shift();

    this.latencySamplesUs.push(latencyUs);
    if (this.latencySamplesUs.length > 150) this.latencySamplesUs.shift();
  }

  private avg(arr: number[]): number {
    if (arr.length === 0) return 0;
    return Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10;
  }

  public getQualityMetrics(l2Stats: {
    updatesPerSec: number;
    subscribedAssets: number;
  }): ExecutionQualityMetrics {
    const makerTotal =
      this.makerOrdersFilled + this.makerCancelledAdverse + this.makerCancelledTimeout;
    const makerFillRatePct =
      makerTotal > 0 ? Math.round((this.makerOrdersFilled / makerTotal) * 1000) / 10 : 0;

    // Estimated fee saved = maker rebates earned + taker fees avoided on maker fills
    const avgMakerSize =
      this.makerOrdersFilled > 0
        ? (this.totalMakerRebatesUsd / Math.max(0.0001, this.config.makerRebateBps / 10_000)) /
          this.makerOrdersFilled
        : 0;
    const avoidedTakerFees =
      this.makerOrdersFilled * avgMakerSize * (this.config.takerFeeBps / 10_000);

    return {
      totalOrdersRouted: this.totalOrdersRouted,
      makerOrdersSubmitted: this.makerOrdersSubmitted,
      makerOrdersFilled: this.makerOrdersFilled,
      makerCancelledAdverse: this.makerCancelledAdverse,
      makerCancelledTimeout: this.makerCancelledTimeout,
      takerOrdersFilled: this.takerOrdersFilled,
      makerFillRatePct,
      avgSlippageBps: this.avg(this.slippageSamplesBps),
      avgMakerSlippageBps: this.avg(this.makerSlippageSamplesBps),
      avgTakerSlippageBps: this.avg(this.takerSlippageSamplesBps),
      avgExecutionLatencyUs: Math.round(this.avg(this.latencySamplesUs)),
      totalMakerRebatesUsd: this.totalMakerRebatesUsd,
      totalTakerFeesUsd: this.totalTakerFeesUsd,
      netFeeSavingsUsd: Math.round((this.totalMakerRebatesUsd + avoidedTakerFees) * 100) / 100,
      l2WsUpdatesPerSec: l2Stats.updatesPerSec,
      l2WsSubscribedAssets: l2Stats.subscribedAssets,
    };
  }
}
