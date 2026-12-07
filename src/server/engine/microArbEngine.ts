import type {
  AggregatedBtcState,
  MicroArbConfig,
  MicroArbTelemetry,
  MicroFlipEvent,
  PerpMarketSnapshot,
  PolymarketContract,
  PositionExecutorRecord,
} from '../../shared/types.ts';

export const DEFAULT_MICRO_ARB_CONFIG: MicroArbConfig = {
  enabled: true,
  dynamicFlipEnabled: true,
  minVenueQuorum: 3,           // Require >= 3 of 5 live spot venues agreeing on tick direction
  minMicroEdgePct: 0.016,      // 1.6% net lag edge after Polymarket taker fee + spread
  entryCooldownMs: 5_000,      // 5s quick-arb entry cadence
  minFlipIntervalMs: 8_000,    // 8s anti-whipsaw reversal floor
  flipImpulseUsd: 20,          // $20+ confirmed sub-second spot snap against position triggers flip
  flipProbShiftPct: 0.075,     // 7.5%+ fair-probability shift against open side triggers flip
  maxFlipsPerWindow: 2,        // Max 2 flips per window to prevent fee & spread bleed
  maxSizeUsd: 10,              // Global configurable max order cap (default $10)
};

export interface MicroArbAction {
  kind: 'MICRO_ENTRY' | 'DYNAMIC_FLIP' | 'EMERGENCY_EXIT';
  marketId: string;
  side: 'YES' | 'NO';
  closeExecutorId?: string;
  trigger: MicroFlipEvent['trigger'] | 'QUORUM_LAG_SNIPE';
  entryPrice: number;
  fairProb: number;
  netEdgePct: number;
  sizeUsd: number;
  decisionLatencyUs: number;
  detail: string;
}

const MODELED_IOC_FEE_PCT = 0.012; // Realistic Polymarket dynamic crypto taker fee + crossing spread buffer
const MAX_RECENT_FLIPS = 30;

/**
 * Ultra-Low-Latency BTC 5m/15m Microsecond Arbitrage, Post-Entry Surveillance & Dynamic Flip Engine.
 *
 * Runs synchronously inside the Hot Loop on every incoming exchange tick (<100µs):
 *  1. Computes millisecond-accurate fair UP probability using 5-exchange spot quorum,
 *     250ms/1s impulse, Binance Perp basis & 10s Taker CVD, and strike distance/gamma.
 *  2. Continuously monitors EVERY open BTC 5m/15m position against live winning odds,
 *     updating liveWinProb / peakWinProb / tradeHealth in real time.
 *  3. Immediately closes & flips (YES <-> NO) whenever live feed odds turn against an open trade
 *     (strike cross, multi-venue quorum snap, perp CVD flip, or odds deterioration), or
 *     emergency-exits if the trade deteriorates without favorable opposite-side odds.
 */
export class MicroArbFlipEngine {
  private config: MicroArbConfig = { ...DEFAULT_MICRO_ARB_CONFIG };
  private currentWindowBuckets = new Map<string, number>();
  private flipsByMarket = new Map<string, number>();
  private lastEntryTs = 0;
  private lastFlipTs = 0;
  private totalMicroEntries = 0;
  private totalDynamicFlips = 0;
  private flipLatenciesUs: number[] = [];
  private recentFlips: MicroFlipEvent[] = [];

  private lastDecisionLatencyUs = 0;
  private lastDecisionAt: number | null = null;
  private liveBias: 'UP' | 'DOWN' | 'FLAT' = 'FLAT';
  private liveEdgeBps = 0;
  private liveFairUpProb = 0.5;
  private lastQuorumCount = 0;
  private lastQuorumDir: -1 | 0 | 1 = 0;
  private lastImpulse250ms = 0;
  private lastImpulse1s = 0;
  private hardMaxOrderUsd = 10;

  public setHardMaxOrderUsd(usd: number): number {
    this.hardMaxOrderUsd = Math.round(Math.max(1, Math.min(500, usd)) * 100) / 100;
    this.config.maxSizeUsd = this.hardMaxOrderUsd;
    return this.hardMaxOrderUsd;
  }

  public getConfig(): MicroArbConfig {
    return { ...this.config };
  }

  public updateConfig(patch: Partial<MicroArbConfig>): MicroArbConfig {
    if (typeof patch.enabled === 'boolean') this.config.enabled = patch.enabled;
    if (typeof patch.dynamicFlipEnabled === 'boolean') {
      this.config.dynamicFlipEnabled = patch.dynamicFlipEnabled;
    }
    if (typeof patch.minVenueQuorum === 'number') {
      this.config.minVenueQuorum = Math.max(2, Math.min(5, Math.round(patch.minVenueQuorum)));
    }
    if (typeof patch.minMicroEdgePct === 'number') {
      this.config.minMicroEdgePct = Math.max(0.003, Math.min(0.12, patch.minMicroEdgePct));
    }
    if (typeof patch.entryCooldownMs === 'number') {
      this.config.entryCooldownMs = Math.max(150, Math.min(10_000, Math.round(patch.entryCooldownMs)));
    }
    if (typeof patch.minFlipIntervalMs === 'number') {
      this.config.minFlipIntervalMs = Math.max(150, Math.min(10_000, Math.round(patch.minFlipIntervalMs)));
    }
    if (typeof patch.flipImpulseUsd === 'number') {
      this.config.flipImpulseUsd = Math.max(4, Math.min(150, patch.flipImpulseUsd));
    }
    if (typeof patch.flipProbShiftPct === 'number') {
      this.config.flipProbShiftPct = Math.max(0.015, Math.min(0.25, patch.flipProbShiftPct));
    }
    if (typeof patch.maxFlipsPerWindow === 'number') {
      this.config.maxFlipsPerWindow = Math.max(1, Math.min(12, Math.round(patch.maxFlipsPerWindow)));
    }
    if (typeof patch.maxSizeUsd === 'number') {
      this.config.maxSizeUsd = Math.max(
        1,
        Math.min(this.hardMaxOrderUsd, Math.round(patch.maxSizeUsd * 100) / 100),
      );
    }
    return { ...this.config };
  }

  /**
   * Computes real-time microsecond-fresh fair UP probability for BTC 5m/15m binary contracts.
   */
  public computeFastFairUpProb(
    btc: AggregatedBtcState,
    btcPerp: PerpMarketSnapshot,
    contract: PolymarketContract,
  ): number {
    const base = contract.modelUpProb;
    // Bounded microsecond lead-lag adjustment (only meaningful on real spot impulses, not 1-tick noise)
    const impulseShift = Math.max(
      -0.045,
      Math.min(0.045, (btc.impulse250msUsd / 140) * 0.032 + (btc.impulse1sUsd / 210) * 0.02),
    );
    const quorumShift =
      btc.leadQuorumDirection !== 0 && btc.leadQuorumCount >= 3
        ? btc.leadQuorumDirection * Math.min(0.018, (btc.leadQuorumCount - 2) * 0.007)
        : 0;
    const perpBasisShift = Math.max(-0.016, Math.min(0.016, btcPerp.basisBps * 0.002));
    const cvdShift = Math.max(-0.018, Math.min(0.018, (btcPerp.cvd10sUsd / 250_000) * 0.018));
    const gammaMult = contract.secondsRemaining <= 65 && contract.secondsRemaining >= 12 ? 1.18 : 1.0;

    const raw = base + (impulseShift + quorumShift + perpBasisShift + cvdShift) * gammaMult;
    return Math.max(0.02, Math.min(0.98, Math.round(raw * 10000) / 10000));
  }

  private getWindowFlips(market: PolymarketContract, now: number): number {
    const windowMs = Math.max(300_000, market.windowSeconds * 1000);
    const bucket = Math.floor(now / windowMs);
    if (this.currentWindowBuckets.get(market.id) !== bucket) {
      this.currentWindowBuckets.set(market.id, bucket);
      this.flipsByMarket.set(market.id, 0);
    }
    return this.flipsByMarket.get(market.id) ?? 0;
  }

  private incrementWindowFlips(marketId: string): void {
    this.flipsByMarket.set(marketId, (this.flipsByMarket.get(marketId) ?? 0) + 1);
  }

  /**
   * Synchronous Hot-Loop evaluation called on every single exchange WebSocket tick.
   * Continuously tracks live winning odds on every open BTC 5m/15m position and decides
   * in microseconds whether to hold, immediately flip sides, emergency-exit, or snipe a fresh lag edge.
   */
  public evaluateHotTick(params: {
    now: number;
    armed: boolean;
    allowEntries: boolean;
    btc: AggregatedBtcState;
    btcPerp: PerpMarketSnapshot;
    btc5m: PolymarketContract | undefined;
    btc15m?: PolymarketContract | undefined;
    activeExecutors: PositionExecutorRecord[];
    availableCashUsd: number;
  }): MicroArbAction | null {
    const t0 = performance.now();
    const { now, armed, allowEntries, btc, btcPerp, btc5m, btc15m, activeExecutors, availableCashUsd } = params;

    this.lastQuorumCount = btc.leadQuorumCount;
    this.lastQuorumDir = btc.leadQuorumDirection;
    this.lastImpulse250ms = btc.impulse250msUsd;
    this.lastImpulse1s = btc.impulse1sUsd;

    const btcContracts = [btc5m, btc15m].filter((m): m is PolymarketContract => Boolean(m));
    if (btcContracts.length === 0) {
      this.liveBias = 'FLAT';
      this.liveEdgeBps = 0;
      this.lastDecisionLatencyUs = Math.max(4, Math.round((performance.now() - t0) * 1000));
      this.lastDecisionAt = now;
      return null;
    }

    // Update telemetry from primary BTC 5m contract
    if (btc5m && btc5m.secondsRemaining >= 10) {
      const fairUp5m = this.computeFastFairUpProb(btc, btcPerp, btc5m);
      const upNetEdge = fairUp5m - btc5m.yesAsk - MODELED_IOC_FEE_PCT;
      const downNetEdge = 1 - fairUp5m - btc5m.noAsk - MODELED_IOC_FEE_PCT;
      const bestNetEdge = Math.max(upNetEdge, downNetEdge);
      this.liveFairUpProb = fairUp5m;
      this.liveBias =
        upNetEdge > downNetEdge && upNetEdge > 0.002
          ? 'UP'
          : downNetEdge > 0.002
            ? 'DOWN'
            : 'FLAT';
      this.liveEdgeBps = Math.round(Math.max(0, bestNetEdge) * 10_000);
    } else {
      this.liveBias = 'FLAT';
      this.liveEdgeBps = 0;
    }

    // --- ACTIVE POST-ENTRY SURVEILLANCE ON EVERY OPEN BTC 5m / 15m POSITION ---
    let urgentAction: MicroArbAction | null = null;

    for (const contract of btcContracts) {
      if (contract.secondsRemaining < 10) continue;
      const fairUp = this.computeFastFairUpProb(btc, btcPerp, contract);
      const flipsThisWindow = this.getWindowFlips(contract, now);

      const openOnContract = activeExecutors.filter(
        (e) =>
          e.marketId === contract.id &&
          (e.side === 'YES' || e.side === 'NO') &&
          !e.syncedFromPolymarket &&
          !e.closingPending,
      );

      for (const openExec of openOnContract) {
        const isLongYes = openExec.side === 'YES';
        const ourWinProb = Math.round((isLongYes ? fairUp : 1 - fairUp) * 10000) / 10000;
        const oppSide: 'YES' | 'NO' = isLongYes ? 'NO' : 'YES';
        const oppWinProb = Math.round((1 - ourWinProb) * 10000) / 10000;
        const oppAsk = oppSide === 'YES' ? contract.yesAsk : contract.noAsk;
        const oppNetEdge = oppWinProb - oppAsk - MODELED_IOC_FEE_PCT;

        // Continuously stamp live feed winning odds onto the active position record
        if (openExec.entryWinProb === undefined) {
          openExec.entryWinProb = ourWinProb;
        }
        openExec.liveWinProb = ourWinProb;
        openExec.peakWinProb = Math.max(openExec.peakWinProb ?? ourWinProb, ourWinProb);

        const oddsDropFromEntry = (openExec.entryWinProb ?? openExec.entryPrice) - ourWinProb;
        const oddsDropFromPeak = (openExec.peakWinProb ?? ourWinProb) - ourWinProb;
        const adverseProbShift = Math.max(openExec.entryPrice - ourWinProb, oddsDropFromEntry);
        const distVsStrike = btc.medianPrice - contract.priceToBeat;

        // Classify real-time trade health based on live multi-venue feed winning odds
        if (ourWinProb >= 0.54 && oddsDropFromPeak < 0.06) {
          openExec.tradeHealth = 'WINNING';
        } else if (ourWinProb < 0.46 || oddsDropFromPeak >= 0.08 || adverseProbShift >= this.config.flipProbShiftPct) {
          openExec.tradeHealth = 'DANGER_FLIP';
        } else {
          openExec.tradeHealth = 'WATCH';
        }

        if (
          urgentAction ||
          !this.config.enabled ||
          !armed ||
          !this.config.dynamicFlipEnabled ||
          contract.secondsRemaining < 14 ||
          now - this.lastFlipTs < this.config.minFlipIntervalMs ||
          now - openExec.openedAt < this.config.minFlipIntervalMs
        ) {
          continue;
        }

        // Trigger 1: Spot decisively crossed Price-to-Beat against our open side + quorum + Perp CVD confirm
        const strikeCrossAgainst =
          contract.priceToBeat > 0 &&
          ((isLongYes &&
            distVsStrike < -18 &&
            btc.leadQuorumDirection === -1 &&
            btc.leadQuorumCount >= 3 &&
            btcPerp.cvd10sUsd < -35_000) ||
            (!isLongYes &&
              distVsStrike > 18 &&
              btc.leadQuorumDirection === 1 &&
              btc.leadQuorumCount >= 3 &&
              btcPerp.cvd10sUsd > 35_000));

        // Trigger 2: Multi-exchange Quorum Snap (sharp opposite impulse across >= minVenueQuorum venues)
        const adverseImpulse = isLongYes
          ? Math.min(btc.impulse250msUsd, btc.impulse1sUsd * 0.75) < -this.config.flipImpulseUsd
          : Math.max(btc.impulse250msUsd, btc.impulse1sUsd * 0.75) > this.config.flipImpulseUsd;
        const quorumOpposite =
          btc.leadQuorumCount >= this.config.minVenueQuorum &&
          ((isLongYes && btc.leadQuorumDirection === -1) || (!isLongYes && btc.leadQuorumDirection === 1));
        const quorumSnap =
          quorumOpposite &&
          adverseImpulse &&
          adverseProbShift >= this.config.flipProbShiftPct &&
          openExec.unrealizedPnlPct <= -0.06;

        // Trigger 3: Perp Basis + 10s Taker CVD hard reversal with real drawdown
        const perpCvdFlip =
          ((isLongYes && btcPerp.basisBps <= -3.8 && btcPerp.cvd10sUsd <= -95_000) ||
            (!isLongYes && btcPerp.basisBps >= 3.8 && btcPerp.cvd10sUsd >= 95_000)) &&
          adverseProbShift >= this.config.flipProbShiftPct &&
          openExec.unrealizedPnlPct <= -0.08;

        // Trigger 4: Confirmed Active Trade Odds Deterioration (ignores entry bid-ask spread noise!)
        const oddsGoingBad =
          (ourWinProb < 0.4 &&
            oppWinProb >= 0.6 &&
            openExec.unrealizedPnlPct <= -0.1 &&
            quorumOpposite) ||
          (oddsDropFromPeak >= 0.14 &&
            openExec.unrealizedPnlPct <= -0.12 &&
            oppWinProb >= 0.56);

        let trigger: MicroFlipEvent['trigger'] | null = null;
        if (strikeCrossAgainst) trigger = 'STRIKE_CROSS';
        else if (quorumSnap) trigger = 'QUORUM_SNAP';
        else if (perpCvdFlip) trigger = 'PERP_CVD_FLIP';
        else if (oddsGoingBad) trigger = 'ODDS_DETERIORATION';

        if (!trigger) continue;

        // Only flip into the opposite side if it is genuinely playable (24c..78c) with high win odds
        const canFlipOpposite =
          allowEntries &&
          flipsThisWindow < this.config.maxFlipsPerWindow &&
          oppAsk >= 0.24 &&
          oppAsk <= 0.78 &&
          oppWinProb >= 0.58 &&
          oppNetEdge >= 0.004;

        if (canFlipOpposite) {
          this.lastFlipTs = now;
          this.incrementWindowFlips(contract.id);
          const flipSize = Math.min(this.config.maxSizeUsd, Math.max(5, openExec.sizeUsd));
          urgentAction = {
            kind: 'DYNAMIC_FLIP',
            marketId: contract.id,
            side: oppSide,
            closeExecutorId: openExec.id,
            trigger,
            entryPrice: oppAsk,
            fairProb: oppWinProb,
            netEdgePct: Math.max(0.004, oppNetEdge),
            sizeUsd: Math.min(
              this.hardMaxOrderUsd,
              flipSize,
              Math.max(1, Math.round((availableCashUsd + openExec.sizeUsd) * 100) / 100),
            ),
            decisionLatencyUs: Math.max(6, Math.round((performance.now() - t0) * 1000)),
            detail: `Confirmed ${trigger} FLIP ${openExec.side}->${oppSide} on ${contract.category}: our odds fell to ${(ourWinProb * 100).toFixed(1)}% vs opp ${(oppWinProb * 100).toFixed(1)}%, quorum ${btc.leadQuorumCount}/5, 250ms ${btc.impulse250msUsd >= 0 ? '+' : ''}$${btc.impulse250msUsd.toFixed(1)}, Perp CVD ${btcPerp.cvd10sUsd >= 0 ? '+' : '-'}$${Math.round(Math.abs(btcPerp.cvd10sUsd) / 1000)}k.`,
          };
          break;
        }

        // If trade is clearly losing (win odds < 36% & down >= 10% after >= 5s hold) and opposite side is too expensive,
        // exit cleanly to cash instead of chasing an overpriced 80c+ flip!
        if (
          ourWinProb < 0.36 &&
          openExec.unrealizedPnlPct <= -0.1 &&
          now - openExec.openedAt >= 5_000
        ) {
          this.lastFlipTs = now;
          urgentAction = {
            kind: 'EMERGENCY_EXIT',
            marketId: contract.id,
            side: isLongYes ? 'YES' : 'NO',
            closeExecutorId: openExec.id,
            trigger,
            entryPrice: openExec.markPrice,
            fairProb: ourWinProb,
            netEdgePct: 0,
            sizeUsd: openExec.sizeUsd,
            decisionLatencyUs: Math.max(6, Math.round((performance.now() - t0) * 1000)),
            detail: `Fast Feed Cut-Loss (${trigger}) on ${contract.category}: live winning odds collapsed to ${(ourWinProb * 100).toFixed(1)}% (P&L ${(openExec.unrealizedPnlPct * 100).toFixed(1)}%) — exiting to cash.`,
          };
          break;
        }
      }
    }

    const decisionLatencyUs = Math.max(5, Math.round((performance.now() - t0) * 1000));
    this.lastDecisionLatencyUs = decisionLatencyUs;
    this.lastDecisionAt = now;

    if (urgentAction) return urgentAction;
    if (!this.config.enabled || !armed || !allowEntries) return null;

    // --- PATH B: HIGH-CONVICTION QUICK-ARB ENTRY ACROSS BOTH BTC 5m AND BTC 15m ---
    if (now - this.lastEntryTs < this.config.entryCooldownMs || availableCashUsd < 5) {
      return null;
    }

    for (const contract of btcContracts) {
      // Wait 15s after window open for books/direction to establish, stop fresh entries 20s before close
      if (
        contract.secondsRemaining < 20 ||
        contract.secondsRemaining > contract.windowSeconds - 15
      ) {
        continue;
      }
      if (contract.spreadBps < 0 || contract.spreadBps > 320) continue;

      const openOnContract = activeExecutors.find(
        (e) => e.marketId === contract.id && (e.side === 'YES' || e.side === 'NO'),
      );
      if (openOnContract) continue;

      const fairUp = this.computeFastFairUpProb(btc, btcPerp, contract);
      const upNetEdge = fairUp - contract.yesAsk - MODELED_IOC_FEE_PCT;
      const downNetEdge = 1 - fairUp - contract.noAsk - MODELED_IOC_FEE_PCT;
      const buyYes = upNetEdge >= downNetEdge;
      const netEdge = buyYes ? upNetEdge : downNetEdge;
      const askPrice = buyYes ? contract.yesAsk : contract.noAsk;
      const fairSide = buyYes ? fairUp : 1 - fairUp;

      if (askPrice < 0.26 || askPrice > 0.78) continue;
      // Real-book anchor sanity guard: only enter when odds clearly favor our side (>=55%) and divergence is realistic (<=18c)
      if (fairSide < 0.55 || fairSide - askPrice > 0.18) continue;
      if (netEdge < this.config.minMicroEdgePct) continue;

      const dirSign = buyYes ? 1 : -1;
      const quorumAligned =
        btc.leadQuorumCount >= this.config.minVenueQuorum && btc.leadQuorumDirection === dirSign;
      const quorumNotAgainst =
        btc.leadQuorumCount < 3 || btc.leadQuorumDirection !== -dirSign;
      const impulseAligned = buyYes
        ? btc.impulse250msUsd >= 6 || btc.impulse1sUsd >= 12
        : btc.impulse250msUsd <= -6 || btc.impulse1sUsd <= -12;

      // Trigger on EITHER (A) multi-venue micro-impulse lag snipe OR (B) high-conviction 60s TWAP odds lag (>=60% fair prob, >=2.0% net edge)
      const isQuorumLagSnipe = quorumAligned && impulseAligned;
      const isTwapConvictionArb = fairSide >= 0.6 && netEdge >= 0.02 && quorumNotAgainst;

      if (isQuorumLagSnipe || isTwapConvictionArb) {
        this.lastEntryTs = now;
        const sizeUsd = Math.min(
          this.hardMaxOrderUsd,
          this.config.maxSizeUsd,
          Math.max(5, Math.round(availableCashUsd * Math.min(0.06, netEdge * 1.6) * 100) / 100),
        );
        const modeTag = isQuorumLagSnipe
          ? `5-Venue Micro-Arb (${btc.leadQuorumCount}/5 quorum via ${btc.fastestVenue}, 250ms ${btc.impulse250msUsd >= 0 ? '+' : ''}$${btc.impulse250msUsd.toFixed(1)})`
          : `TWAP High-Conviction Arb (fair ${(fairSide * 100).toFixed(1)}%, spot vs 60s TWAP strike)`;
        return {
          kind: 'MICRO_ENTRY',
          marketId: contract.id,
          side: buyYes ? 'YES' : 'NO',
          trigger: 'QUORUM_LAG_SNIPE',
          entryPrice: askPrice,
          fairProb: fairSide,
          netEdgePct: netEdge,
          sizeUsd,
          decisionLatencyUs: Math.max(6, Math.round((performance.now() - t0) * 1000)),
          detail: `${modeTag} sniping lagging ${contract.category} ${buyYes ? 'UP' : 'DOWN'} ask $${askPrice.toFixed(3)} vs fair ${(fairSide * 100).toFixed(1)}% (+${(netEdge * 100).toFixed(2)}% net edge).`,
        };
      }
    }

    return null;
  }

  public recordMicroEntry(): void {
    this.totalMicroEntries += 1;
  }

  public recordFlipEvent(event: MicroFlipEvent): void {
    this.totalDynamicFlips += 1;
    this.flipLatenciesUs.push(event.flipLatencyUs);
    if (this.flipLatenciesUs.length > 50) this.flipLatenciesUs.shift();
    this.recentFlips.unshift(event);
    if (this.recentFlips.length > MAX_RECENT_FLIPS) this.recentFlips.pop();
  }

  public getTelemetry(headlessMode: boolean, agentAuthRequired: boolean): MicroArbTelemetry {
    const avgFlipLatencyUs =
      this.flipLatenciesUs.length > 0
        ? Math.round(this.flipLatenciesUs.reduce((a, b) => a + b, 0) / this.flipLatenciesUs.length)
        : 0;
    return {
      config: { ...this.config },
      headlessMode,
      agentAuthRequired,
      decisionLatencyUs: this.lastDecisionLatencyUs,
      lastDecisionAt: this.lastDecisionAt,
      liveBias: this.liveBias,
      liveEdgeBps: this.liveEdgeBps,
      fairUpProb: this.liveFairUpProb,
      quorumCount: this.lastQuorumCount,
      quorumDirection: this.lastQuorumDir,
      impulse250msUsd: this.lastImpulse250ms,
      impulse1sUsd: this.lastImpulse1s,
      flipsThisWindow: this.flipsByMarket.get('pm-btc-5m-updown') ?? 0,
      totalMicroEntries: this.totalMicroEntries,
      totalDynamicFlips: this.totalDynamicFlips,
      avgFlipLatencyUs,
      recentFlips: this.recentFlips.slice(0, 15).map((f) => ({ ...f })),
    };
  }
}
