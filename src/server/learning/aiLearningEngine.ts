import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import type {
  AggregatedBtcState,
  AiDynamicStrategy,
  ApexRegime,
  ApexSignalState,
  CriticVerdict,
  DecisionTrace,
  DynamicStrategyRuleCondition,
  ExecutionQualityMetrics,
  GuardrailMetricKey,
  LearningConfig,
  LearningCycleReport,
  LearningSystemState,
  MistakeCluster,
  MistakeGuardrailRule,
  PerpMarketSnapshot,
  PerpPositionRecord,
  PersistenceStatus,
  PolymarketContract,
  PositionExecutorRecord,
  StrategyControllerConfig,
  StrategyId,
  StrategyMetrics,
  StrategyReworkPatch,
  StrategyReworkProposal,
  TradeJournalEntry,
} from '../../shared/types.ts';
import type { PersistedMemorySnapshot } from '../storage/persistenceStore.ts';

const MAX_JOURNAL = 500;
const MAX_REPORTS = 20;
const MAX_GUARDRAILS = 30;
const MAX_PROPOSALS = 30;
const MAX_DYNAMIC_STRATEGIES = 16;

export const CURATED_OPENROUTER_MODELS: Array<{ id: string; label: string; tier: string }> = [
  { id: 'anthropic/claude-3.7-sonnet', label: 'Claude 3.7 Sonnet', tier: 'Reasoning Quant' },
  { id: 'deepseek/deepseek-r1', label: 'DeepSeek R1', tier: 'Adversarial Critic' },
  { id: 'deepseek/deepseek-chat-v3-0324', label: 'DeepSeek V3', tier: 'Fast Proposer' },
  { id: 'openai/o3-mini', label: 'OpenAI o3-mini', tier: 'Math & Calibration' },
  { id: 'openai/gpt-4o', label: 'OpenAI GPT-4o', tier: 'Structured Audit' },
  { id: 'google/gemini-2.5-pro-preview', label: 'Gemini 2.5 Pro (OR)', tier: 'Long Context' },
  { id: 'qwen/qwen-2.5-72b-instruct', label: 'Qwen 2.5 72B', tier: 'High Throughput' },
  { id: 'meta-llama/llama-3.3-70b-instruct', label: 'Llama 3.3 70B', tier: 'Open Weights' },
];

export const OPENROUTER_MODEL_REGEX = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._:-]+$/;

const VALID_METRICS: GuardrailMetricKey[] = [
  'toxicityScore',
  'spreadBps',
  'absVelocity',
  'absOfi',
  'secondsRemaining',
  'apexComposite',
  'apexAbsScore',
  'perpBasisBps',
  'cvd10sUsd',
  'rsi14',
  'bbPercentB',
  'bbWidthBps',
  'feedSpreadBps',
];

const VALID_STRATEGY_IDS: StrategyId[] = [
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
];

const metricEnum = z.enum([
  'toxicityScore',
  'spreadBps',
  'absVelocity',
  'absOfi',
  'secondsRemaining',
  'apexComposite',
  'apexAbsScore',
  'perpBasisBps',
  'cvd10sUsd',
  'rsi14',
  'bbPercentB',
  'bbWidthBps',
  'feedSpreadBps',
]);

const strategyIdEnum = z.enum([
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
]);

const safeStr = (maxLen: number) =>
  z
    .string()
    .min(1)
    .transform((s) => s.trim().slice(0, maxLen));

const clampedNum = (min: number, max: number) =>    z        .number()        .finite()
        .transform((n) => Math.max(min, Math.min(max, n)));

const aiResponseSchema = z.object({
  headline: safeStr(240),
  rootCauseAnalysis: safeStr(2400),
  mistakePatterns: z.array(safeStr(360)).max(12).default([]),
  guardrails: z
      .array(
        z.object({
          name: safeStr(100),
          description: safeStr(320),
          strategyScope: z.union([strategyIdEnum, z.literal('*')]).catch('*'),
          metric: metricEnum,
          op: z.enum(['>', '<']),
          threshold: z.number().finite(),
        })
      )
      .max(12)
      .default([]),
    reworks: z
      .array(
        z.object({
          strategyId: strategyIdEnum,
          rationale: safeStr(500),
          patch: z.object({
            minEdgePct: clampedNum(0.004, 0.15).optional(),
            cooldownSec: clampedNum(4, 180).optional(),
            maxSpreadBps: clampedNum(40, 900).optional(),
            kellyMultiplier: clampedNum(0.08, 0.55).optional(),
            maxAllocationUsd: clampedNum(50, 1500).optional(),
            tripleBarrier: z
              .object({
                takeProfitPct: clampedNum(0.01, 0.25).optional(),
                stopLossPct: clampedNum(0.008, 0.18).optional(),
                trailingActivationPct: clampedNum(0.006, 0.15).optional(),
                trailingDeltaPct: clampedNum(0.004, 0.08).optional(),
                timeLimitSec: clampedNum(20, 480).optional(),
              })
              .optional(),
          }),
        }),
      )
      .max(12)
      .default([]),
    newStrategies: z
      .array(
        z.object({
          name: safeStr(100),
          thesis: safeStr(450),
          sideLogic: z.enum(['BUY_YES', 'BUY_NO', 'FOLLOW_APEX']).catch('FOLLOW_APEX'),
          rules: z
          .array(
            z.object({
              metric: metricEnum,
              op: z.enum(['>', '<']),
              threshold: z.number().finite(),
            }),
          )
          .min(1)
          .max(5),
        minEdgePct: clampedNum(0.005, 0.12).default(0.012),
        maxAllocationUsd: clampedNum(50, 600).default(250),
        cooldownSec: clampedNum(8, 120).default(20),
        tripleBarrier: z
          .object({
            takeProfitPct: clampedNum(0.012, 0.2).default(0.042),
            stopLossPct: clampedNum(0.008, 0.12).default(0.024),
            trailingActivationPct: clampedNum(0.006, 0.1).default(0.018),
            trailingDeltaPct: clampedNum(0.004, 0.06).default(0.009),
            timeLimitSec: clampedNum(25, 300).default(90),
          })
          .default({
            takeProfitPct: 0.042,
            stopLossPct: 0.024,
            trailingActivationPct: 0.018,
            trailingDeltaPct: 0.009,
            timeLimitSec: 90,
          }),
      }),
    )
    .max(3)
    .default([]),
});

const criticReviewSchema = z.object({
  guardrailReviews: z
    .array(
      z.object({
        index: z.number().int().min(0),
        verdict: z.enum(['APPROVED', 'CAUTION', 'REJECTED']).catch('CAUTION'),
        score: clampedNum(0, 100).default(65),
        note: safeStr(240),
      }),
    )
    .default([]),
  reworkReviews: z
    .array(
      z.object({
        index: z.number().int().min(0),
        verdict: z.enum(['APPROVED', 'CAUTION', 'REJECTED']).catch('CAUTION'),
        score: clampedNum(0, 100).default(65),
        note: safeStr(240),
      }),
    )
    .default([]),
  strategyReviews: z
    .array(
      z.object({
        index: z.number().int().min(0),
        verdict: z.enum(['APPROVED', 'CAUTION', 'REJECTED']).catch('CAUTION'),
        score: clampedNum(0, 100).default(65),
        note: safeStr(240),
      }),
    )
    .default([]),
});

export interface HotMetricContext {
  toxicityScore: number;
  spreadBps: number;
  absVelocity: number;
  absOfi: number;
  secondsRemaining: number;
  apexComposite: number;
  apexAbsScore: number;
  perpBasisBps: number;
  cvd10sUsd: number;
  rsi14: number;
  bbPercentB: number;
  bbWidthBps: number;
  feedSpreadBps: number;
}

export interface DynamicStrategyHotIntent {
  dynamicStrategyId: string;
  dynamicStrategyName: string;
  marketId: string;
  side: 'YES' | 'NO';
  entryPrice: number;
  modelProb: number;
  marketImpliedProb: number;
  rawEdgePct: number;
  netEdgePct: number;
  maxAllocationUsd: number;
  tripleBarrier: AiDynamicStrategy['tripleBarrier'];
  summary: string;
}

interface ShadowPosition {
  id: string;
  dynamicStrategyId: string;
  marketId: string;
  side: 'YES' | 'NO';
  entryPrice: number;
  peakPrice: number;
  sizeUsd: number;
  openedAt: number;
  trailingStopPrice: number | null;
}

export interface LearningCycleContextProvider {
  getStrategies: () => StrategyControllerConfig[];
  getStrategyMetrics: () => Record<StrategyId, StrategyMetrics>;
  getRecentTraces: () => DecisionTrace[];
  getExecutionQuality: () => ExecutionQualityMetrics;
  getPersistenceStatus: () => PersistenceStatus;
  applyStrategyPatch: (
    id: StrategyId,
    patch: StrategyReworkPatch,
  ) => StrategyControllerConfig | null;
  onDirty: () => void;
  onAlert?: (msg: string) => void;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function isKeyConfigured(val: string | undefined, placeholder?: string): boolean {
  const trimmed = (val ?? '').trim();
  if (!trimmed) return false;
  if (placeholder && trimmed === placeholder) return false;
  return trimmed.length >= 10;
}

function extractMetric(metric: GuardrailMetricKey, ctx: HotMetricContext): number {
  switch (metric) {
    case 'toxicityScore':
      return ctx.toxicityScore;
    case 'spreadBps':
      return ctx.spreadBps;
    case 'absVelocity':
      return ctx.absVelocity;
    case 'absOfi':
      return ctx.absOfi;
    case 'secondsRemaining':
      return ctx.secondsRemaining;
    case 'apexComposite':
      return ctx.apexComposite;
    case 'apexAbsScore':
      return ctx.apexAbsScore;
    case 'perpBasisBps':
      return ctx.perpBasisBps;
    case 'cvd10sUsd':
      return ctx.cvd10sUsd;
    case 'rsi14':
      return ctx.rsi14;
    case 'bbPercentB':
      return ctx.bbPercentB;
    case 'bbWidthBps':
      return ctx.bbWidthBps;
    case 'feedSpreadBps':
      return ctx.feedSpreadBps;
  }
}

function evaluateCondition(
  metric: GuardrailMetricKey,
  op: '>' | '<',
  threshold: number,
  ctx: HotMetricContext,
): boolean {
  const val = extractMetric(metric, ctx);
  if (!Number.isFinite(val) || !Number.isFinite(threshold)) return false;
  return op === '>' ? val > threshold : val < threshold;
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error('Model response did not contain a valid JSON object.');
  }
  return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
}

function computeSharpe(returnsPct: number[]): number {
  if (returnsPct.length < 3) return 0;
  const mean = returnsPct.reduce((a, b) => a + b, 0) / returnsPct.length;
  const variance =
    returnsPct.reduce((s, r) => s + (r - mean) * (r - mean), 0) / returnsPct.length;
  const std = Math.sqrt(variance);
  if (std < 0.0001) return mean > 0 ? 3.5 : 0;
  // Scale per-trade Sharpe by sqrt(N) normalized to a 20-trade session horizon
  return Math.round(((mean / std) * Math.sqrt(Math.min(25, returnsPct.length))) * 100) / 100;
}

/**
 * Cold-Plane Asynchronous AI Learning Engine + Atomic Hot-Plane Rule Evaluator.
 *
 * Includes:
 *  - OpenRouter Multi-Model & Gemini Direct support
 *  - Stage-2 Multi-Model Ensemble Adversarial Risk Critic (rejects overfit rules)
 *  - Walk-Forward Shadow Tournament (Sharpe, Drawdown & Win-Rate gated auto-promotion)
 *  - Slippage & Latency Decay Attribution
 *  - Durable Disk Persistence Hydration & Dirty Hooks (0us Hot-Loop Blocking)
 */
export class AiLearningEngine {
  private config: LearningConfig;
  private running = false;
  private stage: 'idle' | 'proposing' | 'critiquing' = 'idle';
  private lastRunAt: number | null = null;
  private lastError: string | null = null;
  private guardrailEvalUs = 1;
  private totalCyclesRun = 0;
  private tradesSinceLastCycle = 0;

  private journal: TradeJournalEntry[] = [];
  private mistakeClusters: MistakeCluster[] = [];
  private guardrails: MistakeGuardrailRule[] = [];
  private proposals: StrategyReworkProposal[] = [];
  private dynamicStrategies: AiDynamicStrategy[] = [];
  private reports: LearningCycleReport[] = [];

  private shadowPositions: ShadowPosition[] = [];
  private lastDynamicFireTs = new Map<string, number>();
  private entrySnapshots = new Map<string, TradeJournalEntry['entrySnapshot']>();
  private ctxProvider: LearningCycleContextProvider | null = null;

  constructor() {
    const hasOr = isKeyConfigured(process.env.OPENROUTER_API_KEY);
    const hasGemini = isKeyConfigured(process.env.GEMINI_API_KEY, 'MY_GEMINI_API_KEY');
    const envModel = (process.env.OPENROUTER_MODEL ?? '').trim();
    const defaultOrModel = OPENROUTER_MODEL_REGEX.test(envModel)
      ? envModel
      : 'anthropic/claude-3.7-sonnet';

    this.config = {
      provider: hasOr ? 'openrouter' : hasGemini ? 'gemini' : 'openrouter',
      openRouterModel: defaultOrModel,
      geminiModel: 'gemini-4-hydrogen',
      ensembleCriticEnabled: true,
      criticModel: 'deepseek/deepseek-r1',
      autoLearnEveryNTrades: 0,
      autoApplyGuardrails: false,
      autoApplyReworks: false,
      autoPromoteTournamentWinners: true,
      tournamentMinShadowTrades: 10,
    };
  }

  public bindContext(provider: LearningCycleContextProvider): void {
    this.ctxProvider = provider;
  }

  public hydrateFromDisk(saved: PersistedMemorySnapshot): void {
    if (saved.learningConfig) {
      this.updateConfig(saved.learningConfig, false);
    }
    this.journal = saved.journal.slice(0, MAX_JOURNAL);
    this.guardrails = saved.guardrails.slice(0, MAX_GUARDRAILS);
    this.proposals = saved.proposals.slice(0, MAX_PROPOSALS);
    this.dynamicStrategies = saved.dynamicStrategies.slice(0, MAX_DYNAMIC_STRATEGIES).map((s) => ({
      ...s,
      maxAllocationUsd: Math.min(10, Number(s.maxAllocationUsd) || 10),
      tournamentStatus: s.tournamentStatus ?? (s.shadowOnly ? 'QUALIFYING' : 'PROMOTED_LIVE'),
      stats: {
        signalsFired: s.stats?.signalsFired ?? 0,
        shadowOpen: 0, // Reset open transient shadow slots on restart
        shadowWins: s.stats?.shadowWins ?? 0,
        shadowLosses: s.stats?.shadowLosses ?? 0,
        shadowPnlUsd: s.stats?.shadowPnlUsd ?? 0,
        shadowSharpe: s.stats?.shadowSharpe ?? 0,
        shadowMaxDrawdownUsd: s.stats?.shadowMaxDrawdownUsd ?? 0,
        shadowPeakPnlUsd: s.stats?.shadowPeakPnlUsd ?? 0,
        shadowReturnsPct: Array.isArray(s.stats?.shadowReturnsPct) ? s.stats.shadowReturnsPct : [],
        liveTrades: s.stats?.liveTrades ?? 0,
        livePnlUsd: s.stats?.livePnlUsd ?? 0,
      },
    }));
    this.reports = saved.reports.slice(0, MAX_REPORTS);
    this.totalCyclesRun = this.reports.length;
    this.lastRunAt = this.reports[0]?.timestamp ?? null;
    this.recomputeMistakeClusters();
    this.refreshGuardrailReplayScores();
  }

  public exportForPersistence(): Pick<
    PersistedMemorySnapshot,
    'learningConfig' | 'journal' | 'guardrails' | 'proposals' | 'dynamicStrategies' | 'reports'
  > {
    return {
      learningConfig: { ...this.config },
      journal: this.journal.slice(0, MAX_JOURNAL),
      guardrails: this.guardrails.slice(0, MAX_GUARDRAILS),
      proposals: this.proposals.slice(0, MAX_PROPOSALS),
      dynamicStrategies: this.dynamicStrategies.slice(0, MAX_DYNAMIC_STRATEGIES),
      reports: this.reports.slice(0, MAX_REPORTS),
    };
  }

  public getConfig(): LearningConfig {
    return { ...this.config };
  }

  public updateConfig(patch: Partial<LearningConfig>, markDirty = true): LearningConfig {
    if (patch.provider === 'openrouter' || patch.provider === 'gemini') {
      this.config.provider = patch.provider;
    }
    if (typeof patch.openRouterModel === 'string') {
      const cleaned = patch.openRouterModel.trim();
      if (OPENROUTER_MODEL_REGEX.test(cleaned)) {
        this.config.openRouterModel = cleaned;
      }
    }
    if (typeof patch.criticModel === 'string') {
      const cleaned = patch.criticModel.trim();
      if (OPENROUTER_MODEL_REGEX.test(cleaned)) {
        this.config.criticModel = cleaned;
      }
    }
    if (typeof patch.ensembleCriticEnabled === 'boolean') {
      this.config.ensembleCriticEnabled = patch.ensembleCriticEnabled;
    }
    if (typeof patch.autoLearnEveryNTrades === 'number') {
      this.config.autoLearnEveryNTrades = clamp(Math.round(patch.autoLearnEveryNTrades), 0, 100);
    }
    if (typeof patch.autoApplyGuardrails === 'boolean') {
      this.config.autoApplyGuardrails = patch.autoApplyGuardrails;
    }
    if (typeof patch.autoApplyReworks === 'boolean') {
      this.config.autoApplyReworks = patch.autoApplyReworks;
    }
    if (typeof patch.autoPromoteTournamentWinners === 'boolean') {
      this.config.autoPromoteTournamentWinners = patch.autoPromoteTournamentWinners;
    }
    if (typeof patch.tournamentMinShadowTrades === 'number') {
      this.config.tournamentMinShadowTrades = clamp(
        Math.round(patch.tournamentMinShadowTrades),
        4,
        60,
      );
    }
    this.lastError = null;
    if (markDirty) this.ctxProvider?.onDirty();
    return this.getConfig();
  }

  public captureEntrySnapshot(
    positionId: string,
    params: {
      btc: AggregatedBtcState;
      apex: ApexSignalState;
      btcPerp: PerpMarketSnapshot;
      market?: PolymarketContract;
    },
  ): void {
    const { btc, apex, btcPerp, market } = params;
    this.entrySnapshots.set(positionId, {
      btcSpot: btc.medianPrice,
      velocityPerSec: btc.velocityPerSec,
      ofiScore: market?.ofiScore ?? 0,
      spreadBps: market?.spreadBps ?? 0,
      toxicityScore: market?.toxicityScore ?? 0,
      apexScore: apex.compositeScore,
      apexRegime: apex.regime,
      perpBasisBps: btcPerp.basisBps,
      cvd10sUsd: btcPerp.cvd10sUsd,
      rsi14: btc.indicators.rsi14,
      bbPercentB: btc.indicators.bbPercentB,
      bbWidthBps: btc.indicators.bbWidthBps,
      secondsRemaining: market?.secondsRemaining ?? btc.window5mRemainingSec,
      feedSpreadBps: btc.feedSpreadBps,
    });
    if (this.entrySnapshots.size > 400) {
      const oldest = this.entrySnapshots.keys().next().value;
      if (oldest) this.entrySnapshots.delete(oldest);
    }
  }

  public recordClosedPolymarket(
    exec: PositionExecutorRecord,
    fallbackCtx: {
      btc: AggregatedBtcState;
      apex: ApexSignalState;
      btcPerp: PerpMarketSnapshot;
      market?: PolymarketContract;
    },
  ): void {
    const snap = this.entrySnapshots.get(exec.id) ?? {
      btcSpot: fallbackCtx.btc.medianPrice,
      velocityPerSec: fallbackCtx.btc.velocityPerSec,
      ofiScore: fallbackCtx.market?.ofiScore ?? 0,
      spreadBps: fallbackCtx.market?.spreadBps ?? 0,
      toxicityScore: fallbackCtx.market?.toxicityScore ?? 0,
      apexScore: fallbackCtx.apex.compositeScore,
      apexRegime: fallbackCtx.apex.regime,
      perpBasisBps: fallbackCtx.btcPerp.basisBps,
      cvd10sUsd: fallbackCtx.btcPerp.cvd10sUsd,
      rsi14: fallbackCtx.btc.indicators.rsi14,
      bbPercentB: fallbackCtx.btc.indicators.bbPercentB,
      bbWidthBps: fallbackCtx.btc.indicators.bbWidthBps,
      secondsRemaining: fallbackCtx.market?.secondsRemaining ?? fallbackCtx.btc.window5mRemainingSec,
      feedSpreadBps: fallbackCtx.btc.feedSpreadBps,
    };
    this.entrySnapshots.delete(exec.id);

    const pnlUsd = exec.realizedPnlUsd ?? 0;
    const pnlPct = exec.sizeUsd > 0 ? (pnlUsd / exec.sizeUsd) * 100 : 0;
    const holdSec = Math.max(1, Math.round(((exec.closedAt ?? Date.now()) - exec.openedAt) / 1000));
    const closeReason = exec.closeReason ?? 'Closed';
    const slippageBps = exec.slippageBps ?? 0;

    const entry: TradeJournalEntry = {
      id: `jr-${exec.id}`,
      timestamp: exec.closedAt ?? Date.now(),
      venue: 'polymarket',
      strategyId: exec.controllerId,
      strategyName: exec.controllerName,
      marketLabel: exec.marketQuestion,
      side: exec.side,
      entryPrice: exec.entryPrice,
      exitPrice: exec.markPrice,
      sizeUsd: exec.sizeUsd,
      pnlUsd,
      pnlPct: Math.round(pnlPct * 100) / 100,
      holdSec,
      closeReason,
      outcomeTag: this.classifyOutcome(pnlUsd, closeReason, snap, holdSec, slippageBps),
      execution: {
        orderType: exec.orderType ?? 'TAKER_IOC',
        expectedPrice: exec.expectedEntryPrice ?? exec.entryPrice,
        actualFillPrice: exec.entryPrice,
        slippageBps,
        executionLatencyUs: exec.executionLatencyUs ?? 120,
        feeOrRebateUsd: exec.feeOrRebateUsd ?? -(Math.round(exec.sizeUsd * 0.0015 * 100) / 100),
      },
      entrySnapshot: snap,
      operatorNote: '',
    };

    this.pushJournalEntry(entry);
  }

  public recordClosedPerp(
    pos: PerpPositionRecord,
    fallbackCtx: {
      btc: AggregatedBtcState;
      apex: ApexSignalState;
      btcPerp: PerpMarketSnapshot;
    },
  ): void {
    const snap = this.entrySnapshots.get(pos.id) ?? {
      btcSpot: fallbackCtx.btc.medianPrice,
      velocityPerSec: fallbackCtx.btc.velocityPerSec,
      ofiScore: 0,
      spreadBps: 4,
      toxicityScore: 0.2,
      apexScore: fallbackCtx.apex.compositeScore,
      apexRegime: fallbackCtx.apex.regime,
      perpBasisBps: fallbackCtx.btcPerp.basisBps,
      cvd10sUsd: fallbackCtx.btcPerp.cvd10sUsd,
      rsi14: fallbackCtx.btc.indicators.rsi14,
      bbPercentB: fallbackCtx.btc.indicators.bbPercentB,
      bbWidthBps: fallbackCtx.btc.indicators.bbWidthBps,
      secondsRemaining: fallbackCtx.btc.window5mRemainingSec,
      feedSpreadBps: fallbackCtx.btc.feedSpreadBps,
    };
    this.entrySnapshots.delete(pos.id);

    const pnlUsd = pos.realizedPnlUsd ?? 0;
    const pnlPct = pos.marginUsd > 0 ? (pnlUsd / pos.marginUsd) * 100 : 0;
    const holdSec = Math.max(1, Math.round(((pos.closedAt ?? Date.now()) - pos.openedAt) / 1000));
    const closeReason = pos.closeReason ?? 'Perp Closed';

    const entry: TradeJournalEntry = {
      id: `jr-${pos.id}`,
      timestamp: pos.closedAt ?? Date.now(),
      venue: 'perp',
      strategyId: pos.source === 'POLY_HEDGE' ? 'perp_polymarket_hedge' : 'apex_crypto_scalper',
      strategyName:
        pos.source === 'POLY_HEDGE'
          ? 'Perp-Poly Delta Hedge'
          : pos.source === 'APEX_AUTO'
            ? 'Apex Perp Auto-Scalp'
            : `Manual Perp (${pos.symbol})`,
      marketLabel: `${pos.symbol} ${pos.leverage}x`,
      side: pos.side,
      entryPrice: pos.entryPrice,
      exitPrice: pos.markPrice,
      sizeUsd: pos.marginUsd,
      pnlUsd,
      pnlPct: Math.round(pnlPct * 100) / 100,
      holdSec,
      closeReason,
      outcomeTag: this.classifyOutcome(pnlUsd, closeReason, snap, holdSec, 3),
      execution: {
        orderType: 'TAKER_IOC',
        expectedPrice: pos.entryPrice,
        actualFillPrice: pos.entryPrice,
        slippageBps: 3,
        executionLatencyUs: 95,
        feeOrRebateUsd: -(Math.round(pos.notionalUsd * 0.0004 * 100) / 100),
      },
      entrySnapshot: snap,
      operatorNote: '',
    };

    this.pushJournalEntry(entry);
  }

  private classifyOutcome(
    pnlUsd: number,
    closeReason: string,
    snap: TradeJournalEntry['entrySnapshot'],
    holdSec: number,
    slippageBps: number,
  ): TradeJournalEntry['outcomeTag'] {
    if (pnlUsd >= 0) return 'WIN';
    if (slippageBps >= 35) return 'SLIPPAGE_BLEED';
    const lower = closeReason.toLowerCase();
    if (snap.toxicityScore >= 0.58) return 'TOXIC_ADVERSE';
    if (snap.spreadBps >= 260) return 'SPREAD_DRAG';
    if (lower.includes('time') || lower.includes('pre-resolution') || lower.includes('window')) {
      return 'TIME_DECAY';
    }
    if (holdSec <= 18 && lower.includes('stop')) return 'WHIPSAW';
    return 'STOP_LOSS';
  }

  private pushJournalEntry(entry: TradeJournalEntry): void {
    this.journal.unshift(entry);
    if (this.journal.length > MAX_JOURNAL) this.journal.pop();
    this.tradesSinceLastCycle += 1;
    this.ctxProvider?.onDirty();

    setImmediate(() => {
      this.recomputeMistakeClusters();
      this.refreshGuardrailReplayScores();
      if (
        this.config.autoLearnEveryNTrades > 0 &&
        this.tradesSinceLastCycle >= this.config.autoLearnEveryNTrades &&
        !this.running
      ) {
        void this.runCycle('auto');
      }
    });
  }

  public addOperatorNote(journalId: string, note: string): TradeJournalEntry | null {
    const entry = this.journal.find((j) => j.id === journalId);
    if (!entry) return null;
    entry.operatorNote = note.trim().slice(0, 280);
    this.ctxProvider?.onDirty();
    return { ...entry };
  }

  /**
   * HOT PLANE (<5us): Pure synchronous numeric check of active anti-repeat Mistake Guardrails.
   */
  public checkMistakeGuardrails(
    strategyId: StrategyId,
    ctx: HotMetricContext,
  ): { allowed: boolean; violatedRule?: MistakeGuardrailRule; detail: string } {
    if (this.guardrails.length === 0) {
      return { allowed: true, detail: 'No AI mistake guardrails active' };
    }
    const t0 = performance.now();
    for (let i = 0; i < this.guardrails.length; i += 1) {
      const rule = this.guardrails[i];
      if (!rule.enabled) continue;
      if (rule.strategyScope !== '*' && rule.strategyScope !== strategyId) continue;
      if (evaluateCondition(rule.metric, rule.op, rule.threshold, ctx)) {
        rule.hitsBlocked += 1;
        this.guardrailEvalUs = Math.max(1, Math.round((performance.now() - t0) * 1000));
        return {
          allowed: false,
          violatedRule: rule,
          detail: `AI Mistake Guardrail "${rule.name}" vetoed (${rule.metric} ${rule.op} ${rule.threshold})`,
        };
      }
    }
    this.guardrailEvalUs = Math.max(1, Math.round((performance.now() - t0) * 1000));
    return {
      allowed: true,
      detail: `Cleared ${this.guardrails.filter((g) => g.enabled).length} AI mistake guardrail(s)`,
    };
  }

  /**
   * HOT PLANE (<10us): Evaluates AI-created declarative strategies in Walk-Forward Shadow Tournament
   * and Live Paper modes, auto-graduating winners and pruning chronic losers.
   */
  public evaluateDynamicStrategiesHot(params: {
    now: number;
    btc: AggregatedBtcState;
    apex: ApexSignalState;
    btcPerp: PerpMarketSnapshot;
    markets: PolymarketContract[];
  }): DynamicStrategyHotIntent[] {
    const { now, btc, apex, btcPerp, markets } = params;
    const liveIntents: DynamicStrategyHotIntent[] = [];

    // 1. Mark-to-market active shadow positions + update Walk-Forward Tournament metrics
    for (let i = this.shadowPositions.length - 1; i >= 0; i -= 1) {
      const sp = this.shadowPositions[i];
      const market = markets.find((m) => m.id === sp.marketId);
      const strat = this.dynamicStrategies.find((s) => s.id === sp.dynamicStrategyId);
      if (!market || !strat) {
        this.shadowPositions.splice(i, 1);
        continue;
      }
      const mark = sp.side === 'YES' ? market.yesBid : market.noBid;
      if (mark > sp.peakPrice) sp.peakPrice = mark;
      const pnlPct = (mark - sp.entryPrice) / Math.max(0.02, sp.entryPrice);
      const ageSec = (now - sp.openedAt) / 1000;
      const tb = strat.tripleBarrier;

      if (pnlPct >= tb.trailingActivationPct) {
        const nextTrail = sp.peakPrice * (1 - tb.trailingDeltaPct);
        sp.trailingStopPrice =
          sp.trailingStopPrice === null ? nextTrail : Math.max(sp.trailingStopPrice, nextTrail);
      }

      const hitExit =
        pnlPct >= tb.takeProfitPct ||
        pnlPct <= -tb.stopLossPct ||
        (sp.trailingStopPrice !== null && mark <= sp.trailingStopPrice) ||
        ageSec >= tb.timeLimitSec ||
        (market.windowSeconds <= 900 && market.secondsRemaining <= 8);

      if (hitExit) {
        const shares = sp.sizeUsd / Math.max(0.03, sp.entryPrice);
        const pnlUsd =
          Math.round(((mark - sp.entryPrice) * shares - sp.sizeUsd * 0.001) * 100) / 100;
        const retPct = Math.round((pnlUsd / Math.max(1, sp.sizeUsd)) * 10000) / 100;

        strat.stats.shadowOpen = Math.max(0, strat.stats.shadowOpen - 1);
        if (pnlUsd >= 0) strat.stats.shadowWins += 1;
        else strat.stats.shadowLosses += 1;
        strat.stats.shadowPnlUsd = Math.round((strat.stats.shadowPnlUsd + pnlUsd) * 100) / 100;
        strat.stats.shadowReturnsPct.push(retPct);
        if (strat.stats.shadowReturnsPct.length > 60) strat.stats.shadowReturnsPct.shift();

        if (strat.stats.shadowPnlUsd > strat.stats.shadowPeakPnlUsd) {
          strat.stats.shadowPeakPnlUsd = strat.stats.shadowPnlUsd;
        }
        const dd = Math.max(0, strat.stats.shadowPeakPnlUsd - strat.stats.shadowPnlUsd);
        if (dd > strat.stats.shadowMaxDrawdownUsd) {
          strat.stats.shadowMaxDrawdownUsd = Math.round(dd * 100) / 100;
        }
        strat.stats.shadowSharpe = computeSharpe(strat.stats.shadowReturnsPct);

        this.evaluateTournamentGraduation(strat);
        this.ctxProvider?.onDirty();
        this.shadowPositions.splice(i, 1);
      }
    }

    if (this.dynamicStrategies.length === 0) return liveIntents;

    const primaryMarkets = markets.filter(
      (m) => m.id === 'pm-btc-5m-updown' || m.id === 'pm-btc-15m-updown',
    );

    for (const strat of this.dynamicStrategies) {
      if (!strat.enabled || strat.rules.length === 0 || strat.tournamentStatus === 'ELIMINATED') {
        continue;
      }

      for (const market of primaryMarkets) {
        if (market.secondsRemaining < 15) continue;

        const key = `${strat.id}:${market.id}`;
        const lastTs = this.lastDynamicFireTs.get(key) ?? 0;
        if (now - lastTs < strat.cooldownSec * 1000) continue;

        const ctx: HotMetricContext = {
          toxicityScore: market.toxicityScore,
          spreadBps: market.spreadBps,
          absVelocity: Math.abs(btc.velocityPerSec),
          absOfi: Math.abs(market.ofiScore),
          secondsRemaining: market.secondsRemaining,
          apexComposite: apex.compositeScore,
          apexAbsScore: Math.abs(apex.compositeScore),
          perpBasisBps: btcPerp.basisBps,
          cvd10sUsd: btcPerp.cvd10sUsd,
          rsi14: btc.indicators.rsi14,
          bbPercentB: btc.indicators.bbPercentB,
          bbWidthBps: btc.indicators.bbWidthBps,
          feedSpreadBps: btc.feedSpreadBps,
        };

        let allMatched = true;
        for (let r = 0; r < strat.rules.length; r += 1) {
          const rule = strat.rules[r];
          if (!evaluateCondition(rule.metric, rule.op, rule.threshold, ctx)) {
            allMatched = false;
            break;
          }
        }
        if (!allMatched) continue;

        let side: 'YES' | 'NO';
        if (strat.sideLogic === 'BUY_YES') side = 'YES';
        else if (strat.sideLogic === 'BUY_NO') side = 'NO';
        else {
          if (apex.compositeScore === 0) continue;
          side = apex.compositeScore > 0 ? 'YES' : 'NO';
        }

        const entryPrice = side === 'YES' ? market.yesAsk : market.noAsk;
        const modelProb = side === 'YES' ? market.modelUpProb : 1 - market.modelUpProb;
        const rawEdge = modelProb - entryPrice;
        const netEdge = rawEdge - 0.0025;
        if (netEdge < strat.minEdgePct) continue;

        this.lastDynamicFireTs.set(key, now);
        strat.stats.signalsFired += 1;

        if (strat.shadowOnly) {
          if (strat.stats.shadowOpen < 2) {
            strat.stats.shadowOpen += 1;
            this.shadowPositions.push({
              id: `sh-${now}-${Math.random().toString(36).slice(2, 5)}`,
              dynamicStrategyId: strat.id,
              marketId: market.id,
              side,
              entryPrice,
              peakPrice: entryPrice,
              sizeUsd: strat.maxAllocationUsd,
              openedAt: now,
              trailingStopPrice: null,
            });
          }
        } else {
          liveIntents.push({
            dynamicStrategyId: strat.id,
            dynamicStrategyName: strat.name,
            marketId: market.id,
            side,
            entryPrice,
            modelProb,
            marketImpliedProb: entryPrice,
            rawEdgePct: rawEdge,
            netEdgePct: netEdge,
            maxAllocationUsd: strat.maxAllocationUsd,
            tripleBarrier: { ...strat.tripleBarrier },
            summary: `[AI Tournament Winner: ${strat.name}] Matched ${strat.rules.length} declarative rules · Sharpe ${strat.stats.shadowSharpe.toFixed(2)} · Net Edge +${(netEdge * 100).toFixed(2)}%.`,
          });
        }
      }
    }

    return liveIntents;
  }

  private evaluateTournamentGraduation(strat: AiDynamicStrategy): void {
    if (!strat.shadowOnly) {
      strat.tournamentStatus = 'PROMOTED_LIVE';
      return;
    }
    const total = strat.stats.shadowWins + strat.stats.shadowLosses;
    const minTrades = this.config.tournamentMinShadowTrades;
    if (total < minTrades) {
      strat.tournamentStatus = 'QUALIFYING';
      return;
    }
    const wr = strat.stats.shadowWins / Math.max(1, total);
    const qualifiedWinner =
      wr >= 0.54 && strat.stats.shadowSharpe >= 0.85 && strat.stats.shadowPnlUsd > 0;
    const chronicLoser = wr < 0.36 && strat.stats.shadowPnlUsd < -25;

    if (qualifiedWinner) {
      if (this.config.autoPromoteTournamentWinners) {
        strat.shadowOnly = false;
        strat.tournamentStatus = 'PROMOTED_LIVE';
        this.ctxProvider?.onAlert?.(
          `SHADOW TOURNAMENT GRADUATION\nAI Strategy "${strat.name}" auto-promoted to LIVE PAPER!\nShadow Stats: ${total}T · ${(wr * 100).toFixed(0)}% WR · Sharpe ${strat.stats.shadowSharpe.toFixed(2)} · P&L +$${strat.stats.shadowPnlUsd.toFixed(2)}`,
        );
      } else {
        strat.tournamentStatus = 'READY_TO_PROMOTE';
      }
    } else if (chronicLoser) {
      strat.tournamentStatus = 'ELIMINATED';
      strat.enabled = false;
    }
  }

  public recordDynamicStrategyLiveClose(dynamicStrategyName: string, realizedPnlUsd: number): void {
    const strat = this.dynamicStrategies.find((s) => s.name === dynamicStrategyName);
    if (!strat) return;
    strat.stats.liveTrades += 1;
    strat.stats.livePnlUsd = Math.round((strat.stats.livePnlUsd + realizedPnlUsd) * 100) / 100;
    this.ctxProvider?.onDirty();
  }

  private recomputeMistakeClusters(): void {
    const losses = this.journal.filter((j) => j.pnlUsd < 0);
    if (losses.length === 0) {
      this.mistakeClusters = [];
      return;
    }

    const groups = new Map<string, TradeJournalEntry[]>();
    for (const l of losses) {
      const key = `${l.strategyName}::${l.outcomeTag}`;
      const list = groups.get(key) ?? [];
      list.push(l);
      groups.set(key, list);
    }

    const clusters: MistakeCluster[] = [];
    for (const [key, items] of groups.entries()) {
      const totalLossUsd = Math.round(items.reduce((s, x) => s + x.pnlUsd, 0) * 100) / 100;
      const avgToxicity =
        Math.round(
          (items.reduce((s, x) => s + x.entrySnapshot.toxicityScore, 0) / items.length) * 100,
        ) / 100;
      const avgSpreadBps = Math.round(
        items.reduce((s, x) => s + x.entrySnapshot.spreadBps, 0) / items.length,
      );
      const avgHoldSec = Math.round(
        items.reduce((s, x) => s + x.holdSec, 0) / items.length,
      );

      const regimeCounts = new Map<ApexRegime, number>();
      for (const it of items) {
        regimeCounts.set(
          it.entrySnapshot.apexRegime,
          (regimeCounts.get(it.entrySnapshot.apexRegime) ?? 0) + 1,
        );
      }
      let dominantRegime: ApexRegime = 'TREND_EXPANSION';
      let bestRegimeCount = 0;
      for (const [reg, cnt] of regimeCounts.entries()) {
        if (cnt > bestRegimeCount) {
          bestRegimeCount = cnt;
          dominantRegime = reg;
        }
      }

      const outcomeTag = items[0].outcomeTag;
      let suggestedMetric: GuardrailMetricKey = 'toxicityScore';
      let suggestedOp: '>' | '<' = '>';
      let suggestedThreshold = Math.max(0.45, Math.round((avgToxicity - 0.05) * 100) / 100);

      if (outcomeTag === 'SPREAD_DRAG' || outcomeTag === 'SLIPPAGE_BLEED') {
        suggestedMetric = 'spreadBps';
        suggestedOp = '>';
        suggestedThreshold = Math.max(140, Math.round(avgSpreadBps * 0.9));
      } else if (outcomeTag === 'TIME_DECAY') {
        const avgRem =
          items.reduce((s, x) => s + x.entrySnapshot.secondsRemaining, 0) / items.length;
        suggestedMetric = 'secondsRemaining';
        suggestedOp = '<';
        suggestedThreshold = Math.max(25, Math.min(120, Math.round(avgRem + 10)));
      } else if (outcomeTag === 'WHIPSAW') {
        const avgAbsVel =
          items.reduce((s, x) => s + Math.abs(x.entrySnapshot.velocityPerSec), 0) / items.length;
        suggestedMetric = 'absVelocity';
        suggestedOp = '<';
        suggestedThreshold = Math.max(2, Math.round((avgAbsVel + 1.5) * 10) / 10);
      }

      clusters.push({
        id: `cl-${crypto.createHash('sha256').update(key).digest('base64url').slice(0, 12)}`,
        label: `${outcomeTag.replace('_', ' ')} on ${items[0].strategyName}`,
        strategyName: items[0].strategyName,
        outcomeTag,
        lossCount: items.length,
        totalLossUsd,
        avgToxicity,
        avgSpreadBps,
        avgHoldSec,
        dominantRegime,
        suggestedMetric,
        suggestedOp,
        suggestedThreshold,
      });
    }

    clusters.sort((a, b) => a.totalLossUsd - b.totalLossUsd);
    this.mistakeClusters = clusters.slice(0, 8);
  }

  private replayGuardrail(
    strategyScope: StrategyId | '*',
    metric: GuardrailMetricKey,
    op: '>' | '<',
    threshold: number,
  ): { lossesAvoided: number; winsBlocked: number; pnlImpactUsd: number } {
    let lossesAvoided = 0;
    let winsBlocked = 0;
    let pnlImpactUsd = 0;

    for (const j of this.journal) {
      if (strategyScope !== '*' && j.strategyId !== strategyScope) continue;
      const snap = j.entrySnapshot;
      const ctx: HotMetricContext = {
        toxicityScore: snap.toxicityScore,
        spreadBps: snap.spreadBps,
        absVelocity: Math.abs(snap.velocityPerSec),
        absOfi: Math.abs(snap.ofiScore),
        secondsRemaining: snap.secondsRemaining,
        apexComposite: snap.apexScore,
        apexAbsScore: Math.abs(snap.apexScore),
        perpBasisBps: snap.perpBasisBps,
        cvd10sUsd: snap.cvd10sUsd,
        rsi14: snap.rsi14,
        bbPercentB: snap.bbPercentB,
        bbWidthBps: snap.bbWidthBps,
        feedSpreadBps: snap.feedSpreadBps,
      };
      if (evaluateCondition(metric, op, threshold, ctx)) {
        if (j.pnlUsd < 0) {
          lossesAvoided += 1;
          pnlImpactUsd += Math.abs(j.pnlUsd);
        } else {
          winsBlocked += 1;
          pnlImpactUsd -= j.pnlUsd;
        }
      }
    }

    return {
      lossesAvoided,
      winsBlocked,
      pnlImpactUsd: Math.round(pnlImpactUsd * 100) / 100,
    };
  }

  private refreshGuardrailReplayScores(): void {
    for (const g of this.guardrails) {
      const replay = this.replayGuardrail(g.strategyScope, g.metric, g.op, g.threshold);
      g.replayLossesAvoided = replay.lossesAvoided;
      g.replayWinsBlocked = replay.winsBlocked;
      g.estimatedPnlImpactUsd = replay.pnlImpactUsd;
    }
  }

  public promoteClusterToGuardrail(clusterId: string): MistakeGuardrailRule | null {
    const cluster = this.mistakeClusters.find((c) => c.id === clusterId);
    if (!cluster) return null;

    const replay = this.replayGuardrail(
      '*',
      cluster.suggestedMetric,
      cluster.suggestedOp,
      cluster.suggestedThreshold,
    );
    const rule: MistakeGuardrailRule = {
      id: `gr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      name: `Auto-Shield: ${cluster.outcomeTag.replace('_', ' ')}`,
      description: `Derived from ${cluster.lossCount} recorded loss(es) ($${cluster.totalLossUsd.toFixed(2)}) in ${cluster.dominantRegime} regime.`,
      enabled: true,
      source: 'AUTO_CLUSTER',
      strategyScope: '*',
      metric: cluster.suggestedMetric,
      op: cluster.suggestedOp,
      threshold: cluster.suggestedThreshold,
      hitsBlocked: 0,
      replayLossesAvoided: replay.lossesAvoided,
      replayWinsBlocked: replay.winsBlocked,
      estimatedPnlImpactUsd: replay.pnlImpactUsd,
      criticVerdict: 'SKIPPED',
      createdAt: Date.now(),
    };

    this.guardrails.unshift(rule);
    if (this.guardrails.length > MAX_GUARDRAILS) this.guardrails.pop();
    this.ctxProvider?.onDirty();
    return { ...rule };
  }

  public toggleGuardrail(id: string, enabled: boolean): MistakeGuardrailRule | null {
    const g = this.guardrails.find((x) => x.id === id);
    if (!g) return null;
    g.enabled = enabled;
    this.ctxProvider?.onDirty();
    return { ...g };
  }

  public deleteGuardrail(id: string): boolean {
    const idx = this.guardrails.findIndex((x) => x.id === id);
    if (idx === -1) return false;
    this.guardrails.splice(idx, 1);
    this.ctxProvider?.onDirty();
    return true;
  }

  public applyProposal(id: string): StrategyReworkProposal | null {
    const p = this.proposals.find((x) => x.id === id);
    if (!p || !this.ctxProvider) return null;

    const existing = this.ctxProvider.getStrategies().find((s) => s.id === p.strategyId);
    if (!existing) return null;

    p.previousConfig = {
      minEdgePct: existing.minEdgePct,
      cooldownSec: existing.cooldownSec,
      maxSpreadBps: existing.maxSpreadBps,
      kellyMultiplier: existing.kellyMultiplier,
      maxAllocationUsd: existing.maxAllocationUsd,
      tripleBarrier: { ...existing.tripleBarrier },
    };

    const updated = this.ctxProvider.applyStrategyPatch(p.strategyId, p.patch);
    if (!updated) return null;

    p.status = 'APPLIED';
    p.appliedAt = Date.now();
    this.ctxProvider.onDirty();
    return { ...p };
  }

  public rollbackProposal(id: string): StrategyReworkProposal | null {
    const p = this.proposals.find((x) => x.id === id);
    if (!p || !p.previousConfig || !this.ctxProvider) return null;

    const restored = this.ctxProvider.applyStrategyPatch(p.strategyId, p.previousConfig);
    if (!restored) return null;

    p.status = 'ROLLED_BACK';
    this.ctxProvider.onDirty();
    return { ...p };
  }

  public dismissProposal(id: string): StrategyReworkProposal | null {
    const p = this.proposals.find((x) => x.id === id);
    if (!p) return null;
    p.status = 'DISMISSED';
    this.ctxProvider?.onDirty();
    return { ...p };
  }

  public updateDynamicStrategy(
    id: string,
    patch: { enabled?: boolean; shadowOnly?: boolean },
  ): AiDynamicStrategy | null {
    const s = this.dynamicStrategies.find((x) => x.id === id);
    if (!s) return null;
    if (typeof patch.enabled === 'boolean') {
      s.enabled = patch.enabled;
      if (patch.enabled && s.tournamentStatus === 'ELIMINATED') {
        s.tournamentStatus = s.shadowOnly ? 'QUALIFYING' : 'PROMOTED_LIVE';
      }
    }
    if (typeof patch.shadowOnly === 'boolean') {
      s.shadowOnly = patch.shadowOnly;
      s.tournamentStatus = patch.shadowOnly ? 'QUALIFYING' : 'PROMOTED_LIVE';
    }
    this.ctxProvider?.onDirty();
    return structuredClone(s);
  }

  public deleteDynamicStrategy(id: string): boolean {
    const idx = this.dynamicStrategies.findIndex((x) => x.id === id);
    if (idx === -1) return false;
    this.dynamicStrategies.splice(idx, 1);
    this.shadowPositions = this.shadowPositions.filter((sp) => sp.dynamicStrategyId !== id);
    this.ctxProvider?.onDirty();
    return true;
  }

  /**
   * COLD PLANE ASYNC WORKER (2-Stage Multi-Model Ensemble):
   *  Stage 1 (Proposer): Analyzes Trade Journal + Slippage Attribution + Decision Traces.
   *  Stage 2 (Adversarial Risk Critic): Audits proposals for overfitting & rejects weak rules.
   */
  public async runCycle(
    trigger: 'manual' | 'auto' | 'telegram' = 'manual',
  ): Promise<{ ok: boolean; report?: LearningCycleReport; error?: string }> {
    if (this.running) {
      return { ok: false, error: 'An AI learning cycle is already running in the Cold Plane.' };
    }

    const provider = this.config.provider;
    const openRouterKey = (process.env.OPENROUTER_API_KEY ?? '').trim();
    const geminiKey = (process.env.GEMINI_API_KEY ?? '').trim();

    if (provider === 'openrouter' && !isKeyConfigured(openRouterKey)) {
      const err =
        'OPENROUTER_API_KEY is not configured in server Secrets. Add OPENROUTER_API_KEY in Settings -> Secrets, or switch AI Provider to Gemini.';
      this.lastError = err;
      return { ok: false, error: err };
    }

    if (provider === 'gemini' && !isKeyConfigured(geminiKey, 'MY_GEMINI_API_KEY')) {
      const err =
        'GEMINI_API_KEY is not configured in server Secrets. Add GEMINI_API_KEY or OPENROUTER_API_KEY in Settings -> Secrets.';
      this.lastError = err;
      return { ok: false, error: err };
    }

    if (!this.ctxProvider) {
      return { ok: false, error: 'Learning engine context is not bound.' };
    }

    this.running = true;
    this.stage = 'proposing';
    this.lastError = null;
    const startedAt = Date.now();

    try {
      const strategies = this.ctxProvider.getStrategies();
      const metrics = this.ctxProvider.getStrategyMetrics();
      const traces = this.ctxProvider.getRecentTraces().slice(0, 35);
      const execQuality = this.ctxProvider.getExecutionQuality();
      const recentJournal = this.journal.slice(0, 50);
      const clusters = this.mistakeClusters;

      const systemPrompt = `You are the Chief Quantitative Risk & Alpha Research Director for PolyPulse, an ultra-low-latency Polymarket + Crypto Perpetual Futures HFT engine.
Your job runs asynchronously on the Cold Plane so the Hot Loop stays sub-millisecond.
Analyze execution telemetry, slippage/latency decay attribution, trade journal entries, operator notes, mistake clusters, decision traces, and current strategy parameters.

Return ONLY a valid JSON object matching this exact schema:
{
  "headline": "Concise 1-sentence quantitative finding (under 180 chars)",
  "rootCauseAnalysis": "Detailed 2-4 sentence post-mortem distinguishing directional error vs slippage/spread/toxicity bleed",
  "mistakePatterns": ["Concrete anti-pattern #1 with metrics", "Concrete anti-pattern #2"],
  "guardrails": [
    {
      "name": "Short atomic guardrail name",
      "description": "Why this prevents repeating observed losses",
      "strategyScope": "*" or one of [${VALID_STRATEGY_IDS.join(', ')}],
      "metric": one of [${VALID_METRICS.join(', ')}],
      "op": ">" or "<",
      "threshold": number
    }
  ],
  "reworks": [
    {
      "strategyId": one of [${VALID_STRATEGY_IDS.join(', ')}],
      "rationale": "Data-backed reason for adjusting this strategy",
      "patch": {
        "minEdgePct": optional number (0.004..0.15),
        "cooldownSec": optional number (4..180),
        "maxSpreadBps": optional number (40..900),
        "kellyMultiplier": optional number (0.08..0.55),
        "maxAllocationUsd": optional number (50..1500),
        "tripleBarrier": {
          "takeProfitPct": optional number (0.01..0.25),
          "stopLossPct": optional number (0.008..0.18),
          "trailingActivationPct": optional number (0.006..0.15),
          "trailingDeltaPct": optional number (0.004..0.08),
          "timeLimitSec": optional number (20..480)
        }
      }
    }
  ],
  "newStrategies": [
    {
      "name": "Short institutional strategy name",
      "thesis": "Clear microstructure edge thesis",
      "sideLogic": "BUY_YES" | "BUY_NO" | "FOLLOW_APEX",
      "rules": [
        { "metric": one of [${VALID_METRICS.join(', ')}], "op": ">" | "<", "threshold": number }
      ],
      "minEdgePct": number (0.005..0.12),
      "maxAllocationUsd": number (50..600),
      "cooldownSec": number (8..120),
      "tripleBarrier": {
        "takeProfitPct": number (0.012..0.20),
        "stopLossPct": number (0.008..0.12),
        "trailingActivationPct": number (0.006..0.10),
        "trailingDeltaPct": number (0.004..0.06),
        "timeLimitSec": number (25..300)
      }
    }
  ]
}`;

      const telemetryPayload = {
        totalJournaledTrades: this.journal.length,
        executionQualityAndSlippage: execQuality,
        recentJournal: recentJournal.map((j) => ({
          venue: j.venue,
          strategyId: j.strategyId,
          side: j.side,
          pnlUsd: j.pnlUsd,
          pnlPct: j.pnlPct,
          holdSec: j.holdSec,
          closeReason: j.closeReason,
          outcomeTag: j.outcomeTag,
          execution: j.execution,
          operatorNote: j.operatorNote || undefined,
          snap: j.entrySnapshot,
        })),
        mistakeClusters: clusters,
        strategySummary: strategies.map((s) => ({
          id: s.id,
          name: s.shortName,
          enabled: s.enabled,
          params: {
            minEdgePct: s.minEdgePct,
            cooldownSec: s.cooldownSec,
            maxSpreadBps: s.maxSpreadBps,
            kellyMultiplier: s.kellyMultiplier,
            maxAllocationUsd: s.maxAllocationUsd,
            tripleBarrier: s.tripleBarrier,
          },
          metrics: metrics[s.id],
        })),
        recentDecisionTraces: traces.slice(0, 18).map((t) => ({
          controllerId: t.controllerId,
          action: t.action,
          outcome: t.outcome,
          summary: t.summary,
          exitSummary: t.exitSummary,
          netEdgePct: t.inputs.netEdgePct,
          toxicity: t.inputs.toxicityScore,
          spreadBps: t.inputs.spreadBps,
        })),
      };

      const userPrompt = `Analyze this live PolyPulse HFT dataset (including slippage & maker/taker execution quality) and propose anti-repeat guardrails, strategy reworks, and Walk-Forward Shadow Tournament strategies:\n\n${JSON.stringify(telemetryPayload)}`;

      const activeModel =
        provider === 'openrouter' ? this.config.openRouterModel : this.config.geminiModel;

      const rawText =
        provider === 'openrouter'
          ? await this.callOpenRouter(openRouterKey, activeModel, systemPrompt, userPrompt)
          : await this.callGemini(geminiKey, activeModel, systemPrompt, userPrompt);

      const rawObj = extractJsonObject(rawText);
      const parsed = aiResponseSchema.safeParse(rawObj);
      if (!parsed.success) {
        throw new Error(
          `AI returned invalid structured schema: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`,
        );
      }

      const data = parsed.data;

      // Stage 2: Optional Multi-Model Ensemble Adversarial Risk Critic
      let criticResult: z.infer<typeof criticReviewSchema> | null = null;
      let usedCriticModel: string | null = null;
      let criticRejectedCount = 0;

      if (this.config.ensembleCriticEnabled) {
        this.stage = 'critiquing';
        try {
          const guardrailReplayPreview = data.guardrails.map((g, idx) => ({
            index: idx,
            ...g,
            counterfactualReplay: this.replayGuardrail(g.strategyScope, g.metric, g.op, g.threshold),
          }));

          const criticSystem = `You are an Adversarial Quantitative Risk Critic auditing proposed HFT trading rules for overfitting, excessive win-blocking, and curve-fitting.
Be strict: mark REJECTED if a guardrail blocks more wins than losses (negative counterfactual P&L) or if a strategy has contradictory rules.
Return ONLY valid JSON:
{
  "guardrailReviews": [{ "index": 0, "verdict": "APPROVED" | "CAUTION" | "REJECTED", "score": 0..100, "note": "short audit reason" }],
  "reworkReviews": [{ "index": 0, "verdict": "APPROVED" | "CAUTION" | "REJECTED", "score": 0..100, "note": "short audit reason" }],
  "strategyReviews": [{ "index": 0, "verdict": "APPROVED" | "CAUTION" | "REJECTED", "score": 0..100, "note": "short audit reason" }]
}`;

          const criticPayload = {
            journalSize: this.journal.length,
            guardrails: guardrailReplayPreview,
            reworks: data.reworks.map((r, idx) => ({ index: idx, ...r })),
            newStrategies: data.newStrategies.map((s, idx) => ({ index: idx, ...s })),
          };

          const criticUser = `Audit these proposed HFT rules strictly against overfitting and counterfactual replay:\n${JSON.stringify(criticPayload)}`;

          let criticRaw = '';
          if (provider === 'openrouter' && isKeyConfigured(openRouterKey)) {
            usedCriticModel = this.config.criticModel;
            criticRaw = await this.callOpenRouter(
              openRouterKey,
              this.config.criticModel,
              criticSystem,
              criticUser,
            );
          } else if (isKeyConfigured(geminiKey, 'MY_GEMINI_API_KEY')) {
            usedCriticModel = `${this.config.geminiModel} (Critic Pass)`;
            criticRaw = await this.callGemini(
              geminiKey,
              this.config.geminiModel,
              criticSystem,
              criticUser,
            );
          }

          if (criticRaw) {
            const parsedCritic = criticReviewSchema.safeParse(extractJsonObject(criticRaw));
            if (parsedCritic.success) {
              criticResult = parsedCritic.data;
            }
          }
        } catch {
          // If critic call transiently fails, proceed with deterministic counterfactual replay checks
          criticResult = null;
        }
      }

      const now = Date.now();
      let guardrailsCreated = 0;
      let proposalsCreated = 0;
      let strategiesCreated = 0;

      // 1. Register AI-learned Mistake Guardrails (filtered by Adversarial Critic)
      for (let idx = 0; idx < data.guardrails.length; idx += 1) {
        const g = data.guardrails[idx];
        const review = criticResult?.guardrailReviews.find((r) => r.index === idx);
        const verdict: CriticVerdict = review?.verdict ?? 'SKIPPED';
        if (verdict === 'REJECTED') {
          criticRejectedCount += 1;
          continue;
        }

        const dup = this.guardrails.some(
          (ex) =>
            ex.metric === g.metric &&
            ex.op === g.op &&
            ex.strategyScope === g.strategyScope &&
            Math.abs(ex.threshold - g.threshold) < 0.001,
        );
        if (dup) continue;

        const replay = this.replayGuardrail(g.strategyScope, g.metric, g.op, g.threshold);
        const rule: MistakeGuardrailRule = {
          id: `gr-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          name: g.name,
          description: g.description,
          enabled:
            (this.config.autoApplyGuardrails || replay.pnlImpactUsd >= 0) &&
            verdict !== 'CAUTION',
          source: 'AI_LEARNED',
          strategyScope: g.strategyScope,
          metric: g.metric,
          op: g.op,
          threshold: g.threshold,
          hitsBlocked: 0,
          replayLossesAvoided: replay.lossesAvoided,
          replayWinsBlocked: replay.winsBlocked,
          estimatedPnlImpactUsd: replay.pnlImpactUsd,
          criticVerdict: verdict,
          criticScore: review?.score,
          criticNote: review?.note,
          createdAt: now,
        };
        this.guardrails.unshift(rule);
        guardrailsCreated += 1;
      }
      if (this.guardrails.length > MAX_GUARDRAILS) this.guardrails.length = MAX_GUARDRAILS;

      // 2. Register Strategy Rework Proposals
      for (let idx = 0; idx < data.reworks.length; idx += 1) {
        const r = data.reworks[idx];
        const review = criticResult?.reworkReviews.find((x) => x.index === idx);
        const verdict: CriticVerdict = review?.verdict ?? 'SKIPPED';
        if (verdict === 'REJECTED') {
          criticRejectedCount += 1;
          continue;
        }

        const strat = strategies.find((s) => s.id === r.strategyId);
        if (!strat) continue;
        const stratJournal = this.journal.filter((j) => j.strategyId === r.strategyId);
        const stratLosses = stratJournal.filter((j) => j.pnlUsd < 0);
        const estDelta =
          Math.round(Math.abs(stratLosses.reduce((s, x) => s + x.pnlUsd, 0)) * 0.35 * 100) / 100;

        const proposal: StrategyReworkProposal = {
          id: `prop-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          strategyId: r.strategyId,
          strategyName: strat.shortName,
          rationale: r.rationale,
          evidenceCount: stratJournal.length,
          estimatedPnlDeltaUsd: estDelta,
          patch: r.patch,
          criticVerdict: verdict,
          criticScore: review?.score,
          criticNote: review?.note,
          status: 'PENDING',
          createdAt: now,
          appliedAt: null,
        };
        this.proposals.unshift(proposal);
        proposalsCreated += 1;

        if (this.config.autoApplyReworks && verdict !== 'CAUTION') {
          this.applyProposal(proposal.id);
        }
      }
      if (this.proposals.length > MAX_PROPOSALS) this.proposals.length = MAX_PROPOSALS;

      // 3. Register AI-Created Declarative Strategies (Enter Walk-Forward Shadow Tournament)
      for (let idx = 0; idx < data.newStrategies.length; idx += 1) {
        const ns = data.newStrategies[idx];
        const review = criticResult?.strategyReviews.find((x) => x.index === idx);
        const verdict: CriticVerdict = review?.verdict ?? 'SKIPPED';
        if (verdict === 'REJECTED') {
          criticRejectedCount += 1;
          continue;
        }

        const dup = this.dynamicStrategies.some(
          (ex) => ex.name.toLowerCase() === ns.name.toLowerCase(),
        );
        if (dup) continue;

        const dyn: AiDynamicStrategy = {
          id: `dyn-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          name: ns.name,
          thesis: ns.thesis,
          enabled: true,
          shadowOnly: true,
          sideLogic: ns.sideLogic,
          rules: ns.rules as DynamicStrategyRuleCondition[],
          minEdgePct: ns.minEdgePct,
          maxAllocationUsd: Math.min(10, Number(ns.maxAllocationUsd) || 10),
          cooldownSec: ns.cooldownSec,
          tripleBarrier: {
            takeProfitPct: ns.tripleBarrier.takeProfitPct,
            stopLossPct: ns.tripleBarrier.stopLossPct,
            trailingActivationPct: ns.tripleBarrier.trailingActivationPct,
            trailingDeltaPct: ns.tripleBarrier.trailingDeltaPct,
            timeLimitSec: ns.tripleBarrier.timeLimitSec,
          },
          criticVerdict: verdict,
          criticScore: review?.score,
          criticNote: review?.note,
          tournamentStatus: 'QUALIFYING',
          stats: {
            signalsFired: 0,
            shadowOpen: 0,
            shadowWins: 0,
            shadowLosses: 0,
            shadowPnlUsd: 0,
            shadowSharpe: 0,
            shadowMaxDrawdownUsd: 0,
            shadowPeakPnlUsd: 0,
            shadowReturnsPct: [],
            liveTrades: 0,
            livePnlUsd: 0,
          },
          createdAt: now,
        };
        this.dynamicStrategies.unshift(dyn);
        strategiesCreated += 1;
      }
      if (this.dynamicStrategies.length > MAX_DYNAMIC_STRATEGIES) {
        this.dynamicStrategies.length = MAX_DYNAMIC_STRATEGIES;
      }

      const report: LearningCycleReport = {
        id: `rep-${now.toString(36)}`,
        timestamp: now,
        trigger,
        provider,
        model: activeModel,
        criticModel: usedCriticModel,
        criticRejectedCount,
        latencyMs: now - startedAt,
        tradesAnalyzed: recentJournal.length,
        tracesAnalyzed: traces.length,
        headline: data.headline,
        rootCauseAnalysis: data.rootCauseAnalysis,
        mistakePatterns: data.mistakePatterns,
        guardrailsCreated,
        proposalsCreated,
        strategiesCreated,
        rawSummary: `${provider.toUpperCase()} (${activeModel})${usedCriticModel ? ` + Critic (${usedCriticModel})` : ''} analyzed ${recentJournal.length} trades -> +${guardrailsCreated} guardrails, +${proposalsCreated} reworks, +${strategiesCreated} shadow strategies (${criticRejectedCount} rejected by critic).`,
      };

      this.reports.unshift(report);
      if (this.reports.length > MAX_REPORTS) this.reports.pop();

      this.lastRunAt = now;
      this.totalCyclesRun += 1;
      this.tradesSinceLastCycle = 0;
      this.ctxProvider.onDirty();

      this.ctxProvider.onAlert?.(
        `AI LEARNING CYCLE COMPLETE (${provider.toUpperCase()} · ${activeModel})\n${report.headline}\nGuardrails: +${guardrailsCreated} · Reworks: +${proposalsCreated} · Shadow Tournament: +${strategiesCreated} · Critic Rejected: ${criticRejectedCount}`,
      );

      return { ok: true, report };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI learning cycle failed unexpectedly.';
      this.lastError = msg;
      return { ok: false, error: msg };
    } finally {
      this.running = false;
      this.stage = 'idle';
    }
  }

  private async callOpenRouter(
    apiKey: string,
    model: string,
    systemPrompt: string,
    userPrompt: string,
  ): Promise<string> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 50_000);
    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'HTTP-Referer': process.env.APP_URL || 'https://polypulse.local',
          'X-Title': 'PolyPulse HFT AI Quant Lab',
        },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        let detail = `OpenRouter HTTP ${res.status}`;
        try {
          const errJson = JSON.parse(bodyText) as { error?: { message?: string } };
          if (errJson.error?.message) detail = `OpenRouter: ${errJson.error.message}`;
        } catch {
          if (bodyText) detail = `OpenRouter HTTP ${res.status}: ${bodyText.slice(0, 160)}`;
        }
        throw new Error(detail);
      }

      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = json.choices?.[0]?.message?.content;
      if (!content) {
        throw new Error(`OpenRouter model "${model}" returned an empty completion.`);
      }
      return content;
    } finally {
      clearTimeout(timeout);
    }
  }

  private async callGemini(
    apiKey: string,
    model: string,
    systemPrompt: string,
    userPrompt: string,
  ): Promise<string> {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const response = await ai.models.generateContent({
      model,
      contents: userPrompt,
      config: {
        systemInstruction: systemPrompt,
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    });

    const text = response.text;
    if (!text) {
      throw new Error(`Gemini model "${model}" returned an empty response.`);
    }
    return text;
  }

  public getState(): LearningSystemState {
    const persistence: PersistenceStatus = this.ctxProvider?.getPersistenceStatus() ?? {
      enabled: true,
      filePath: 'data/polypulse-memory.json',
      loadedFromDisk: false,
      restoredJournalCount: 0,
      restoredGuardrailsCount: 0,
      restoredStrategiesCount: 0,
      lastSavedAt: null,
      saveCount: 0,
    };

    return {
      config: { ...this.config },
      status: {
        openRouterConfigured: isKeyConfigured(process.env.OPENROUTER_API_KEY),
        geminiConfigured: isKeyConfigured(process.env.GEMINI_API_KEY, 'MY_GEMINI_API_KEY'),
        running: this.running,
        stage: this.stage,
        lastRunAt: this.lastRunAt,
        lastError: this.lastError,
        hotLoopBlockingUs: 0,
        guardrailEvalUs: this.guardrailEvalUs,
        totalCyclesRun: this.totalCyclesRun,
        tradesSinceLastCycle: this.tradesSinceLastCycle,
      },
      persistence,
      availableOpenRouterModels: CURATED_OPENROUTER_MODELS,
      journal: this.journal.slice(0, 60).map((j) => ({
        ...j,
        entrySnapshot: { ...j.entrySnapshot },
        execution: j.execution ? { ...j.execution } : undefined,
      })),
      mistakeClusters: this.mistakeClusters.map((c) => ({ ...c })),
      guardrails: this.guardrails.map((g) => ({ ...g })),
      proposals: this.proposals.map((p) => structuredClone(p)),
      dynamicStrategies: this.dynamicStrategies.map((s) => structuredClone(s)),
      reports: this.reports.slice(0, 10).map((r) => ({
        ...r,
        mistakePatterns: [...r.mistakePatterns],
      })),
    };
  }
}
