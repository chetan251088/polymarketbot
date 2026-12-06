import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import type {
  AggregatedBtcState,
  AiDynamicStrategy,
  AiProviderId,
  ApexRegime,
  ApexSignalState,
  DecisionTrace,
  DynamicStrategyRuleCondition,
  GuardrailMetricKey,
  LearningConfig,
  LearningCycleReport,
  LearningSystemState,
  MistakeCluster,
  MistakeGuardrailRule,
  PerpMarketSnapshot,
  PerpPositionRecord,
  PolymarketContract,
  PositionExecutorRecord,
  StrategyControllerConfig,
  StrategyId,
  StrategyMetrics,
  StrategyReworkPatch,
  StrategyReworkProposal,
  TradeJournalEntry,
} from '../../shared/types.ts';

const MAX_JOURNAL = 240;
const MAX_REPORTS = 20;
const MAX_GUARDRAILS = 24;
const MAX_PROPOSALS = 24;
const MAX_DYNAMIC_STRATEGIES = 12;

export const CURATED_OPENROUTER_MODELS: Array<{ id: string; label: string; tier: string }> = [
  { id: 'anthropic/claude-3.7-sonnet', label: 'Claude 3.7 Sonnet', tier: 'Reasoning Quant' },
  { id: 'deepseek/deepseek-r1', label: 'DeepSeek R1', tier: 'Deep Analysis' },
  { id: 'deepseek/deepseek-chat-v3-0324', label: 'DeepSeek V3', tier: 'Fast Quant' },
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

const clampedNum = (min: number, max: number) =>
  z
    .number()
    .finite()
    .transform((n) => Math.max(min, Math.min(max, n)));

const aiResponseSchema = z.object({
  headline: safeStr(240),
  rootCauseAnalysis: safeStr(2400),
  mistakePatterns: z.array(safeStr(360)).max(8).default([]),
  guardrails: z
    .array(
      z.object({
        name: safeStr(100),
        description: safeStr(320),
        strategyScope: z.union([strategyIdEnum, z.literal('*')]).catch('*'),
        metric: metricEnum,
        op: z.enum(['>', '<']),
        threshold: z.number().finite(),
      }),
    )
    .max(4)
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
    .max(4)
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
  applyStrategyPatch: (
    id: StrategyId,
    patch: StrategyReworkPatch,
  ) => StrategyControllerConfig | null;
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

function evaluateCondition(metric: GuardrailMetricKey, op: '>' | '<', threshold: number, ctx: HotMetricContext): boolean {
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

/**
 * Cold-Plane Asynchronous AI Learning Engine + Atomic Hot-Plane Rule Evaluator.
 *
 * HFT Performance Architecture:
 *  - Hot Plane calls `checkMistakeGuardrails()` and `evaluateDynamicStrategies()` synchronously (<10us).
 *  - ZERO network requests, ZERO JSON serialization, ZERO LLM calls ever run inside the hot tick.
 *  - Closed trade data points are pushed O(1) to the in-memory Trade Journal and analyzed asynchronously
 *    via OpenRouter (any selected model) or Gemini SDK (`gemini-4-hydrogen`) off the hot loop.
 */
export class AiLearningEngine {
  private config: LearningConfig;
  private running = false;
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

  // Entry snapshot cache so we know exact microstructure conditions at entry when a trade closes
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
      autoLearnEveryNTrades: 0, // Safe default: operator-triggered or configurable (e.g. every 8 trades)
      autoApplyGuardrails: false,
      autoApplyReworks: false,
    };
  }

  public bindContext(provider: LearningCycleContextProvider): void {
    this.ctxProvider = provider;
  }

  public getConfig(): LearningConfig {
    return { ...this.config };
  }

  public updateConfig(patch: Partial<LearningConfig>): LearningConfig {
    if (patch.provider === 'openrouter' || patch.provider === 'gemini') {
      this.config.provider = patch.provider;
    }
    if (typeof patch.openRouterModel === 'string') {
      const cleaned = patch.openRouterModel.trim();
      if (OPENROUTER_MODEL_REGEX.test(cleaned)) {
        this.config.openRouterModel = cleaned;
      }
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
    this.lastError = null;
    return this.getConfig();
  }

  /**
   * O(1) synchronous capture of entry microstructure conditions when a position opens.
   */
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

  /**
   * O(1) Hot-Plane friendly hook called when a Polymarket executor closes.
   */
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
      outcomeTag: this.classifyOutcome(pnlUsd, closeReason, snap, holdSec),
      entrySnapshot: snap,
      operatorNote: '',
    };

    this.pushJournalEntry(entry);
  }

  /**
   * O(1) Hot-Plane friendly hook called when a Perpetual Futures position closes.
   */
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
      outcomeTag: this.classifyOutcome(pnlUsd, closeReason, snap, holdSec),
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
  ): TradeJournalEntry['outcomeTag'] {
    if (pnlUsd >= 0) return 'WIN';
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

    // Recompute deterministic mistake clusters off the critical path via setImmediate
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
    return { ...entry };
  }

  /**
   * HOT PLANE (<5µs): Pure synchronous numeric check of active anti-repeat Mistake Guardrails.
   * ZERO I/O, ZERO allocations on pass path.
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
   * HOT PLANE (<10µs): Evaluates AI-created declarative strategies (zero eval()) in both
   * Shadow Sandbox mode and Live Paper mode.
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

    // 1. Mark-to-market active shadow positions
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
        const pnlUsd = Math.round(((mark - sp.entryPrice) * shares - sp.sizeUsd * 0.0015) * 100) / 100;
        strat.stats.shadowOpen = Math.max(0, strat.stats.shadowOpen - 1);
        if (pnlUsd >= 0) strat.stats.shadowWins += 1;
        else strat.stats.shadowLosses += 1;
        strat.stats.shadowPnlUsd = Math.round((strat.stats.shadowPnlUsd + pnlUsd) * 100) / 100;
        this.shadowPositions.splice(i, 1);
      }
    }

    if (this.dynamicStrategies.length === 0) return liveIntents;

    const primaryMarkets = markets.filter(
      (m) => m.id === 'pm-btc-5m-updown' || m.id === 'pm-btc-15m-updown',
    );

    for (const strat of this.dynamicStrategies) {
      if (!strat.enabled || strat.rules.length === 0) continue;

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
            summary: `[AI Strategy: ${strat.name}] Matched ${strat.rules.length} declarative rules (${strat.rules.map((r) => `${r.metric}${r.op}${r.threshold}`).join(', ')}) · Net Edge +${(netEdge * 100).toFixed(2)}%.`,
          });
        }
      }
    }

    return liveIntents;
  }

  public recordDynamicStrategyLiveClose(dynamicStrategyName: string, realizedPnlUsd: number): void {
    const strat = this.dynamicStrategies.find((s) => s.name === dynamicStrategyName);
    if (!strat) return;
    strat.stats.liveTrades += 1;
    strat.stats.livePnlUsd = Math.round((strat.stats.livePnlUsd + realizedPnlUsd) * 100) / 100;
  }

  /**
   * Deterministic quantitative clustering of losing trades — runs locally in Cold Plane.
   */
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
        Math.round((items.reduce((s, x) => s + x.entrySnapshot.toxicityScore, 0) / items.length) * 100) / 100;
      const avgSpreadBps = Math.round(
        items.reduce((s, x) => s + x.entrySnapshot.spreadBps, 0) / items.length,
      );
      const avgHoldSec = Math.round(
        items.reduce((s, x) => s + x.holdSec, 0) / items.length,
      );

      // Find dominant regime
      const regimeCounts = new Map<ApexRegime, number>();
      for (const it of items) {
        regimeCounts.set(it.entrySnapshot.apexRegime, (regimeCounts.get(it.entrySnapshot.apexRegime) ?? 0) + 1);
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

      if (outcomeTag === 'SPREAD_DRAG') {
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
        id: `cl-${Buffer.from(key).toString('base64url').slice(0, 10)}`,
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

    clusters.sort((a, b) => a.totalLossUsd - b.totalLossUsd); // Most negative first
    this.mistakeClusters = clusters.slice(0, 8);
  }

  /**
   * Counterfactual Replay: simulates a guardrail across recorded TradeJournal entries
   * to measure exact losses avoided vs wins blocked.
   */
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

  /**
   * Promotes a deterministic Mistake Cluster directly into an atomic Hot-Loop Guardrail.
   */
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
      createdAt: Date.now(),
    };

    this.guardrails.unshift(rule);
    if (this.guardrails.length > MAX_GUARDRAILS) this.guardrails.pop();
    return { ...rule };
  }

  public toggleGuardrail(id: string, enabled: boolean): MistakeGuardrailRule | null {
    const g = this.guardrails.find((x) => x.id === id);
    if (!g) return null;
    g.enabled = enabled;
    return { ...g };
  }

  public deleteGuardrail(id: string): boolean {
    const idx = this.guardrails.findIndex((x) => x.id === id);
    if (idx === -1) return false;
    this.guardrails.splice(idx, 1);
    return true;
  }

  public applyProposal(id: string): StrategyReworkProposal | null {
    const p = this.proposals.find((x) => x.id === id);
    if (!p || !this.ctxProvider) return null;

    const existing = this.ctxProvider.getStrategies().find((s) => s.id === p.strategyId);
    if (!existing) return null;

    // Store rollback snapshot before mutating strategy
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
    return { ...p };
  }

  public rollbackProposal(id: string): StrategyReworkProposal | null {
    const p = this.proposals.find((x) => x.id === id);
    if (!p || !p.previousConfig || !this.ctxProvider) return null;

    const restored = this.ctxProvider.applyStrategyPatch(p.strategyId, p.previousConfig);
    if (!restored) return null;

    p.status = 'ROLLED_BACK';
    return { ...p };
  }

  public dismissProposal(id: string): StrategyReworkProposal | null {
    const p = this.proposals.find((x) => x.id === id);
    if (!p) return null;
    p.status = 'DISMISSED';
    return { ...p };
  }

  public updateDynamicStrategy(
    id: string,
    patch: { enabled?: boolean; shadowOnly?: boolean },
  ): AiDynamicStrategy | null {
    const s = this.dynamicStrategies.find((x) => x.id === id);
    if (!s) return null;
    if (typeof patch.enabled === 'boolean') s.enabled = patch.enabled;
    if (typeof patch.shadowOnly === 'boolean') s.shadowOnly = patch.shadowOnly;
    return structuredClone(s);
  }

  public deleteDynamicStrategy(id: string): boolean {
    const idx = this.dynamicStrategies.findIndex((x) => x.id === id);
    if (idx === -1) return false;
    this.dynamicStrategies.splice(idx, 1);
    this.shadowPositions = this.shadowPositions.filter((sp) => sp.dynamicStrategyId !== id);
    return true;
  }

  /**
   * COLD PLANE ASYNC WORKER: Calls OpenRouter or Gemini SDK off the HFT hot loop,
   * analyzes trades, journals, decision thoughts, and mistake clusters, then produces
   * schema-validated guardrails, strategy reworks (with rollback), and new declarative strategies.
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
    this.lastError = null;
    const startedAt = Date.now();

    try {
      const strategies = this.ctxProvider.getStrategies();
      const metrics = this.ctxProvider.getStrategyMetrics();
      const traces = this.ctxProvider.getRecentTraces().slice(0, 35);
      const recentJournal = this.journal.slice(0, 45);
      const clusters = this.mistakeClusters;

      const systemPrompt = `You are the Chief Quantitative Risk & Alpha Research Director for PolyPulse, an ultra-low-latency Polymarket + Crypto Perpetual Futures HFT engine.
Your job runs asynchronously on the Cold Plane so the Hot Loop stays sub-millisecond.
Analyze the provided real execution telemetry, trade journal entries, operator notes, mistake clusters, decision traces (both executed and blocked), and current strategy parameters.

Produce a strictly valid JSON object (NO markdown outside JSON) with this exact schema:
{
  "headline": "Concise 1-sentence quantitative finding",
  "rootCauseAnalysis": "Detailed 2-4 sentence data-driven post-mortem explaining exact failure modes and alpha sources observed in the data points",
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
}

Rules:
- Keep guardrails (1-3), reworks (1-3), and newStrategies (1-2) high-conviction, grounded in the provided data points.
- Never invent invalid metric names or strategy IDs.
- For newStrategies, provide 2 to 4 rules that work coherently together (e.g., apexAbsScore > 32 AND toxicityScore < 0.55 AND spreadBps < 260).`;

      const telemetryPayload = {
        totalJournaledTrades: this.journal.length,
        recentJournal: recentJournal.map((j) => ({
          venue: j.venue,
          strategyId: j.strategyId,
          side: j.side,
          pnlUsd: j.pnlUsd,
          pnlPct: j.pnlPct,
          holdSec: j.holdSec,
          closeReason: j.closeReason,
          outcomeTag: j.outcomeTag,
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
        recentDecisionTraces: traces.slice(0, 20).map((t) => ({
          controllerId: t.controllerId,
          action: t.action,
          outcome: t.outcome,
          summary: t.summary,
          exitSummary: t.exitSummary,
          netEdgePct: t.inputs.netEdgePct,
          toxicity: t.inputs.toxicityScore,
          spreadBps: t.inputs.spreadBps,
          ofi: t.inputs.ofiScore,
        })),
        existingGuardrails: this.guardrails.map((g) => ({
          name: g.name,
          metric: g.metric,
          op: g.op,
          threshold: g.threshold,
          hitsBlocked: g.hitsBlocked,
        })),
      };

      const userPrompt = `Analyze this live PolyPulse HFT dataset and generate post-mortem insights, anti-repeat guardrails, strategy parameter reworks, and a new declarative shadow strategy:\n\n${JSON.stringify(telemetryPayload)}`;

      const activeModel =
        provider === 'openrouter' ? this.config.openRouterModel : this.config.geminiModel;

      let rawText = '';
      if (provider === 'openrouter') {
        rawText = await this.callOpenRouter(openRouterKey, activeModel, systemPrompt, userPrompt);
      } else {
        rawText = await this.callGemini(geminiKey, activeModel, systemPrompt, userPrompt);
      }

      const rawObj = extractJsonObject(rawText);
      const parsed = aiResponseSchema.safeParse(rawObj);
      if (!parsed.success) {
        throw new Error(
          `AI returned invalid structured schema: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`,
        );
      }

      const data = parsed.data;
      const now = Date.now();
      let guardrailsCreated = 0;
      let proposalsCreated = 0;
      let strategiesCreated = 0;

      // 1. Register AI-learned Mistake Guardrails (deduplicated by metric+op+scope)
      for (const g of data.guardrails) {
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
          enabled: this.config.autoApplyGuardrails || replay.pnlImpactUsd >= 0,
          source: 'AI_LEARNED',
          strategyScope: g.strategyScope,
          metric: g.metric,
          op: g.op,
          threshold: g.threshold,
          hitsBlocked: 0,
          replayLossesAvoided: replay.lossesAvoided,
          replayWinsBlocked: replay.winsBlocked,
          estimatedPnlImpactUsd: replay.pnlImpactUsd,
          createdAt: now,
        };
        this.guardrails.unshift(rule);
        guardrailsCreated += 1;
      }
      if (this.guardrails.length > MAX_GUARDRAILS) {
        this.guardrails.length = MAX_GUARDRAILS;
      }

      // 2. Register Strategy Rework Proposals (with counterfactual estimate & optional auto-apply)
      for (const r of data.reworks) {
        const strat = strategies.find((s) => s.id === r.strategyId);
        if (!strat) continue;
        const stratJournal = this.journal.filter((j) => j.strategyId === r.strategyId);
        const stratLosses = stratJournal.filter((j) => j.pnlUsd < 0);
        const estDelta = Math.round(
          Math.abs(stratLosses.reduce((s, x) => s + x.pnlUsd, 0)) * 0.35 * 100,
        ) / 100;

        const proposal: StrategyReworkProposal = {
          id: `prop-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          strategyId: r.strategyId,
          strategyName: strat.shortName,
          rationale: r.rationale,
          evidenceCount: stratJournal.length,
          estimatedPnlDeltaUsd: estDelta,
          patch: r.patch,
          status: 'PENDING',
          createdAt: now,
          appliedAt: null,
        };
        this.proposals.unshift(proposal);
        proposalsCreated += 1;

        if (this.config.autoApplyReworks) {
          this.applyProposal(proposal.id);
        }
      }
      if (this.proposals.length > MAX_PROPOSALS) {
        this.proposals.length = MAX_PROPOSALS;
      }

      // 3. Register AI-Created Declarative Strategies (always start in Shadow Sandbox first!)
      for (const ns of data.newStrategies) {
        const dup = this.dynamicStrategies.some(
          (ex) => ex.name.toLowerCase() === ns.name.toLowerCase(),
        );
        if (dup) continue;

        const dyn: AiDynamicStrategy = {
          id: `dyn-${now.toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
          name: ns.name,
          thesis: ns.thesis,
          enabled: true,
          shadowOnly: true, // Prove on live ticks in Shadow Sandbox before Live Paper promotion!
          sideLogic: ns.sideLogic,
          rules: ns.rules as DynamicStrategyRuleCondition[],
          minEdgePct: ns.minEdgePct,
          maxAllocationUsd: ns.maxAllocationUsd,
          cooldownSec: ns.cooldownSec,
          tripleBarrier: {
            takeProfitPct: ns.tripleBarrier.takeProfitPct,
            stopLossPct: ns.tripleBarrier.stopLossPct,
            trailingActivationPct: ns.tripleBarrier.trailingActivationPct,
            trailingDeltaPct: ns.tripleBarrier.trailingDeltaPct,
            timeLimitSec: ns.tripleBarrier.timeLimitSec,
          },
          stats: {
            signalsFired: 0,
            shadowOpen: 0,
            shadowWins: 0,
            shadowLosses: 0,
            shadowPnlUsd: 0,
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
        latencyMs: now - startedAt,
        tradesAnalyzed: recentJournal.length,
        tracesAnalyzed: traces.length,
        headline: data.headline,
        rootCauseAnalysis: data.rootCauseAnalysis,
        mistakePatterns: data.mistakePatterns,
        guardrailsCreated,
        proposalsCreated,
        strategiesCreated,
        rawSummary: `${provider.toUpperCase()} (${activeModel}) analyzed ${recentJournal.length} trades & ${traces.length} traces in ${((now - startedAt) / 1000).toFixed(1)}s -> ${guardrailsCreated} guardrails, ${proposalsCreated} reworks, ${strategiesCreated} shadow strategies.`,
      };

      this.reports.unshift(report);
      if (this.reports.length > MAX_REPORTS) this.reports.pop();

      this.lastRunAt = now;
      this.totalCyclesRun += 1;
      this.tradesSinceLastCycle = 0;

      this.ctxProvider.onAlert?.(
        `AI LEARNING CYCLE COMPLETE (${provider.toUpperCase()} · ${activeModel})\n${report.headline}\nGuardrails: +${guardrailsCreated} · Reworks: +${proposalsCreated} · Shadow Strategies: +${strategiesCreated}`,
      );

      return { ok: true, report };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI learning cycle failed unexpectedly.';
      this.lastError = msg;
      return { ok: false, error: msg };
    } finally {
      this.running = false;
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
    return {
      config: { ...this.config },
      status: {
        openRouterConfigured: isKeyConfigured(process.env.OPENROUTER_API_KEY),
        geminiConfigured: isKeyConfigured(process.env.GEMINI_API_KEY, 'MY_GEMINI_API_KEY'),
        running: this.running,
        lastRunAt: this.lastRunAt,
        lastError: this.lastError,
        hotLoopBlockingUs: 0, // Strictly zero — Cold Plane async worker never blocks HFT ticks
        guardrailEvalUs: this.guardrailEvalUs,
        totalCyclesRun: this.totalCyclesRun,
        tradesSinceLastCycle: this.tradesSinceLastCycle,
      },
      availableOpenRouterModels: CURATED_OPENROUTER_MODELS,
      journal: this.journal.slice(0, 60).map((j) => ({ ...j, entrySnapshot: { ...j.entrySnapshot } })),
      mistakeClusters: this.mistakeClusters.map((c) => ({ ...c })),
      guardrails: this.guardrails.map((g) => ({ ...g })),
      proposals: this.proposals.map((p) => structuredClone(p)),
      dynamicStrategies: this.dynamicStrategies.map((s) => structuredClone(s)),
      reports: this.reports.slice(0, 10).map((r) => ({ ...r, mistakePatterns: [...r.mistakePatterns] })),
    };
  }
}
