import type {
  AggregatedBtcState,
  ApexFactorScore,
  ApexRegime,
  ApexSignalState,
  PerpAccountSummary,
  PerpDeskConfig,
  PerpMarketSnapshot,
  PerpPositionRecord,
  PerpSymbol,
  PolymarketContract,
  PositionExecutorRecord,
} from '../../shared/types.ts';

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return (min + max) / 2;
  return Math.max(min, Math.min(max, v));
}

/**
 * Evaluates our flagship 6-Factor Institutional Crypto Scalping Model ("Apex Quant Engine"):
 *  1. Perp-Spot Lead-Lag Basis (22%)
 *  2. Live Taker CVD Flow Momentum (24%)
 *  3. Liquidation Cascade Impulse / Exhaustion (16%)
 *  4. Order Book Imbalance + Spot Acceleration (16%)
 *  5. Volatility Regime & Multi-Indicator Confluence (12%)
 *  6. Perpetual Funding Extremes Contrarian Tilt (10%)
 */
export function computeApexSignal(params: {
  btc: AggregatedBtcState;
  btcPerp: PerpMarketSnapshot;
  btc5m?: PolymarketContract;
}): ApexSignalState {
  const { btc, btcPerp, btc5m } = params;
  const now = Date.now();
  const ind = btc.indicators;

  // Factor 1: Perp-Spot Lead-Lag Basis (positive basis + upward velocity = institutional bid lead)
  const basisScore = clamp(btcPerp.basisBps * 9.5 + btc.velocityPerSec * 1.6, -100, 100);

  // Factor 2: Aggressive Taker CVD Momentum (10s fast delta + 30s sustained flow)
  const cvdNorm10 = clamp(btcPerp.cvd10sUsd / 90_000, -1, 1);
  const cvdNorm30 = clamp(btcPerp.cvd30sUsd / 240_000, -1, 1);
  const ratioTilt = (btcPerp.takerBuyRatio - 0.5) * 2;
  const cvdScore = clamp((cvdNorm10 * 0.52 + cvdNorm30 * 0.28 + ratioTilt * 0.2) * 100, -100, 100);

  // Factor 3: Liquidation Cascade Detector (short liqs fuel squeeze UP; long liqs flush DOWN)
  const netLiq = btcPerp.liqShortUsd30s - btcPerp.liqLongUsd30s;
  const liqTotal = btcPerp.liqShortUsd30s + btcPerp.liqLongUsd30s;
  let liqScore = clamp((netLiq / 220_000) * 100, -100, 100);
  // If cascade already exhausted (> $400k) and 10s CVD flipped sharply against it, mean-revert fade!
  const cascadeExhausted =
    liqTotal > 320_000 && Math.sign(btcPerp.cvd10sUsd) !== 0 && Math.sign(btcPerp.cvd10sUsd) !== Math.sign(netLiq);
  if (cascadeExhausted) {
    liqScore = -liqScore * 0.85;
  }

  // Factor 4: Microstructure OFI + Spot 2nd-Derivative Acceleration
  const ofi = btc5m && Number.isFinite(btc5m.ofiScore) ? btc5m.ofiScore : 0;
  const accelNorm = clamp(btc.acceleration / 12, -1, 1);
  const microScore = clamp((ofi * 0.62 + accelNorm * 0.38) * 100, -100, 100);

  // Factor 5: Volatility Regime + MACD/Supertrend/RSI Confluence
  const trendDir =
    (ind.supertrendDir > 0 ? 35 : -35) +
    clamp(ind.macdHist * 22, -35, 35) +
    clamp((ind.rsi14 - 50) * 1.1, -30, 30);
  const volRegimeMult = ind.bbWidthBps < 3.2 ? 0.55 : ind.bbWidthBps > 16 ? 1.15 : 1.0;
  const regimeScore = clamp(trendDir * volRegimeMult, -100, 100);

  // Factor 6: Funding Rate Contrarian Tilt (crowded longs > 28% APR bias short; deeply negative biases long)
  const fundingDeviation = btcPerp.fundingAprPct - 10.95; // Neutral baseline ~10.95% APR (0.01% / 8h)
  const fundingScore = clamp(-fundingDeviation * 2.4, -100, 100);

  const factors: ApexFactorScore[] = [
    {
      id: 'perp_basis',
      label: 'Perp-Spot Lead Basis',
      score: Math.round(basisScore),
      weight: 0.22,
      reading: `${btcPerp.basisBps >= 0 ? '+' : ''}${btcPerp.basisBps.toFixed(2)} bps`,
    },
    {
      id: 'taker_cvd',
      label: 'Taker CVD Flow (10s/30s)',
      score: Math.round(cvdScore),
      weight: 0.24,
      reading: `${btcPerp.cvd10sUsd >= 0 ? '+' : '-'}$${Math.round(Math.abs(btcPerp.cvd10sUsd) / 1000)}k (${(btcPerp.takerBuyRatio * 100).toFixed(0)}% buy)`,
    },
    {
      id: 'liq_cascade',
      label: 'Liquidation Cascade',
      score: Math.round(liqScore),
      weight: 0.16,
      reading:
        liqTotal > 0
          ? `${cascadeExhausted ? 'Exhaustion ' : ''}S:$${Math.round(btcPerp.liqShortUsd30s / 1000)}k / L:$${Math.round(btcPerp.liqLongUsd30s / 1000)}k`
          : 'Quiet tape',
    },
    {
      id: 'ofi_accel',
      label: 'OFI & Velocity Accel',
      score: Math.round(microScore),
      weight: 0.16,
      reading: `OFI ${ofi >= 0 ? '+' : ''}${(ofi * 100).toFixed(0)}% · Acc ${btc.acceleration >= 0 ? '+' : ''}${btc.acceleration.toFixed(1)}`,
    },
    {
      id: 'vol_confluence',
      label: 'Vol Regime & Trend',
      score: Math.round(regimeScore),
      weight: 0.12,
      reading: `BBW ${ind.bbWidthBps.toFixed(1)} bps · RSI ${ind.rsi14.toFixed(0)} · ST ${ind.supertrendDir > 0 ? 'UP' : 'DN'}`,
    },
    {
      id: 'funding_tilt',
      label: 'Funding Crowding Tilt',
      score: Math.round(fundingScore),
      weight: 0.1,
      reading: `${btcPerp.fundingAprPct >= 0 ? '+' : ''}${btcPerp.fundingAprPct.toFixed(1)}% APR`,
    },
  ];

  const composite = clamp(
    factors.reduce((acc, f) => acc + f.score * f.weight, 0),
    -100,
    100,
  );

  // Determine microstructure regime
  let regime: ApexRegime = 'TREND_EXPANSION';
  if (liqTotal >= 120_000) {
    regime = cascadeExhausted ? 'MEAN_REVERT' : 'LIQ_CASCADE';
  } else if (ind.bbWidthBps < 3.4 && Math.abs(composite) < 26) {
    regime = 'CHOP_SKIP';
  } else if (ind.bbWidthBps < 7.5 && Math.abs(composite) >= 28) {
    regime = 'SQUEEZE_BREAKOUT';
  } else if ((ind.rsi14 > 74 || ind.rsi14 < 26) && Math.sign(composite) !== Math.sign(ind.rsi14 - 50)) {
    regime = 'MEAN_REVERT';
  }

  const absScore = Math.abs(composite);
  const bias: 'LONG' | 'SHORT' | 'NEUTRAL' =
    composite >= 22 ? 'LONG' : composite <= -22 ? 'SHORT' : 'NEUTRAL';
  const actionable = regime !== 'CHOP_SKIP' && absScore >= 26;
  const confidencePct = Math.round(clamp(absScore * 1.25, 8, 97));
  const suggestedLeverage = Math.round(
    clamp(
      regime === 'LIQ_CASCADE' ? 5 : absScore > 58 ? 10 : absScore > 40 ? 7 : 4,
      2,
      15,
    ),
  );
  const expectedMoveBps = Math.round(clamp(absScore * 0.42 + ind.natrPct * 60, 4, 85) * 10) / 10;

  const summary =
    bias === 'NEUTRAL' || !actionable
      ? `Regime ${regime} · Composite ${composite >= 0 ? '+' : ''}${composite.toFixed(0)} below entry conviction — protecting capital from chop.`
      : `Apex ${bias} (${regime}) · Score ${composite >= 0 ? '+' : ''}${composite.toFixed(0)}/100 · Basis ${btcPerp.basisBps >= 0 ? '+' : ''}${btcPerp.basisBps.toFixed(1)} bps, 10s CVD ${btcPerp.cvd10sUsd >= 0 ? '+' : '-'}$${Math.round(Math.abs(btcPerp.cvd10sUsd) / 1000)}k, target +${expectedMoveBps} bps.`;

  return {
    compositeScore: Math.round(composite * 10) / 10,
    confidencePct,
    regime,
    bias,
    actionable,
    suggestedLeverage,
    expectedMoveBps,
    summary,
    factors,
    updatedAt: now,
  };
}

/**
 * Perpetual Futures Execution & Polymarket Delta-Hedge Manager.
 * Runs isolated-margin leveraged perpetual scalps (BTC-PERP, ETH-PERP, SOL-PERP)
 * with live mark-to-market ROE, liquidation price, funding accrual, TripleBarrier TP/SL/Trailing,
 * and automatic Polymarket binary delta hedging.
 */
export class PerpExecutionEngine {
  private positions: PerpPositionRecord[] = [];
  private closedPositions: PerpPositionRecord[] = [];
  private realizedPnlUsd = 0;
  private totalFundingNetUsd = 0;
  private lastAutoEntryTs = 0;
  private lastHedgeCheckTs = 0;
  private lastLeadLagTs = 0;
  private lastFundingCarryTs = 0;
  private hardMaxOrderUsd = 10;

  private config: PerpDeskConfig = {
    autoScalpEnabled: true,
    autoDeltaHedgeEnabled: true,
    defaultLeverage: 8,
    maxPerpNotionalUsd: 18_000,
    defaultMarginUsd: 5,
    takeProfitRoePct: 0.085,
    stopLossRoePct: 0.042,
    trailingActivationRoePct: 0.036,
    trailingDeltaPct: 0.0022,
    hedgeRatio: 0.55,
  };

  public setHardMaxOrderUsd(usd: number): number {
    this.hardMaxOrderUsd = Math.round(Math.max(1, Math.min(500, usd)) * 100) / 100;
    this.config.defaultMarginUsd = Math.min(this.config.defaultMarginUsd, this.hardMaxOrderUsd);
    return this.hardMaxOrderUsd;
  }

  public getConfig(): PerpDeskConfig {
    return { ...this.config };
  }

  public updateConfig(patch: Partial<PerpDeskConfig>): PerpDeskConfig {
    if (typeof patch.autoScalpEnabled === 'boolean') this.config.autoScalpEnabled = patch.autoScalpEnabled;
    if (typeof patch.autoDeltaHedgeEnabled === 'boolean') this.config.autoDeltaHedgeEnabled = patch.autoDeltaHedgeEnabled;
    if (typeof patch.defaultLeverage === 'number') this.config.defaultLeverage = clamp(Math.round(patch.defaultLeverage), 1, 25);
    if (typeof patch.maxPerpNotionalUsd === 'number') this.config.maxPerpNotionalUsd = clamp(patch.maxPerpNotionalUsd, 10, 200_000);
    if (typeof patch.defaultMarginUsd === 'number') this.config.defaultMarginUsd = clamp(patch.defaultMarginUsd, 1, this.hardMaxOrderUsd);
    if (typeof patch.takeProfitRoePct === 'number') this.config.takeProfitRoePct = clamp(patch.takeProfitRoePct, 0.01, 1.5);
    if (typeof patch.stopLossRoePct === 'number') this.config.stopLossRoePct = clamp(patch.stopLossRoePct, 0.01, 0.8);
    if (typeof patch.trailingActivationRoePct === 'number') this.config.trailingActivationRoePct = clamp(patch.trailingActivationRoePct, 0.005, 0.8);
    if (typeof patch.trailingDeltaPct === 'number') this.config.trailingDeltaPct = clamp(patch.trailingDeltaPct, 0.0005, 0.05);
    if (typeof patch.hedgeRatio === 'number') this.config.hedgeRatio = clamp(patch.hedgeRatio, 0, 1);
    return this.getConfig();
  }

  public getOpenPositions(): PerpPositionRecord[] {
    return this.positions.map((p) => ({ ...p }));
  }

  public getClosedPositions(): PerpPositionRecord[] {
    return this.closedPositions.slice(0, 40).map((p) => ({ ...p }));
  }

  public openPosition(params: {
    symbol: PerpSymbol;
    side: 'LONG' | 'SHORT';
    leverage?: number;
    marginUsd?: number;
    market: PerpMarketSnapshot;
    source: 'APEX_AUTO' | 'POLY_HEDGE' | 'MANUAL_OPERATOR';
    rationale: string;
    linkedMarketId?: string;
    tpRoePct?: number;
    slRoePct?: number;
  }): PerpPositionRecord | null {
    const { symbol, side, market, source, rationale, linkedMarketId } = params;
    if (!Number.isFinite(market.markPrice) || market.markPrice <= 0) return null;

    const lev = clamp(Math.round(params.leverage ?? this.config.defaultLeverage), 1, 25);
    // Enforce configurable max order notional cap (default $10, adjustable via Telegram /maxorder)
    const maxNotional = this.hardMaxOrderUsd;
    let marginUsdRaw = Math.round(params.marginUsd ?? this.config.defaultMarginUsd);
    if (marginUsdRaw * lev > maxNotional) {
      marginUsdRaw = Math.max(1, Math.floor(maxNotional / lev));
    }
    const marginUsd = Math.min(clamp(marginUsdRaw, 1, maxNotional), Math.max(1, Math.floor(maxNotional / lev)));
    const notionalUsd = Math.min(maxNotional, Math.round(marginUsd * lev * 100) / 100);

    const currentNotional = this.positions.reduce((s, p) => s + p.notionalUsd, 0);
    if (currentNotional + notionalUsd > this.config.maxPerpNotionalUsd && source !== 'MANUAL_OPERATOR') {
      return null;
    }

    const entry = market.markPrice;
    const qty = Math.round((notionalUsd / entry) * 10000) / 10000;
    const mmr = 0.005; // 0.5% maintenance margin
    const liqDistPct = Math.max(0.015, (1 / lev) - mmr);
    const liquidationPrice =
      side === 'LONG'
        ? Math.round(entry * (1 - liqDistPct) * 100) / 100
        : Math.round(entry * (1 + liqDistPct) * 100) / 100;

    const tpMovePct = (params.tpRoePct ?? this.config.takeProfitRoePct) / lev;
    const slMovePct = (params.slRoePct ?? this.config.stopLossRoePct) / lev;
    const takeProfitPrice =
      side === 'LONG'
        ? Math.round(entry * (1 + tpMovePct) * 100) / 100
        : Math.round(entry * (1 - tpMovePct) * 100) / 100;
    const stopLossPrice =
      side === 'LONG'
        ? Math.round(entry * (1 - slMovePct) * 100) / 100
        : Math.round(entry * (1 + slMovePct) * 100) / 100;

    const now = Date.now();
    const pos: PerpPositionRecord = {
      id: `perp-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      symbol,
      side,
      source,
      linkedMarketId,
      leverage: lev,
      marginUsd,
      notionalUsd,
      qty,
      entryPrice: entry,
      markPrice: entry,
      liquidationPrice,
      takeProfitPrice,
      stopLossPrice,
      trailingStopPrice: null,
      peakPrice: entry,
      unrealizedPnlUsd: 0,
      unrealizedRoePct: 0,
      fundingPaidUsd: 0,
      realizedPnlUsd: null,
      status: 'OPEN',
      openedAt: now,
      closedAt: null,
      closeReason: null,
      rationale,
    };

    this.positions.unshift(pos);
    return { ...pos };
  }

  public closePosition(id: string, reason: string, overrideMark?: number): PerpPositionRecord | null {
    const idx = this.positions.findIndex((p) => p.id === id);
    if (idx === -1) return null;
    const [pos] = this.positions.splice(idx, 1);
    const exitPrice = overrideMark ?? pos.markPrice;
    const dir = pos.side === 'LONG' ? 1 : -1;
    const rawPnl = dir * (exitPrice - pos.entryPrice) * pos.qty;
    const takerFee = pos.notionalUsd * 0.0004; // 4 bps VIP perp taker fee
    const realized = Math.round((rawPnl - takerFee + pos.fundingPaidUsd) * 100) / 100;

    pos.markPrice = exitPrice;
    pos.status = 'CLOSED';
    pos.closedAt = Date.now();
    pos.closeReason = reason;
    pos.realizedPnlUsd = realized;
    pos.unrealizedPnlUsd = 0;

    this.realizedPnlUsd = Math.round((this.realizedPnlUsd + realized) * 100) / 100;
    this.closedPositions.unshift(pos);
    if (this.closedPositions.length > 80) this.closedPositions.pop();
    return { ...pos };
  }

  public flattenAll(reason = 'Perp Flatten All'): number {
    const ids = this.positions.map((p) => p.id);
    for (const id of ids) {
      this.closePosition(id, reason);
    }
    return ids.length;
  }

  /**
   * Called on every engine hot tick to:
   *  1. Mark-to-market all leveraged perp positions, accrue funding, evaluate TP/SL/Trailing/Liq.
   *  2. Execute Apex Auto-Scalp perpetual entries when armed & enabled.
   *  3. Maintain Polymarket-to-Perp Delta Hedge if active Polymarket BTC exposure crosses threshold.
   */
  public onTick(params: {
    now: number;
    armed: boolean;
    allowNewEntries: boolean;
    apexEnabled: boolean;
    hedgeStrategyEnabled: boolean;
    leadLagEnabled?: boolean;
    fundingCarryEnabled?: boolean;
    apex: ApexSignalState;
    perpMarkets: PerpMarketSnapshot[];
    activePolymarketExecutors: PositionExecutorRecord[];
    onAlert?: (kind: 'entry' | 'exit', message: string) => void;
    onPositionOpened?: (pos: PerpPositionRecord) => void;
    onPositionClosed?: (pos: PerpPositionRecord) => void;
  }): void {
    const {
      now,
      armed,
      allowNewEntries,
      apexEnabled,
      hedgeStrategyEnabled,
      leadLagEnabled = false,
      fundingCarryEnabled = false,
      apex,
      perpMarkets,
      activePolymarketExecutors,
      onAlert,
      onPositionOpened,
      onPositionClosed,
    } = params;

    const marketBySym = new Map<PerpSymbol, PerpMarketSnapshot>();
    for (const m of perpMarkets) marketBySym.set(m.symbol, m);

    const toClose: Array<{
      id: string;
      reason: string;
      mark: number;
      switchSide?: boolean;
    }> = [];

    for (const pos of this.positions) {
      const m = marketBySym.get(pos.symbol);
      if (!m || !Number.isFinite(m.markPrice) || m.markPrice <= 0) continue;

      pos.markPrice = m.markPrice;
      const dir = pos.side === 'LONG' ? 1 : -1;
      const rawPnl = dir * (pos.markPrice - pos.entryPrice) * pos.qty;
      const roe = rawPnl / Math.max(1, pos.marginUsd);

      // Continuous pro-rata funding accrual (8h = 28,800s; ~0.4s tick slice)
      const fundingSlice =
        -dir * pos.notionalUsd * (m.fundingRatePct / 100) * (0.45 / 28_800);
      pos.fundingPaidUsd = Math.round((pos.fundingPaidUsd + fundingSlice) * 10000) / 10000;
      this.totalFundingNetUsd = Math.round((this.totalFundingNetUsd + fundingSlice) * 10000) / 10000;

      pos.unrealizedPnlUsd = Math.round((rawPnl + pos.fundingPaidUsd) * 100) / 100;
      pos.unrealizedRoePct = Math.round(roe * 10000) / 100; // e.g. 4.25 (%)

      // Peak tracking for trailing stop
      if (pos.side === 'LONG' && pos.markPrice > pos.peakPrice) {
        pos.peakPrice = pos.markPrice;
      } else if (pos.side === 'SHORT' && pos.markPrice < pos.peakPrice) {
        pos.peakPrice = pos.markPrice;
      }

      // Activate trailing stop once ROE exceeds threshold
      if (roe >= this.config.trailingActivationRoePct) {
        pos.status = 'TRAILING';
        const trail =
          pos.side === 'LONG'
            ? Math.round(pos.peakPrice * (1 - this.config.trailingDeltaPct) * 100) / 100
            : Math.round(pos.peakPrice * (1 + this.config.trailingDeltaPct) * 100) / 100;
        pos.trailingStopPrice =
          pos.trailingStopPrice === null
            ? trail
            : pos.side === 'LONG'
              ? Math.max(pos.trailingStopPrice, trail)
              : Math.min(pos.trailingStopPrice, trail);
      }

      // Evaluate Hard -$5 Loss Switch, Liquidation, Take Profit, Trailing Stop, Stop Loss, and 5m Scalp Time Limit
      const ageSec = (now - pos.openedAt) / 1000;
      const hitHardLossSwitch = pos.unrealizedPnlUsd <= -5;
      const hitLiq =
        pos.side === 'LONG'
          ? pos.markPrice <= pos.liquidationPrice
          : pos.markPrice >= pos.liquidationPrice;
      const hitTp =
        pos.side === 'LONG'
          ? pos.markPrice >= pos.takeProfitPrice
          : pos.markPrice <= pos.takeProfitPrice;
      const hitSl =
        pos.side === 'LONG'
          ? pos.markPrice <= pos.stopLossPrice
          : pos.markPrice >= pos.stopLossPrice;
      const hitTrail =
        pos.trailingStopPrice !== null &&
        (pos.side === 'LONG'
          ? pos.markPrice <= pos.trailingStopPrice
          : pos.markPrice >= pos.trailingStopPrice);

      if (hitHardLossSwitch) {
        toClose.push({
          id: pos.id,
          reason: `Hard -$5 Loss Stop & Switch (${pos.unrealizedPnlUsd.toFixed(2)})`,
          mark: pos.markPrice,
          switchSide: true,
        });
      } else if (hitLiq) {
        toClose.push({ id: pos.id, reason: 'Isolated Margin Liquidation', mark: pos.markPrice });
      } else if (hitTp) {
        toClose.push({
          id: pos.id,
          reason: `Perp Take Profit (+${pos.unrealizedRoePct.toFixed(1)}% ROE)`,
          mark: pos.markPrice,
        });
      } else if (hitTrail) {
        toClose.push({
          id: pos.id,
          reason: `Perp Trailing Stop ($${pos.trailingStopPrice?.toFixed(2)})`,
          mark: pos.markPrice,
        });
      } else if (hitSl) {
        toClose.push({
          id: pos.id,
          reason: `Perp Stop Loss (${pos.unrealizedRoePct.toFixed(1)}% ROE)`,
          mark: pos.markPrice,
        });
      } else if (pos.source === 'APEX_AUTO' && ageSec >= 240) {
        toClose.push({ id: pos.id, reason: 'Apex Perp Time Barrier (240s)', mark: pos.markPrice });
      }
    }

    for (const item of toClose) {
      const closed = this.closePosition(item.id, item.reason, item.mark);
      if (closed) {
        onPositionClosed?.(closed);
        if (onAlert) {
          onAlert(
            'exit',
            `CLOSED PERP ${closed.side} ${closed.symbol} (${closed.leverage}x)\nP&L: ${(closed.realizedPnlUsd ?? 0) >= 0 ? '+' : ''}$${(closed.realizedPnlUsd ?? 0).toFixed(2)}\nReason: ${item.reason}`,
          );
        }
        if (item.switchSide && armed) {
          const market = marketBySym.get(closed.symbol);
          if (market) {
            const oppSide: 'LONG' | 'SHORT' = closed.side === 'LONG' ? 'SHORT' : 'LONG';
            const flipped = this.openPosition({
              symbol: closed.symbol,
              side: oppSide,
              leverage: closed.leverage,
              marginUsd: closed.marginUsd,
              market,
              source: closed.source,
              linkedMarketId: closed.linkedMarketId,
              rationale: `Auto side-switch ${closed.side}->${oppSide} after -$5 hard loss stop on ${closed.symbol}.`,
            });
            if (flipped) {
              onPositionOpened?.(flipped);
              onAlert?.(
                'entry',
                `SWITCHED PERP ${closed.side} -> ${flipped.side} ${flipped.symbol} (${flipped.leverage}x)\nEntry: $${flipped.entryPrice.toFixed(2)} · Notional: $${flipped.notionalUsd}`,
              );
            }
          }
        }
      }
    }

    if (!armed || !allowNewEntries) return;

    const btcPerp = marketBySym.get('BTC-PERP');
    if (!btcPerp) return;

    // 2. Apex Auto-Scalp Perpetual Entry (high-conviction >= 32 composite score, cooldown 24s)
    const openAutoBtc = this.positions.filter((p) => p.source === 'APEX_AUTO').length;
    if (
      this.config.autoScalpEnabled &&
      apexEnabled &&
      apex.actionable &&
      Math.abs(apex.compositeScore) >= 30 &&
      openAutoBtc < 2 &&
      now - this.lastAutoEntryTs > 24_000
    ) {
      this.lastAutoEntryTs = now;
      const side: 'LONG' | 'SHORT' = apex.bias === 'LONG' ? 'LONG' : 'SHORT';
      const lev = Math.min(this.config.defaultLeverage, apex.suggestedLeverage);
      const opened = this.openPosition({
        symbol: 'BTC-PERP',
        side,
        leverage: lev,
        marginUsd: this.config.defaultMarginUsd,
        market: btcPerp,
        source: 'APEX_AUTO',
        rationale: apex.summary,
      });
      if (opened) {
        onPositionOpened?.(opened);
        if (onAlert) {
          onAlert(
            'entry',
            `OPENED PERP ${opened.side} ${opened.symbol} ${opened.leverage}x\nEntry: $${opened.entryPrice.toFixed(2)} · Notional: $${opened.notionalUsd}\nTP: $${opened.takeProfitPrice.toFixed(2)} · SL: $${opened.stopLossPrice.toFixed(2)}\nSignal: ${apex.regime} (${apex.compositeScore >= 0 ? '+' : ''}${apex.compositeScore}/100)`,
          );
        }
      }
    }

    // 3. Polymarket-to-Perp Automatic Delta Hedge (offsets unhedged Polymarket BTC directional delta)
    if (
      this.config.autoDeltaHedgeEnabled &&
      hedgeStrategyEnabled &&
      this.config.hedgeRatio > 0.05 &&
      now - this.lastHedgeCheckTs > 28_000
    ) {
      const polyDelta = this.computePolymarketBtcDelta(activePolymarketExecutors);
      const existingHedges = this.positions.filter((p) => p.source === 'POLY_HEDGE');
      const existingHedgeDelta = existingHedges.reduce(
        (s, p) => s + (p.side === 'LONG' ? p.notionalUsd : -p.notionalUsd),
        0,
      );
      const targetHedgeDelta = -polyDelta * this.config.hedgeRatio;
      const deltaGap = targetHedgeDelta - existingHedgeDelta;

      if (Math.abs(polyDelta) >= 220 && Math.abs(deltaGap) >= 180 && existingHedges.length < 2) {
        this.lastHedgeCheckTs = now;
        const hedgeSide: 'LONG' | 'SHORT' = deltaGap > 0 ? 'LONG' : 'SHORT';
        const lev = Math.max(2, Math.min(6, this.config.defaultLeverage));
        const margin = clamp(Math.round(Math.abs(deltaGap) / lev), 40, 400);
        const opened = this.openPosition({
          symbol: 'BTC-PERP',
          side: hedgeSide,
          leverage: lev,
          marginUsd: margin,
          market: btcPerp,
          source: 'POLY_HEDGE',
          linkedMarketId: 'pm-btc-5m-updown',
          rationale: `Delta-hedging ${polyDelta >= 0 ? '+' : ''}$${Math.round(polyDelta)} Polymarket BTC binary exposure (${Math.round(this.config.hedgeRatio * 100)}% hedge ratio).`,
        });
        if (opened) {
          onPositionOpened?.(opened);
          if (onAlert) {
            onAlert(
              'entry',
              `POLY-PERP DELTA HEDGE ${opened.side} ${opened.symbol} ${opened.leverage}x\nNotional: $${opened.notionalUsd} offsetting $${Math.round(Math.abs(polyDelta))} Polymarket BTC exposure`,
            );
          }
        }
      }
    }

    // 4. Cross-Asset Lead-Lag Scalp on ETH-PERP / SOL-PERP when BTC breaks out first
    if (
      this.config.autoScalpEnabled &&
      leadLagEnabled &&
      Math.abs(btcPerp.cvd10sUsd) >= 65_000 &&
      Math.abs(apex.compositeScore) >= 34 &&
      now - this.lastLeadLagTs > 35_000
    ) {
      const ethPerp = marketBySym.get('ETH-PERP');
      const solPerp = marketBySym.get('SOL-PERP');
      const candidate =
        solPerp && Math.abs(btcPerp.basisBps - solPerp.basisBps) >= 1.5
          ? solPerp
          : ethPerp;
      if (candidate && !this.positions.some((p) => p.symbol === candidate.symbol)) {
        this.lastLeadLagTs = now;
        const side: 'LONG' | 'SHORT' = btcPerp.cvd10sUsd > 0 ? 'LONG' : 'SHORT';
        const opened = this.openPosition({
          symbol: candidate.symbol,
          side,
          leverage: Math.min(6, this.config.defaultLeverage),
          marginUsd: Math.round(this.config.defaultMarginUsd * 0.8),
          market: candidate,
          source: 'APEX_AUTO',
          rationale: `Cross-Asset Lead-Lag: BTC 10s CVD ${btcPerp.cvd10sUsd >= 0 ? '+' : '-'}$${Math.round(Math.abs(btcPerp.cvd10sUsd) / 1000)}k leading ${candidate.symbol} repricing.`,
        });
        if (opened) {
          onPositionOpened?.(opened);
          onAlert?.(
            'entry',
            `CROSS-ASSET LEAD-LAG ${opened.side} ${opened.symbol} ${opened.leverage}x\nBTC impulse front-running ${candidate.symbol} at $${opened.entryPrice.toFixed(2)}`,
          );
        }
      }
    }

    // 5. Volatility-Regime Funding Rate Carry Harvest (collect extreme funding APR)
    if (
      this.config.autoScalpEnabled &&
      fundingCarryEnabled &&
      now - this.lastFundingCarryTs > 60_000
    ) {
      const extremeMarket = perpMarkets.find(
        (m) =>
          (m.fundingAprPct >= 30 || m.fundingAprPct <= -20) &&
          !this.positions.some((p) => p.symbol === m.symbol && p.source === 'POLY_HEDGE'),
      );
      if (extremeMarket && this.positions.length < 4) {
        this.lastFundingCarryTs = now;
        const carrySide: 'LONG' | 'SHORT' = extremeMarket.fundingAprPct > 0 ? 'SHORT' : 'LONG';
        const opened = this.openPosition({
          symbol: extremeMarket.symbol,
          side: carrySide,
          leverage: 3,
          marginUsd: Math.round(this.config.defaultMarginUsd * 0.75),
          market: extremeMarket,
          source: 'POLY_HEDGE',
          tpRoePct: 0.055,
          slRoePct: 0.03,
          rationale: `Funding Carry Harvest: collecting ${Math.abs(extremeMarket.fundingAprPct).toFixed(1)}% APR funding on ${extremeMarket.symbol} (${carrySide} 3x low-vol carry).`,
        });
        if (opened) {
          onPositionOpened?.(opened);
          onAlert?.(
            'entry',
            `FUNDING CARRY ${opened.side} ${opened.symbol} 3x\nHarvesting ${extremeMarket.fundingAprPct.toFixed(1)}% APR funding at $${opened.entryPrice.toFixed(2)}`,
          );
        }
      }
    }
  }

  public computePolymarketBtcDelta(activeExecutors: PositionExecutorRecord[]): number {
    let delta = 0;
    for (const ex of activeExecutors) {
      if (ex.marketId !== 'pm-btc-5m-updown' && ex.marketId !== 'pm-btc-15m-updown') continue;
      // Binary option dollar delta approximation (~2.2x capital notional directional equivalent near 50c)
      const dir = ex.side === 'YES' ? 1 : ex.side === 'NO' ? -1 : 0;
      delta += dir * ex.sizeUsd * 2.2;
    }
    return Math.round(delta);
  }

  public getSummary(activeExecutors: PositionExecutorRecord[]): PerpAccountSummary {
    let marginUsed = 0;
    let totalNotional = 0;
    let unrealized = 0;
    let perpBtcDelta = 0;

    for (const p of this.positions) {
      marginUsed += p.marginUsd;
      totalNotional += p.notionalUsd;
      unrealized += p.unrealizedPnlUsd;
      if (p.symbol === 'BTC-PERP') {
        perpBtcDelta += p.side === 'LONG' ? p.notionalUsd : -p.notionalUsd;
      }
    }

    const polyDelta = this.computePolymarketBtcDelta(activeExecutors);
    const closedCount = this.closedPositions.length;
    const wins = this.closedPositions.filter((p) => (p.realizedPnlUsd ?? 0) >= 0).length;

    return {
      perpMarginUsedUsd: Math.round(marginUsed * 100) / 100,
      perpTotalNotionalUsd: Math.round(totalNotional * 100) / 100,
      perpUnrealizedPnlUsd: Math.round(unrealized * 100) / 100,
      perpRealizedPnlUsd: this.realizedPnlUsd,
      perpFundingNetUsd: Math.round(this.totalFundingNetUsd * 100) / 100,
      netBtcDeltaUsd: Math.round(polyDelta + perpBtcDelta),
      polymarketBtcDeltaUsd: polyDelta,
      perpBtcDeltaUsd: Math.round(perpBtcDelta),
      openCount: this.positions.length,
      closedCount,
      winRatePct: closedCount > 0 ? Math.round((wins / closedCount) * 1000) / 10 : 0,
    };
  }
}
