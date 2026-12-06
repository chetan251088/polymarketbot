import type {
  AggregatedBtcState,
  ApexSignalState,
  NewsCatalystEvent,
  PerpMarketSnapshot,
  PolymarketContract,
  StrategyControllerConfig,
  StrategyId,
} from '../../shared/types.ts';

export interface ControllerIntent {
  controllerId: StrategyId;
  marketId: string;
  action: 'BUY_YES' | 'BUY_NO' | 'QUOTE_MM' | 'ARB_PAIR';
  side: 'YES' | 'NO' | 'ARB_BOTH';
  entryPrice: number;
  modelProb: number;
  marketImpliedProb: number;
  rawEdgePct: number;
  netEdgePct: number;
  summary: string;
}

export const DEFAULT_STRATEGIES: StrategyControllerConfig[] = [
  {
    id: 'apex_crypto_scalper',
    name: 'Apex 6-Factor Microstructure Scalper (Flagship)',
    shortName: 'Apex Scalper',
    category: 'Flagship Scalper',
    origin: 'Apex Quant Engine',
    description:
      'Best-in-class 6-factor institutional crypto scalper fusing Perp-Spot lead basis, live Taker CVD flow, liquidation cascade sweeps, OFI acceleration, volatility squeeze regime, and funding crowding tilt across Polymarket + BTC-PERP.',
    enabled: true,
    maxAllocationUsd: 600,
    minEdgePct: 0.011,
    cooldownSec: 10,
    maxSpreadBps: 360,
    kellyMultiplier: 0.3,
    tripleBarrier: {
      takeProfitPct: 0.052,
      stopLossPct: 0.026,
      trailingActivationPct: 0.02,
      trailingDeltaPct: 0.009,
      timeLimitSec: 85,
    },
  },
  {
    id: 'perp_polymarket_hedge',
    name: 'Perp-Polymarket Basis & Delta-Hedge Arb',
    shortName: 'Perp+Poly Arb',
    category: 'Perpetual + Binary',
    origin: 'Perp + Polymarket',
    description:
      'Exploits perp-to-spot lead basis dislocations on Polymarket 5m/15m binaries while pairing directional Polymarket exposure with automatic isolated BTC-PERP delta hedges.',
    enabled: true,
    maxAllocationUsd: 520,
    minEdgePct: 0.01,
    cooldownSec: 14,
    maxSpreadBps: 380,
    kellyMultiplier: 0.28,
    tripleBarrier: {
      takeProfitPct: 0.038,
      stopLossPct: 0.022,
      trailingActivationPct: 0.016,
      trailingDeltaPct: 0.008,
      timeLimitSec: 110,
    },
  },
  {
    id: 'cross_asset_lead_lag',
    name: 'Cross-Asset Lead-Lag Scalper (BTC → ETH/SOL)',
    shortName: 'Lead-Lag Arb',
    category: 'Cross-Asset Lead-Lag',
    origin: 'Cross-Asset Quant',
    description:
      'Captures 300–1500ms repricing lag when BTC breaks out with strong CVD & perp basis while ETH-PERP, SOL-PERP, and lagging crypto Polymarket contracts have not yet caught up.',
    enabled: true,
    maxAllocationUsd: 460,
    minEdgePct: 0.01,
    cooldownSec: 12,
    maxSpreadBps: 380,
    kellyMultiplier: 0.26,
    tripleBarrier: {
      takeProfitPct: 0.044,
      stopLossPct: 0.022,
      trailingActivationPct: 0.018,
      trailingDeltaPct: 0.008,
      timeLimitSec: 75,
    },
  },
  {
    id: 'funding_carry_arb',
    name: 'Volatility-Regime Funding Carry & Crowding Fade',
    shortName: 'Funding Carry',
    category: 'Funding Carry',
    origin: 'Funding Carry Desk',
    description:
      'Harvests extreme perpetual funding APR (> +30% or < -20%) via delta-neutral carry positions while fading overcrowded retail positioning on Polymarket binaries.',
    enabled: true,
    maxAllocationUsd: 420,
    minEdgePct: 0.009,
    cooldownSec: 22,
    maxSpreadBps: 420,
    kellyMultiplier: 0.22,
    tripleBarrier: {
      takeProfitPct: 0.036,
      stopLossPct: 0.021,
      trailingActivationPct: 0.015,
      trailingDeltaPct: 0.007,
      timeLimitSec: 140,
    },
  },
  {
    id: 'pre_res_gamma_scalp',
    name: 'Polymarket Pre-Resolution Gamma Scalper (Final 90s)',
    shortName: 'Gamma Sniper',
    category: 'Pre-Resolution Gamma',
    origin: 'Gamma Microstructure',
    description:
      'Activates exclusively in the final 12–90 seconds of 5m/15m BTC windows when binary gamma explodes near priceToBeat, firing only on confirmed CVD + velocity crossings.',
    enabled: true,
    maxAllocationUsd: 480,
    minEdgePct: 0.016,
    cooldownSec: 9,
    maxSpreadBps: 440,
    kellyMultiplier: 0.28,
    tripleBarrier: {
      takeProfitPct: 0.085,
      stopLossPct: 0.032,
      trailingActivationPct: 0.028,
      trailingDeltaPct: 0.012,
      timeLimitSec: 55,
    },
  },
  {
    id: 'btc_latency_scalp',
    name: 'BTC 5m/15m Latency Scalp',
    shortName: 'BTC Latency',
    category: 'Directional HFT',
    origin: 'Upgraded Repo',
    description:
      'Detects multi-exchange BTC spot velocity and distance to Price-to-Beat before Polymarket CLOB odds adjust.',
    enabled: true,
    maxAllocationUsd: 450,
    minEdgePct: 0.014,
    cooldownSec: 12,
    maxSpreadBps: 360,
    kellyMultiplier: 0.25,
    tripleBarrier: {
      takeProfitPct: 0.048,
      stopLossPct: 0.032,
      trailingActivationPct: 0.022,
      trailingDeltaPct: 0.011,
      timeLimitSec: 95,
    },
  },
  {
    id: 'clob_market_maker',
    name: 'Hummingbot PMM Dynamic (Avellaneda-Stoikov)',
    shortName: 'PMM Dynamic',
    category: 'Market Making',
    origin: 'Hummingbot V2',
    description:
      'Hummingbot pmm_dynamic + Avellaneda-Stoikov reservation-price skew using live NATR volatility spread scaling and VPIN toxicity guards.',
    enabled: true,
    maxAllocationUsd: 350,
    minEdgePct: 0.008,
    cooldownSec: 16,
    maxSpreadBps: 450,
    kellyMultiplier: 0.2,
    tripleBarrier: {
      takeProfitPct: 0.026,
      stopLossPct: 0.022,
      trailingActivationPct: 0.014,
      trailingDeltaPct: 0.007,
      timeLimitSec: 120,
    },
  },
  {
    id: 'yes_no_parity_arb',
    name: 'XEMM & Yes/No Parity Arbitrage',
    shortName: 'XEMM / Parity',
    category: 'Arbitrage',
    origin: 'Cross-Venue Arb',
    description:
      'Captures YES_ask + NO_ask < $1.00 structural arbitrage and Hummingbot XEMM cross-window 5m vs 15m implied odds divergences.',
    enabled: true,
    maxAllocationUsd: 500,
    minEdgePct: 0.005,
    cooldownSec: 10,
    maxSpreadBps: 420,
    kellyMultiplier: 0.35,
    tripleBarrier: {
      takeProfitPct: 0.018,
      stopLossPct: 0.012,
      trailingActivationPct: 0.01,
      trailingDeltaPct: 0.004,
      timeLimitSec: 80,
    },
  },
  {
    id: 'ofi_microstructure',
    name: 'Order Book Imbalance Momentum',
    shortName: 'OFI Micro',
    category: 'Microstructure',
    origin: 'Microstructure V2',
    description:
      'Reads multi-level Polymarket CLOB bid/ask pressure (OFI) and spot acceleration to front-run short-horizon sweeps.',
    enabled: true,
    maxAllocationUsd: 400,
    minEdgePct: 0.012,
    cooldownSec: 15,
    maxSpreadBps: 340,
    kellyMultiplier: 0.22,
    tripleBarrier: {
      takeProfitPct: 0.04,
      stopLossPct: 0.028,
      trailingActivationPct: 0.018,
      trailingDeltaPct: 0.009,
      timeLimitSec: 75,
    },
  },
  {
    id: 'news_event_sniper',
    name: 'News & Sentiment Event Sniper',
    shortName: 'Event Sniper',
    category: 'Event Catalyst',
    origin: 'Event Engine',
    description:
      'Snipes rapid repricing impulses triggered by cross-venue liquidation sweeps and high-impact macro/crypto catalysts.',
    enabled: true,
    maxAllocationUsd: 380,
    minEdgePct: 0.015,
    cooldownSec: 20,
    maxSpreadBps: 480,
    kellyMultiplier: 0.2,
    tripleBarrier: {
      takeProfitPct: 0.055,
      stopLossPct: 0.035,
      trailingActivationPct: 0.025,
      trailingDeltaPct: 0.012,
      timeLimitSec: 110,
    },
  },
  {
    id: 'hb_macd_bb_v1',
    name: 'Hummingbot MACD + Bollinger V1',
    shortName: 'MACD-BB V1',
    category: 'Directional HFT',
    origin: 'Hummingbot V2',
    description:
      'Hummingbot directional_trading.macd_bb_v1: requires concurrent MACD histogram trend crossover and Bollinger Band %B volatility breakout.',
    enabled: true,
    maxAllocationUsd: 420,
    minEdgePct: 0.011,
    cooldownSec: 14,
    maxSpreadBps: 380,
    kellyMultiplier: 0.24,
    tripleBarrier: {
      takeProfitPct: 0.044,
      stopLossPct: 0.028,
      trailingActivationPct: 0.02,
      trailingDeltaPct: 0.01,
      timeLimitSec: 90,
    },
  },
  {
    id: 'ft_supertrend_rsi',
    name: 'Freqtrade Supertrend + RSI Confluence',
    shortName: 'FT Supertrend',
    category: 'Freqtrade Confluence',
    origin: 'Freqtrade Core',
    description:
      'Freqtrade flagship Supertrend + Multi-EMA + Wilder RSI-14 filter (inspired by NostalgiaForInfinity): enters only when trend flips with non-exhausted RSI.',
    enabled: true,
    maxAllocationUsd: 400,
    minEdgePct: 0.012,
    cooldownSec: 16,
    maxSpreadBps: 380,
    kellyMultiplier: 0.23,
    tripleBarrier: {
      takeProfitPct: 0.046,
      stopLossPct: 0.03,
      trailingActivationPct: 0.021,
      trailingDeltaPct: 0.01,
      timeLimitSec: 105,
    },
  },
  {
    id: 'hb_grid_strike',
    name: 'Hummingbot Grid Strike Mean Reversion',
    shortName: 'Grid Strike',
    category: 'Hummingbot Grid',
    origin: 'Hummingbot V2',
    description:
      'Hummingbot generic.grid_strike: captures sharp CLOB probability overshoots outside fair-value Bollinger bands as independent TripleBarrier grid legs.',
    enabled: true,
    maxAllocationUsd: 340,
    minEdgePct: 0.01,
    cooldownSec: 15,
    maxSpreadBps: 420,
    kellyMultiplier: 0.2,
    tripleBarrier: {
      takeProfitPct: 0.032,
      stopLossPct: 0.024,
      trailingActivationPct: 0.015,
      trailingDeltaPct: 0.008,
      timeLimitSec: 85,
    },
  },
];

const MODELED_FEE_PCT = 0.0025; // 25 bps effective CLOB taker + slippage buffer

/**
 * Evaluates all 10 modular Strategy Controllers (Apex Flagship + Perp-Poly Arb + User Repo + Hummingbot V2 + Freqtrade Core)
 * against live aggregated BTC state, perpetual microstructure, technical indicators, Polymarket contracts, and catalysts.
 */
export function evaluateStrategyControllers(params: {
  strategies: StrategyControllerConfig[];
  btc: AggregatedBtcState;
  markets: PolymarketContract[];
  catalysts: NewsCatalystEvent[];
  apex?: ApexSignalState;
  btcPerp?: PerpMarketSnapshot;
  perpMarkets?: PerpMarketSnapshot[];
}): ControllerIntent[] {
  const { strategies, btc, markets, catalysts, apex, btcPerp, perpMarkets = [] } = params;
  const intents: ControllerIntent[] = [];
  const now = Date.now();
  const ind = btc.indicators;

  const btc5m = markets.find((m) => m.id === 'pm-btc-5m-updown');
  const btc15m = markets.find((m) => m.id === 'pm-btc-15m-updown');

  for (const strat of strategies) {
    if (!strat.enabled) continue;

    // 0A. FLAGSHIP: Apex 6-Factor Institutional Crypto Microstructure Scalper
    if (strat.id === 'apex_crypto_scalper' && apex && apex.actionable && apex.bias !== 'NEUTRAL') {
      const target = btc5m && btc5m.secondsRemaining > 22 ? btc5m : btc15m;
      if (target && target.secondsRemaining > 22) {
        const buyYes = apex.bias === 'LONG';
        const entry = buyYes ? target.yesAsk : target.noAsk;
        const baseProb = buyYes ? target.modelUpProb : 1 - target.modelUpProb;
        const apexBoost = Math.min(0.068, (Math.abs(apex.compositeScore) / 100) * 0.065);
        const modelSideProb = Math.min(0.96, baseProb + apexBoost);
        const rawEdge = modelSideProb - entry;
        const netEdge = rawEdge - MODELED_FEE_PCT;
        if (rawEdge > 0.007) {
          intents.push({
            controllerId: strat.id,
            marketId: target.id,
            action: buyYes ? 'BUY_YES' : 'BUY_NO',
            side: buyYes ? 'YES' : 'NO',
            entryPrice: entry,
            modelProb: modelSideProb,
            marketImpliedProb: entry,
            rawEdgePct: rawEdge,
            netEdgePct: netEdge,
            summary: `[APEX ${apex.regime}] Score ${apex.compositeScore >= 0 ? '+' : ''}${apex.compositeScore}/100 (${apex.confidencePct}% conf) · ${apex.summary}`,
          });
        }
      }
    }

    // 0B. Perp-Polymarket Basis & Delta-Hedge Arbitrage
    if (strat.id === 'perp_polymarket_hedge' && btcPerp && btc5m && btc5m.secondsRemaining > 28) {
      const basisStrong = Math.abs(btcPerp.basisBps) >= 2.2;
      const cvdAligned = Math.sign(btcPerp.cvd10sUsd) === Math.sign(btcPerp.basisBps);
      if (basisStrong && cvdAligned) {
        const buyYes = btcPerp.basisBps > 0;
        const entry = buyYes ? btc5m.yesAsk : btc5m.noAsk;
        const leadShift = Math.min(0.052, Math.abs(btcPerp.basisBps) * 0.0048);
        const modelSideProb = Math.min(
          0.95,
          (buyYes ? btc5m.modelUpProb : 1 - btc5m.modelUpProb) + leadShift,
        );
        const rawEdge = modelSideProb - entry;
        const netEdge = rawEdge - MODELED_FEE_PCT;
        if (rawEdge > 0.006) {
          intents.push({
            controllerId: strat.id,
            marketId: btc5m.id,
            action: buyYes ? 'BUY_YES' : 'BUY_NO',
            side: buyYes ? 'YES' : 'NO',
            entryPrice: entry,
            modelProb: modelSideProb,
            marketImpliedProb: entry,
            rawEdgePct: rawEdge,
            netEdgePct: netEdge,
            summary: `Perp-Spot Basis ${btcPerp.basisBps >= 0 ? '+' : ''}${btcPerp.basisBps.toFixed(2)} bps + Taker CVD ${btcPerp.cvd10sUsd >= 0 ? '+' : '-'}$${Math.round(Math.abs(btcPerp.cvd10sUsd) / 1000)}k leading Polymarket CLOB; paired with auto BTC-PERP delta hedge.`,
          });
        }
      }
    }

    // 1. BTC 5m/15m Latency Scalp (Upgraded from user's btc_scalp.py)
    if (strat.id === 'btc_latency_scalp') {
      for (const m of [btc5m, btc15m]) {
        if (!m || m.secondsRemaining < 22) continue;
        const upRawEdge = m.modelUpProb - m.yesAsk;
        const downRawEdge = 1 - m.modelUpProb - m.noAsk;

        if (upRawEdge > downRawEdge && upRawEdge > 0.006) {
          const netEdge = upRawEdge - MODELED_FEE_PCT;
          const dist = btc.medianPrice - m.priceToBeat;
          intents.push({
            controllerId: strat.id,
            marketId: m.id,
            action: 'BUY_YES',
            side: 'YES',
            entryPrice: m.yesAsk,
            modelProb: m.modelUpProb,
            marketImpliedProb: m.yesAsk,
            rawEdgePct: upRawEdge,
            netEdgePct: netEdge,
            summary: `Spot $${btc.medianPrice.toFixed(1)} (${dist >= 0 ? '+' : ''}$${dist.toFixed(1)} vs beat) velocity ${btc.velocityPerSec >= 0 ? '+' : ''}$${btc.velocityPerSec.toFixed(1)}/s implies ${(m.modelUpProb * 100).toFixed(1)}% UP vs ${(m.yesAsk * 100).toFixed(1)}% CLOB ask.`,
          });
        } else if (downRawEdge > 0.006) {
          const netEdge = downRawEdge - MODELED_FEE_PCT;
          const dist = btc.medianPrice - m.priceToBeat;
          intents.push({
            controllerId: strat.id,
            marketId: m.id,
            action: 'BUY_NO',
            side: 'NO',
            entryPrice: m.noAsk,
            modelProb: 1 - m.modelUpProb,
            marketImpliedProb: m.noAsk,
            rawEdgePct: downRawEdge,
            netEdgePct: netEdge,
            summary: `Spot $${btc.medianPrice.toFixed(1)} (${dist >= 0 ? '+' : ''}$${dist.toFixed(1)} vs beat) velocity ${btc.velocityPerSec.toFixed(1)}/s implies ${((1 - m.modelUpProb) * 100).toFixed(1)}% DOWN vs ${(m.noAsk * 100).toFixed(1)}% CLOB ask.`,
          });
        }
      }
    }

    // 2. Hummingbot PMM Dynamic + Avellaneda-Stoikov Spread Market Maker
    if (strat.id === 'clob_market_maker') {
      for (const m of markets) {
        if (m.category === 'Macro Event') continue;
        if (m.secondsRemaining < 45) continue;
        const spreadDollars = m.yesAsk - m.yesBid;
        const dynamicSpreadFloor = Math.max(0.008, ind.natrPct * 0.08);
        if (spreadDollars >= dynamicSpreadFloor && m.toxicityScore < 0.55) {
          const leanYes = m.modelUpProb >= m.yesMid;
          // Avellaneda-Stoikov reservation skew toward fair value
          const reservationSkew = Math.min(0.004, Math.abs(m.modelUpProb - m.yesMid) * 0.35);
          const quotePrice = leanYes
            ? Math.min(m.yesAsk - 0.002, m.yesBid + 0.0025 + reservationSkew)
            : Math.min(m.noAsk - 0.002, m.noBid + 0.0025 + reservationSkew);
          if (quotePrice < 0.15 || quotePrice > 0.85) continue;
          const fairSide = leanYes ? m.modelUpProb : 1 - m.modelUpProb;
          const rawEdge = spreadDollars * 0.6 + Math.max(0, fairSide - quotePrice);
          const netEdge = rawEdge - 0.001;
          intents.push({
            controllerId: strat.id,
            marketId: m.id,
            action: 'QUOTE_MM',
            side: leanYes ? 'YES' : 'NO',
            entryPrice: Math.round(quotePrice * 1000) / 1000,
            modelProb: fairSide,
            marketImpliedProb: quotePrice,
            rawEdgePct: rawEdge,
            netEdgePct: netEdge,
            summary: `PMM Dynamic (NATR ${ind.natrPct.toFixed(3)}%, spread ${m.spreadBps} bps, VPIN ${(m.toxicityScore * 100).toFixed(0)}%) posting Avellaneda-skewed maker quote at $${quotePrice.toFixed(3)}.`,
          });
        }
      }
    }

    // 3. XEMM & Yes/No Parity Arbitrage
    if (strat.id === 'yes_no_parity_arb') {
      for (const m of markets) {
        if (m.category === 'Macro Event') continue;
        if (m.paritySumAsk < 0.997) {
          const rawEdge = 1 - m.paritySumAsk;
          const netEdge = rawEdge - MODELED_FEE_PCT * 0.6;
          intents.push({
            controllerId: strat.id,
            marketId: m.id,
            action: 'ARB_PAIR',
            side: 'ARB_BOTH',
            entryPrice: m.paritySumAsk / 2,
            modelProb: 1.0,
            marketImpliedProb: m.paritySumAsk,
            rawEdgePct: rawEdge,
            netEdgePct: netEdge,
            summary: `YES ask ($${m.yesAsk.toFixed(3)}) + NO ask ($${m.noAsk.toFixed(3)}) = $${m.paritySumAsk.toFixed(4)} < $1.000 parity; locking ${(rawEdge * 100).toFixed(2)}% structural spread.`,
          });
        }
      }

      if (btc5m && btc15m && btc5m.secondsRemaining > 35 && btc15m.secondsRemaining > 60) {
        const div = btc5m.modelUpProb - btc15m.yesMid;
        if (Math.abs(div) > 0.032 && Math.sign(btc.velocityPerSec) === Math.sign(div)) {
          const buyYes = div > 0;
          const entry = buyYes ? btc15m.yesAsk : btc15m.noAsk;
          const rawEdge = Math.abs(div) * 0.55;
          intents.push({
            controllerId: strat.id,
            marketId: btc15m.id,
            action: buyYes ? 'BUY_YES' : 'BUY_NO',
            side: buyYes ? 'YES' : 'NO',
            entryPrice: entry,
            modelProb: buyYes ? btc15m.modelUpProb : 1 - btc15m.modelUpProb,
            marketImpliedProb: entry,
            rawEdgePct: rawEdge,
            netEdgePct: rawEdge - MODELED_FEE_PCT,
            summary: `XEMM cross-window divergence: 5m fair UP (${(btc5m.modelUpProb * 100).toFixed(1)}%) leads 15m CLOB (${(btc15m.yesMid * 100).toFixed(1)}%) by ${(Math.abs(div) * 100).toFixed(1)}%.`,
          });
        }
      }
    }

    // 4. Order Book Imbalance (OFI) & Microstructure Momentum
    if (strat.id === 'ofi_microstructure') {
      for (const m of markets) {
        if (m.category === 'Macro Event') continue;
        if (m.secondsRemaining < 25) continue;
        if (Math.abs(m.ofiScore) >= 0.34) {
          const buyYes = m.ofiScore > 0;
          const entry = buyYes ? m.yesAsk : m.noAsk;
          if (entry < 0.15 || entry > 0.85) continue;
          const modelSideProb = Math.min(
            0.96,
            (buyYes ? m.yesMid : m.noMid) + Math.abs(m.ofiScore) * 0.048,
          );
          const rawEdge = modelSideProb - entry;
          const netEdge = rawEdge - MODELED_FEE_PCT;
          if (rawEdge > 0.005) {
            intents.push({
              controllerId: strat.id,
              marketId: m.id,
              action: buyYes ? 'BUY_YES' : 'BUY_NO',
              side: buyYes ? 'YES' : 'NO',
              entryPrice: entry,
              modelProb: modelSideProb,
              marketImpliedProb: entry,
              rawEdgePct: rawEdge,
              netEdgePct: netEdge,
              summary: `CLOB depth imbalance OFI ${m.ofiScore >= 0 ? '+' : ''}${(m.ofiScore * 100).toFixed(0)}% shows heavy ${buyYes ? 'bid' : 'ask'} replenishment with tight ${m.spreadBps} bps spread.`,
            });
          }
        }
      }
    }

    // 5. News & Sentiment Event-Driven Sniper
    if (strat.id === 'news_event_sniper') {
      const freshCatalyst = catalysts.find((c) => now - c.timestamp < 24_000 && c.impactScore >= 0.45);
      if (freshCatalyst && btc5m && btc5m.secondsRemaining > 25) {
        const buyYes = freshCatalyst.sentiment === 'bullish';
        const entry = buyYes ? btc5m.yesAsk : btc5m.noAsk;
        const boost = freshCatalyst.impactScore * 0.055;
        const modelSideProb = Math.min(0.95, (buyYes ? btc5m.modelUpProb : 1 - btc5m.modelUpProb) + boost);
        const rawEdge = modelSideProb - entry;
        const netEdge = rawEdge - MODELED_FEE_PCT;
        intents.push({
          controllerId: strat.id,
          marketId: btc5m.id,
          action: buyYes ? 'BUY_YES' : 'BUY_NO',
          side: buyYes ? 'YES' : 'NO',
          entryPrice: entry,
          modelProb: modelSideProb,
          marketImpliedProb: entry,
          rawEdgePct: rawEdge,
          netEdgePct: netEdge,
          summary: `Catalyst sniper triggered (${freshCatalyst.source}, impact ${(freshCatalyst.impactScore * 100).toFixed(0)}%): "${freshCatalyst.headline}".`,
        });
      }
    }

    // 6. Hummingbot V2 directional_trading.macd_bb_v1 (MACD Histogram + Bollinger %B)
    if (strat.id === 'hb_macd_bb_v1' && btc5m && btc5m.secondsRemaining > 28) {
      const bullishConfluence = ind.macdHist > 0.35 && ind.bbPercentB > 0.62 && ind.bbPercentB < 0.98;
      const bearishConfluence = ind.macdHist < -0.35 && ind.bbPercentB < 0.38 && ind.bbPercentB > 0.02;
      if (bullishConfluence || bearishConfluence) {
        const buyYes = bullishConfluence;
        const entry = buyYes ? btc5m.yesAsk : btc5m.noAsk;
        const boost = Math.min(0.045, Math.abs(ind.macdHist) * 0.015 + Math.abs(ind.bbPercentB - 0.5) * 0.04);
        const modelSideProb = Math.min(0.95, (buyYes ? btc5m.modelUpProb : 1 - btc5m.modelUpProb) + boost);
        const rawEdge = modelSideProb - entry;
        const netEdge = rawEdge - MODELED_FEE_PCT;
        if (rawEdge > 0.006) {
          intents.push({
            controllerId: strat.id,
            marketId: btc5m.id,
            action: buyYes ? 'BUY_YES' : 'BUY_NO',
            side: buyYes ? 'YES' : 'NO',
            entryPrice: entry,
            modelProb: modelSideProb,
            marketImpliedProb: entry,
            rawEdgePct: rawEdge,
            netEdgePct: netEdge,
            summary: `Hummingbot MACD-BB V1 ${buyYes ? 'bullish' : 'bearish'} breakout: MACD hist ${ind.macdHist >= 0 ? '+' : ''}${ind.macdHist.toFixed(2)} + Bollinger %B ${(ind.bbPercentB * 100).toFixed(0)}% (width ${ind.bbWidthBps.toFixed(1)} bps).`,
          });
        }
      }
    }

    // 7. Freqtrade Flagship Supertrend + Multi-EMA + Wilder RSI-14 Confluence
    if (strat.id === 'ft_supertrend_rsi' && btc15m && btc15m.secondsRemaining > 40) {
      const emaBull = btc.emaFast > btc.emaSlow;
      const bullSetup = ind.supertrendDir === 1 && emaBull && ind.rsi14 >= 52 && ind.rsi14 <= 74;
      const bearSetup = ind.supertrendDir === -1 && !emaBull && ind.rsi14 <= 48 && ind.rsi14 >= 26;
      if (bullSetup || bearSetup) {
        const buyYes = bullSetup;
        const entry = buyYes ? btc15m.yesAsk : btc15m.noAsk;
        const rsiMomentum = Math.abs(ind.rsi14 - 50) / 500;
        const modelSideProb = Math.min(0.95, (buyYes ? btc15m.modelUpProb : 1 - btc15m.modelUpProb) + 0.014 + rsiMomentum);
        const rawEdge = modelSideProb - entry;
        const netEdge = rawEdge - MODELED_FEE_PCT;
        if (rawEdge > 0.006) {
          intents.push({
            controllerId: strat.id,
            marketId: btc15m.id,
            action: buyYes ? 'BUY_YES' : 'BUY_NO',
            side: buyYes ? 'YES' : 'NO',
            entryPrice: entry,
            modelProb: modelSideProb,
            marketImpliedProb: entry,
            rawEdgePct: rawEdge,
            netEdgePct: netEdge,
            summary: `Freqtrade Supertrend (${ind.supertrendDir > 0 ? 'UP' : 'DOWN'}) + EMA(5/15) alignment with healthy RSI-14 at ${ind.rsi14.toFixed(1)} (not exhausted).`,
          });
        }
      }
    }

    // 8. Hummingbot V2 generic.grid_strike (Bollinger Overshoot Probability Grid)
    if (strat.id === 'hb_grid_strike') {
      for (const m of [btc5m, btc15m]) {
        if (!m || m.secondsRemaining < 35) continue;
        // Look for sharp temporary overshoot against fair value or Bollinger extreme mean reversion
        const extremeLow = ind.bbPercentB <= 0.14 && ind.rsi14 < 36;
        const extremeHigh = ind.bbPercentB >= 0.86 && ind.rsi14 > 64;
        if (extremeLow || extremeHigh) {
          const buyYes = extremeLow; // Fade extreme lower band stretch back to mean
          const entry = buyYes ? m.yesAsk : m.noAsk;
          const modelSideProb = Math.min(0.94, (buyYes ? m.yesMid : m.noMid) + 0.024);
          const rawEdge = modelSideProb - entry;
          const netEdge = rawEdge - MODELED_FEE_PCT;
          if (rawEdge > 0.005) {
            intents.push({
              controllerId: strat.id,
              marketId: m.id,
              action: buyYes ? 'BUY_YES' : 'BUY_NO',
              side: buyYes ? 'YES' : 'NO',
              entryPrice: entry,
              modelProb: modelSideProb,
              marketImpliedProb: entry,
              rawEdgePct: rawEdge,
              netEdgePct: netEdge,
              summary: `Hummingbot Grid Strike leg triggered on ${extremeLow ? 'lower' : 'upper'} Bollinger extreme (%B ${(ind.bbPercentB * 100).toFixed(0)}%, RSI ${ind.rsi14.toFixed(1)}) fading overshoot back toward fair mean.`,
            });
          }
        }
      }
    }

    // 9. Cross-Asset Lead-Lag Scalper (BTC Perp/Spot Impulse -> Lagging Crypto Markets & 15m Window)
    if (strat.id === 'cross_asset_lead_lag' && btcPerp && apex) {
      const ethPerp = perpMarkets.find((p) => p.symbol === 'ETH-PERP');
      const solPerp = perpMarkets.find((p) => p.symbol === 'SOL-PERP');
      const btcImpulse = Math.abs(btcPerp.cvd10sUsd) >= 45_000 && Math.abs(btc.velocityPerSec) >= 5.5;
      const basisLeadBps =
        ethPerp && solPerp
          ? btcPerp.basisBps - (ethPerp.basisBps + solPerp.basisBps) / 2
          : btcPerp.basisBps;

      if (btcImpulse && Math.abs(basisLeadBps) >= 1.2) {
        const buyYes = btcPerp.cvd10sUsd > 0 && btc.velocityPerSec > 0;
        // Prefer lagging crypto event contract or 15m BTC contract (which reprices slower than 5m)
        const target =
          markets.find((m) => m.category === 'Crypto Event' && m.spreadBps <= strat.maxSpreadBps) ??
          btc15m ??
          btc5m;
        if (target && target.secondsRemaining > 22) {
          const entry = buyYes ? target.yesAsk : target.noAsk;
          const baseProb = buyYes ? target.modelUpProb : 1 - target.modelUpProb;
          const leadBoost = Math.min(0.055, Math.abs(basisLeadBps) * 0.008 + Math.abs(btc.velocityPerSec) * 0.0012);
          const modelSideProb = Math.min(0.95, baseProb + leadBoost);
          const rawEdge = modelSideProb - entry;
          const netEdge = rawEdge - MODELED_FEE_PCT;
          if (rawEdge > 0.006) {
            intents.push({
              controllerId: strat.id,
              marketId: target.id,
              action: buyYes ? 'BUY_YES' : 'BUY_NO',
              side: buyYes ? 'YES' : 'NO',
              entryPrice: entry,
              modelProb: modelSideProb,
              marketImpliedProb: entry,
              rawEdgePct: rawEdge,
              netEdgePct: netEdge,
              summary: `Cross-Asset Lead-Lag: BTC 10s CVD ${btcPerp.cvd10sUsd >= 0 ? '+' : '-'}$${Math.round(Math.abs(btcPerp.cvd10sUsd) / 1000)}k leading ETH/SOL basis by ${basisLeadBps >= 0 ? '+' : ''}${basisLeadBps.toFixed(2)} bps — front-running lagging ${target.category} repricing.`,
            });
          }
        }
      }
    }

    // 10. Volatility-Regime Funding Rate Carry & Crowding Fade
    if (strat.id === 'funding_carry_arb' && btcPerp && btc15m && btc15m.secondsRemaining > 45) {
      const extremeFunding = Math.abs(btcPerp.fundingAprPct) >= 24 || Math.abs(btcPerp.basisBps) >= 6.5;
      if (extremeFunding) {
        // Crowded positive funding (>+24% APR) biases contrarian NO fade when RSI is extended; deeply negative biases YES
        const fadeShort = btcPerp.fundingAprPct > 24 || (btcPerp.basisBps > 6.5 && ind.rsi14 > 60);
        const fadeLong = btcPerp.fundingAprPct < -18 || (btcPerp.basisBps < -6.5 && ind.rsi14 < 40);
        if (fadeShort || fadeLong) {
          const buyYes = fadeLong;
          const entry = buyYes ? btc15m.yesAsk : btc15m.noAsk;
          const crowdingBoost = Math.min(0.048, Math.abs(btcPerp.fundingAprPct) * 0.0007 + Math.abs(btcPerp.basisBps) * 0.0025);
          const modelSideProb = Math.min(0.94, (buyYes ? btc15m.modelUpProb : 1 - btc15m.modelUpProb) + crowdingBoost);
          const rawEdge = modelSideProb - entry;
          const netEdge = rawEdge - MODELED_FEE_PCT;
          if (rawEdge > 0.005) {
            intents.push({
              controllerId: strat.id,
              marketId: btc15m.id,
              action: buyYes ? 'BUY_YES' : 'BUY_NO',
              side: buyYes ? 'YES' : 'NO',
              entryPrice: entry,
              modelProb: modelSideProb,
              marketImpliedProb: entry,
              rawEdgePct: rawEdge,
              netEdgePct: netEdge,
              summary: `Funding Carry Fade: BTC-PERP funding ${btcPerp.fundingAprPct >= 0 ? '+' : ''}${btcPerp.fundingAprPct.toFixed(1)}% APR (basis ${btcPerp.basisBps.toFixed(1)} bps) signals overcrowded ${fadeShort ? 'longs' : 'shorts'} — paired with delta-neutral carry.`,
            });
          }
        }
      }
    }

    // 11. Polymarket Pre-Resolution Gamma Scalper (Final 12s–90s near priceToBeat)
    if (strat.id === 'pre_res_gamma_scalp' && btcPerp) {
      for (const m of [btc5m, btc15m]) {
        if (!m || m.priceToBeat <= 0) continue;
        if (m.secondsRemaining < 12 || m.secondsRemaining > 92) continue;
        const distPct = Math.abs(btc.medianPrice - m.priceToBeat) / Math.max(1, btc.medianPrice);
        if (distPct > 0.0018) continue; // Only fire inside the high-gamma pin zone (< 18 bps from strike)

        const cvdBull = btcPerp.cvd10sUsd > 22_000 && btc.velocityPerSec > 2.2;
        const cvdBear = btcPerp.cvd10sUsd < -22_000 && btc.velocityPerSec < -2.2;
        if (!cvdBull && !cvdBear) continue;

        const buyYes = cvdBull;
        const entry = buyYes ? m.yesAsk : m.noAsk;
        const gammaUrgency = (92 - m.secondsRemaining) / 92; // 0..1 higher closer to resolution
        const gammaBoost = Math.min(0.095, 0.03 + gammaUrgency * 0.055);
        const modelSideProb = Math.min(0.96, (buyYes ? m.modelUpProb : 1 - m.modelUpProb) + gammaBoost);
        const rawEdge = modelSideProb - entry;
        const netEdge = rawEdge - MODELED_FEE_PCT;
        if (rawEdge > 0.01) {
          intents.push({
            controllerId: strat.id,
            marketId: m.id,
            action: buyYes ? 'BUY_YES' : 'BUY_NO',
            side: buyYes ? 'YES' : 'NO',
            entryPrice: entry,
            modelProb: modelSideProb,
            marketImpliedProb: entry,
            rawEdgePct: rawEdge,
            netEdgePct: netEdge,
            summary: `Pre-Res Gamma Pin (${m.secondsRemaining}s left, ${(distPct * 10000).toFixed(1)} bps from strike): confirmed CVD ${btcPerp.cvd10sUsd >= 0 ? '+' : '-'}$${Math.round(Math.abs(btcPerp.cvd10sUsd) / 1000)}k + velocity ${btc.velocityPerSec >= 0 ? '+' : ''}${btc.velocityPerSec.toFixed(1)}/s crossing strike.`,
          });
        }
      }
    }
  }

  return intents;
}
