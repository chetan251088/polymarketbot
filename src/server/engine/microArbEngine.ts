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
  minMicroEdgePct: 0.011,      // 1.1% net lag edge vs stale Polymarket CLOB ask
  entryCooldownMs: 650,        // Sub-second entry cadence (650ms)
  minFlipIntervalMs: 550,      // Fraction-of-a-second reversal floor (anti-whipsaw)
  flipImpulseUsd: 16,          // $16+ sub-second spot snap against position triggers dynamic flip
  flipProbShiftPct: 0.055,     // 5.5%+ fair-probability shift against open side triggers flip
  maxFlipsPerWindow: 4,        // Cap flips per 5m window to prevent fee churn
  maxSizeUsd: 350,             // IOC micro-arb leg size cap
};

export interface MicroArbAction {
  kind: 'MICRO_ENTRY' | 'DYNAMIC_FLIP';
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

const MODELED_IOC_FEE_PCT = 0.0018;
const MAX_RECENT_FLIPS = 30;

/**
 * Ultra-Low-Latency BTC 5m Microsecond Arbitrage & Dynamic Sub-Second Flip Engine.
 *
 * Runs synchronously inside the Hot Loop on every incoming exchange tick (<100µs):
 *  1. Computes millisecond-accurate fair UP probability using 5-exchange spot quorum,
 *     250ms/1s impulse, Binance Perp basis & 10s Taker CVD, and strike distance/gamma.
 *  2. Snipes stale Polymarket 5m CLOB quotes via immediate IOC when quorum confirms lag.
 *  3. Dynamically reverses (flips YES <-> NO) open 5m positions in a fraction of a second
 *     when live multi-venue orderflow reverses across strike, quorum snaps, or Perp CVD flips.
 */
export class MicroArbFlipEngine {
  private config: MicroArbConfig = { ...DEFAULT_MICRO_ARB_CONFIG };
  private currentWindowBucket = 0;
  private flipsThisWindow = 0;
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
      this.config.maxSizeUsd = Math.max(5, Math.min(2500, Math.round(patch.maxSizeUsd)));
    }
    return { ...this.config };
  }

  /**
   * Computes real-time microsecond-fresh fair UP probability for BTC 5m binary.
   */
  public computeFastFairUpProb(
    btc: AggregatedBtcState,
    btcPerp: PerpMarketSnapshot,
    btc5m: PolymarketContract,
  ): number {
    const base = btc5m.modelUpProb;
    // Sub-second impulse lead adjustment (250ms impulse carries highest alpha weight)
    const impulseShift =
      Math.max(-0.075, Math.min(0.075, (btc.impulse250msUsd / 95) * 0.048 + (btc.impulse1sUsd / 140) * 0.03));
    // Multi-exchange quorum boost when >= 3 venues tick in unison
    const quorumShift =
      btc.leadQuorumDirection !== 0 && btc.leadQuorumCount >= 2
        ? btc.leadQuorumDirection * Math.min(0.035, (btc.leadQuorumCount - 1) * 0.011)
        : 0;
    // Perpetual futures basis + 10s aggressive Taker CVD lead-lag term
    const perpBasisShift = Math.max(-0.032, Math.min(0.032, btcPerp.basisBps * 0.0038));
    const cvdShift = Math.max(-0.032, Math.min(0.032, (btcPerp.cvd10sUsd / 180_000) * 0.028));
    // Gamma amplifier near resolution (<90s) when price is near strike
    const gammaMult = btc5m.secondsRemaining <= 75 && btc5m.secondsRemaining >= 10 ? 1.32 : 1.0;

    const raw = base + (impulseShift + quorumShift + perpBasisShift + cvdShift) * gammaMult;
    return Math.max(0.02, Math.min(0.98, Math.round(raw * 10000) / 10000));
  }

  /**
   * Synchronous Hot-Loop evaluation called on every single exchange WebSocket tick.
   */
  public evaluateHotTick(params: {
    now: number;
    armed: boolean;
    allowEntries: boolean;
    btc: AggregatedBtcState;
    btcPerp: PerpMarketSnapshot;
    btc5m: PolymarketContract | undefined;
    activeExecutors: PositionExecutorRecord[];
    availableCashUsd: number;
  }): MicroArbAction | null {
    const t0 = performance.now();
    const { now, armed, allowEntries, btc, btcPerp, btc5m, activeExecutors, availableCashUsd } = params;

    // Reset flip budget on each new 5m epoch
    const bucket = Math.floor(now / 300_000);
    if (bucket !== this.currentWindowBucket) {
      this.currentWindowBucket = bucket;
      this.flipsThisWindow = 0;
    }

    this.lastQuorumCount = btc.leadQuorumCount;
    this.lastQuorumDir = btc.leadQuorumDirection;
    this.lastImpulse250ms = btc.impulse250msUsd;
    this.lastImpulse1s = btc.impulse1sUsd;

    if (!btc5m || btc5m.secondsRemaining < 10) {
      this.liveBias = 'FLAT';
      this.liveEdgeBps = 0;
      this.lastDecisionLatencyUs = Math.max(4, Math.round((performance.now() - t0) * 1000));
      this.lastDecisionAt = now;
      return null;
    }

    const fairUp = this.computeFastFairUpProb(btc, btcPerp, btc5m);
    const upNetEdge = fairUp - btc5m.yesAsk - MODELED_IOC_FEE_PCT;
    const downNetEdge = 1 - fairUp - btc5m.noAsk - MODELED_IOC_FEE_PCT;
    const bestNetEdge = Math.max(upNetEdge, downNetEdge);

    this.liveFairUpProb = fairUp;
    this.liveBias = upNetEdge > downNetEdge && upNetEdge > 0.002 ? 'UP' : downNetEdge > 0.002 ? 'DOWN' : 'FLAT';
    this.liveEdgeBps = Math.round(Math.max(0, bestNetEdge) * 10_000);

    const decisionLatencyUs = Math.max(5, Math.round((performance.now() - t0) * 1000));
    this.lastDecisionLatencyUs = decisionLatencyUs;
    this.lastDecisionAt = now;

    if (!this.config.enabled || !armed || !allowEntries) return null;

    // Find any currently open directional BTC 5m position
    const open5m = activeExecutors.find(
      (e) => e.marketId === btc5m.id && (e.side === 'YES' || e.side === 'NO'),
    );

    // --- PATH A: SUB-SECOND DYNAMIC POSITION REVERSAL (YES <-> NO) ---
    if (
      open5m &&
      this.config.dynamicFlipEnabled &&
      this.flipsThisWindow < this.config.maxFlipsPerWindow &&
      now - this.lastFlipTs >= this.config.minFlipIntervalMs &&
      now - open5m.openedAt >= this.config.minFlipIntervalMs &&
      btc5m.secondsRemaining >= 14
    ) {
      const isLongYes = open5m.side === 'YES';
      const oppositeSide: 'YES' | 'NO' = isLongYes ? 'NO' : 'YES';
      const oppositeAsk = oppositeSide === 'YES' ? btc5m.yesAsk : btc5m.noAsk;
      const oppositeFair = oppositeSide === 'YES' ? fairUp : 1 - fairUp;
      const oppositeNetEdge = oppositeFair - oppositeAsk - MODELED_IOC_FEE_PCT;
      const openSideFair = isLongYes ? fairUp : 1 - fairUp;
      const adverseProbShift = open5m.entryPrice - openSideFair;
      const distVsStrike = btc.medianPrice - btc5m.priceToBeat;

      // Trigger 1: Spot crossed Price-to-Beat against our open side + quorum + Perp CVD agree
      const strikeCrossAgainst =
        btc5m.priceToBeat > 0 &&
        ((isLongYes && distVsStrike < -8 && btc.leadQuorumDirection === -1 && btc.leadQuorumCount >= 2 && btcPerp.cvd10sUsd < -15_000) ||
          (!isLongYes && distVsStrike > 8 && btc.leadQuorumDirection === 1 && btc.leadQuorumCount >= 2 && btcPerp.cvd10sUsd > 15_000));

      // Trigger 2: Multi-exchange Quorum Snap (sharp opposite 250ms/1s impulse across >= minVenueQuorum exchanges)
      const adverseImpulse = isLongYes
        ? Math.min(btc.impulse250msUsd, btc.impulse1sUsd * 0.75) < -this.config.flipImpulseUsd
        : Math.max(btc.impulse250msUsd, btc.impulse1sUsd * 0.75) > this.config.flipImpulseUsd;
      const quorumOpposite =
        btc.leadQuorumCount >= this.config.minVenueQuorum &&
        ((isLongYes && btc.leadQuorumDirection === -1) || (!isLongYes && btc.leadQuorumDirection === 1));
      const quorumSnap = quorumOpposite && adverseImpulse && adverseProbShift >= this.config.flipProbShiftPct * 0.65;

      // Trigger 3: Perp Basis + 10s Taker CVD hard reversal while opposite Polymarket ask is still lagging
      const perpCvdFlip =
        ((isLongYes && btcPerp.basisBps <= -3.0 && btcPerp.cvd10sUsd <= -65_000) ||
          (!isLongYes && btcPerp.basisBps >= 3.0 && btcPerp.cvd10sUsd >= 65_000)) &&
        adverseProbShift >= this.config.flipProbShiftPct &&
        oppositeNetEdge >= 0.005;

      let trigger: MicroFlipEvent['trigger'] | null = null;
      if (strikeCrossAgainst) trigger = 'STRIKE_CROSS';
      else if (quorumSnap) trigger = 'QUORUM_SNAP';
      else if (perpCvdFlip) trigger = 'PERP_CVD_FLIP';

      if (trigger && oppositeNetEdge >= 0.002) {
        this.lastFlipTs = now;
        if (oppositeAsk < 0.05) return null; // Chetan rule: no lottery flips
        this.flipsThisWindow += 1;
        const flipSize = Math.min(this.config.maxSizeUsd, Math.max(5, open5m.sizeUsd));
        return {
          kind: 'DYNAMIC_FLIP',
          marketId: btc5m.id,
          side: oppositeSide,
          closeExecutorId: open5m.id,
          trigger,
          entryPrice: oppositeAsk,
          fairProb: oppositeFair,
          netEdgePct: oppositeNetEdge,
          sizeUsd: Math.min(flipSize, Math.max(25, Math.round(availableCashUsd + open5m.sizeUsd))),
          decisionLatencyUs: Math.max(6, Math.round((performance.now() - t0) * 1000)),
          detail: `Dynamic ${trigger} reversal ${open5m.side}->${oppositeSide}: quorum ${btc.leadQuorumCount}/5, 250ms impulse ${btc.impulse250msUsd >= 0 ? '+' : ''}$${btc.impulse250msUsd.toFixed(1)}, Perp CVD ${btcPerp.cvd10sUsd >= 0 ? '+' : '-'}$${Math.round(Math.abs(btcPerp.cvd10sUsd) / 1000)}k, flip edge +${(oppositeNetEdge * 100).toFixed(2)}%.`,
        };
      }
    }

    // --- PATH B: MILLISECOND MULTI-EXCHANGE QUORUM MICRO-ARB ENTRY ---
    if (
      !open5m &&
      now - this.lastEntryTs >= this.config.entryCooldownMs &&
      btc5m.secondsRemaining >= 15 &&
      btc5m.spreadBps <= 460 &&
      btc.leadQuorumCount >= this.config.minVenueQuorum &&
      btc.leadQuorumDirection !== 0 &&
      availableCashUsd >= 35
    ) {
      const buyYes = btc.leadQuorumDirection === 1;
      const netEdge = buyYes ? upNetEdge : downNetEdge;
      const askPrice = buyYes ? btc5m.yesAsk : btc5m.noAsk;
      const fairSide = buyYes ? fairUp : 1 - fairUp;
      const impulseAligned = buyYes
        ? btc.impulse250msUsd >= 3.5 || btc.impulse1sUsd >= 7
        : btc.impulse250msUsd <= -3.5 || btc.impulse1sUsd <= -7;

      if (netEdge >= this.config.minMicroEdgePct && impulseAligned) {
        if (askPrice < 0.05) return null; // Chetan rule: no lottery tickets — never buy sub-5c near-expiry coin
        this.lastEntryTs = now;
        const sizeUsd = Math.min(
          this.config.maxSizeUsd,
          Math.max(5, Math.round(availableCashUsd * Math.min(0.06, netEdge * 1.4))),
        );
        return {
          kind: 'MICRO_ENTRY',
          marketId: btc5m.id,
          side: buyYes ? 'YES' : 'NO',
          trigger: 'QUORUM_LAG_SNIPE',
          entryPrice: askPrice,
          fairProb: fairSide,
          netEdgePct: netEdge,
          sizeUsd,
          decisionLatencyUs: Math.max(6, Math.round((performance.now() - t0) * 1000)),
          detail: `5-Exchange Micro-Arb (${btc.leadQuorumCount}/5 quorum via ${btc.fastestVenue}, 250ms ${btc.impulse250msUsd >= 0 ? '+' : ''}$${btc.impulse250msUsd.toFixed(1)}) sniping lagging 5m ${buyYes ? 'UP' : 'DOWN'} ask $${askPrice.toFixed(3)} vs fair ${(fairSide * 100).toFixed(1)}% (+${(netEdge * 100).toFixed(2)}% IOC edge).`,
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
      flipsThisWindow: this.flipsThisWindow,
      totalMicroEntries: this.totalMicroEntries,
      totalDynamicFlips: this.totalDynamicFlips,
      avgFlipLatencyUs,
      recentFlips: this.recentFlips.slice(0, 15).map((f) => ({ ...f })),
    };
  }
}
