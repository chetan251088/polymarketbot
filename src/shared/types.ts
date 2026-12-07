export type EngineMode = 'paper' | 'stop_entry' | 'halted';

export type StrategyId =
  | 'apex_crypto_scalper'
  | 'perp_polymarket_hedge'
  | 'cross_asset_lead_lag'
  | 'funding_carry_arb'
  | 'pre_res_gamma_scalp'
  | 'btc_latency_scalp'
  | 'clob_market_maker'
  | 'yes_no_parity_arb'
  | 'ofi_microstructure'
  | 'news_event_sniper'
  | 'hb_macd_bb_v1'
  | 'ft_supertrend_rsi'
  | 'hb_grid_strike';

export interface TripleBarrierConfig {
  takeProfitPct: number;        // e.g. 0.045 = +4.5%
  stopLossPct: number;          // e.g. 0.030 = -3.0%
  trailingActivationPct: number;// e.g. 0.020 = activate at +2.0%
  trailingDeltaPct: number;     // e.g. 0.010 = trail by 1.0%
  timeLimitSec: number;         // vertical barrier in seconds
}

export interface StrategyControllerConfig {
  id: StrategyId;
  name: string;
  shortName: string;
  category:
    | 'Flagship Scalper'
    | 'Perpetual + Binary'
    | 'Cross-Asset Lead-Lag'
    | 'Funding Carry'
    | 'Pre-Resolution Gamma'
    | 'Directional HFT'
    | 'Market Making'
    | 'Arbitrage'
    | 'Microstructure'
    | 'Event Catalyst'
    | 'Freqtrade Confluence'
    | 'Hummingbot Grid';
  origin:
    | 'Apex Quant Engine'
    | 'Perp + Polymarket'
    | 'Cross-Asset Quant'
    | 'Funding Carry Desk'
    | 'Gamma Microstructure'
    | 'Upgraded Repo'
    | 'Hummingbot V2'
    | 'Freqtrade Core'
    | 'Cross-Venue Arb'
    | 'Microstructure V2'
    | 'Event Engine';
  description: string;
  enabled: boolean;
  maxAllocationUsd: number;
  minEdgePct: number;           // e.g. 0.015 = 1.5%
  cooldownSec: number;
  maxSpreadBps: number;
  kellyMultiplier: number;      // e.g. 0.25 = quarter Kelly
  tripleBarrier: TripleBarrierConfig;
}

export interface StrategyMetrics {
  id: StrategyId;
  signalsEvaluated: number;
  signalsApproved: number;
  signalsBlocked: number;
  activeExecutors: number;
  closedTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  avgEdgePct: number;
  avgHoldSec: number;
  lastSignalTs: number | null;
}

export type FeedId =
  | 'binance'
  | 'coinbase'
  | 'bybit'
  | 'okx'
  | 'kraken'
  | 'binance_perp'
  | 'polymarket_gamma'
  | 'polymarket_clob'
  | 'polymarket_clob_ws';

export interface FeedSourceStatus {
  id: FeedId;
  label: string;
  status: 'live' | 'reconnecting' | 'synthetic_fallback';
  lastPrice: number | null;
  latencyMs: number;
  ticksPerSec: number;
  lastUpdateTs: number;
  detail: string;
}

export interface AggregatedBtcState {
  medianPrice: number;
  emaFast: number;
  emaSlow: number;
  velocityPerSec: number;
  acceleration: number;
  impulse250msUsd: number;        // Sub-second 250ms spot impulse ($)
  impulse1sUsd: number;           // 1-second spot impulse ($)
  leadQuorumDirection: -1 | 0 | 1;// Consensus direction across live spot exchanges in last 500ms
  leadQuorumCount: number;        // Number of venues confirming leadQuorumDirection (0..5)
  fastestVenue: string;           // Lowest-latency venue reporting in current window
  direction: -1 | 0 | 1;
  confidence: number;
  feedSpreadBps: number;
  sourcesActive: number;
  referencePrice5m: number;
  referencePrice15m: number;
  window5mRemainingSec: number;
  window15mRemainingSec: number;
  volatilityBps: number;
  ringBufferFill: number;
  ringBufferCapacity: number;
  lastTickTs: number;
  indicators: {
    rsi14: number;
    macdLine: number;
    macdSignal: number;
    macdHist: number;
    bbPercentB: number;       // 0 = lower band, 0.5 = mid, 1 = upper band
    bbWidthBps: number;
    natrPct: number;          // Normalized ATR % for PMM Dynamic spread scaling
    supertrendDir: -1 | 1;    // +1 bullish, -1 bearish
  };
}

export interface OrderBookLevel {
  price: number;
  size: number;
}

export interface MarketPricePoint {
  ts: number;
  btcPrice: number;
  priceToBeat: number;
  yesMid: number;
  modelUpProb: number;
}

export interface PolymarketContract {
  id: string;
  slug: string;
  question: string;
  category: 'BTC 5m' | 'BTC 15m' | 'Crypto Event' | 'Macro Event';
  windowSeconds: number;
  secondsRemaining: number;
  priceToBeat: number;
  yesTokenId: string;
  noTokenId: string;
  yesBid: number;
  yesAsk: number;
  noBid: number;
  noAsk: number;
  yesMid: number;
  noMid: number;
  paritySumAsk: number;         // yesAsk + noAsk (< 1.00 = arb)
  spreadBps: number;
  liquidityUsd: number;
  volume24hUsd: number;
  ofiScore: number;             // -1 to +1 order flow imbalance
  toxicityScore: number;        // 0 to 1 adverse selection risk
  modelUpProb: number;
  isLivePolymarket: boolean;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  history: MarketPricePoint[];
}

export interface GateEvaluation {
  gateName: string;
  passed: boolean;
  detail: string;
}

export interface DecisionTrace {
  id: string;
  timestamp: number;
  controllerId: StrategyId;
  controllerName: string;
  marketId: string;
  marketQuestion: string;
  action: 'BUY_YES' | 'BUY_NO' | 'QUOTE_MM' | 'ARB_PAIR' | 'SKIP';
  outcome: 'EXECUTED' | 'BLOCKED';
  summary: string;
  exitSummary?: string;
  inputs: {
    btcSpot: number;
    priceToBeat: number;
    distanceUsd: number;
    velocityPerSec: number;
    modelProb: number;
    marketImpliedProb: number;
    rawEdgePct: number;
    netEdgePct: number;
    ofiScore: number;
    spreadBps: number;
    toxicityScore: number;
    feedSpreadBps: number;
  };
  sizing: {
    kellyFraction: number;
    requestedUsd: number;
    approvedUsd: number;
  };
  gates: GateEvaluation[];
}

export type ExecutorStatus = 'ACTIVE' | 'TRAILING' | 'CLOSED';

export interface PositionExecutorRecord {
  id: string;
  traceId: string;
  controllerId: StrategyId;
  controllerName: string;
  marketId: string;
  marketQuestion: string;
  side: 'YES' | 'NO' | 'ARB_BOTH';
  status: ExecutorStatus;
  entryPrice: number;
  markPrice: number;
  peakPrice: number;
  sizeUsd: number;
  shares: number;
  unrealizedPnlUsd: number;
  unrealizedPnlPct: number;
  realizedPnlUsd: number | null;
  openedAt: number;
  closedAt: number | null;
  closeReason: string | null;
  tripleBarrier: TripleBarrierConfig;
  trailingStopPrice: number | null;
  orderType?: 'MAKER_POST_ONLY' | 'TAKER_IOC';
  expectedEntryPrice?: number;
  slippageBps?: number;
  executionLatencyUs?: number;
  feeOrRebateUsd?: number;
  tokenId?: string;
  liveOrderId?: string;
  syncedFromPolymarket?: boolean;
  closingPending?: boolean;
  entryWinProb?: number;
  liveWinProb?: number;
  peakWinProb?: number;
  tradeHealth?: 'WINNING' | 'WATCH' | 'DANGER_FLIP';
}

export interface ProtectionRulesConfig {
  stoplossGuard: {
    enabled: boolean;
    lookbackSec: number;
    tradeLimit: number;
    stopDurationSec: number;
    onlyPerMarket: boolean;
  };
  maxDrawdown: {
    enabled: boolean;
    maxDrawdownPct: number;
    stopDurationSec: number;
  };
  cooldownPeriod: {
    enabled: boolean;
    cooldownSec: number;
  };
  exposureCap: {
    enabled: boolean;
    maxTotalExposureUsd: number;
    maxConcurrentPositions: number;
    maxSinglePositionUsd: number;
  };
  toxicityShield: {
    enabled: boolean;
    maxToxicityScore: number;
    maxFeedDivergenceBps: number;
  };
}

export interface ProtectionLock {
  id: string;
  rule: 'StoplossGuard' | 'MaxDrawdown' | 'CooldownPeriod' | 'ToxicityShield' | 'ManualLock';
  scope: string; // '*' for global or marketId
  scopeLabel: string;
  reason: string;
  triggeredAt: number;
  expiresAt: number;
}

export interface TelegramInlineButton {
  label: string;
  command: string;
  tone?: 'default' | 'accent' | 'positive' | 'warning' | 'danger';
}

export interface TelegramMessage {
  id: string;
  direction: 'in' | 'out';
  command?: string;
  text: string;
  timestamp: number;
  source: 'console' | 'telegram_api' | 'alert';
  inlineKeyboard?: TelegramInlineButton[][];
}

export type TelegramNotificationScope = 'LIVE_ONLY' | 'PAPER_ONLY' | 'BOTH';

export interface TelegramStatus {
  liveConnected: boolean;
  pollingEnabled: boolean;
  isPreviewEnvironment: boolean;
  instanceLabel: string;
  conflictWarning: string | null;
  botUsername: string | null;
  chatConfigured: boolean;
  maskedChatId: string | null;
  alertsEnabled: boolean;
  alertOnEntry: boolean;
  alertOnExit: boolean;
  alertOnProtection: boolean;
  notificationScope: TelegramNotificationScope;
  messagesProcessed: number;
}

export interface PolymarketClobStatus {
  privateKeyConfigured: boolean;
  funderConfigured: boolean;
  authenticated: boolean;
  liveTradingEnabled: boolean;
  executionMode: 'paper' | 'live';
  signerAddressMasked: string | null;
  funderAddressMasked: string | null;
  signatureType: number;
  usdcBalance: number | null;
  usdcAllowance: number | null;
  positionsValueUsd?: number | null;
  portfolioValueUsd?: number | null;
  openPositionsCount?: number;
  redeemableCount?: number;
  lastRedeemAt?: number | null;
  totalRedeemedUsd?: number;
  openClobOrders: number;
  geoBlocked: boolean | null;
  geoCountry: string | null;
  lastError: string | null;
  lastCheckedAt: number | null;
}

export interface NewsCatalystEvent {
  id: string;
  timestamp: number;
  source: string;
  headline: string;
  sentiment: 'bullish' | 'bearish' | 'neutral';
  impactScore: number; // 0-1
  marketTag: string;
}

export interface EquityPoint {
  ts: number;
  equityUsd: number;
  realizedPnlUsd: number;
}

export interface EngineRuntimeState {
  armed: boolean;
  mode: EngineMode;
  killSwitchEngaged: boolean;
  startingEquityUsd: number;
  equityUsd: number;
  availableCashUsd: number;
  totalExposureUsd: number;
  realizedPnlUsd: number;
  unrealizedPnlUsd: number;
  peakEquityUsd: number;
  currentDrawdownPct: number;
  totalClosedTrades: number;
  totalWins: number;
  winRatePct: number;
  profitFactor: number;
  avgTickToTradeUs: number;
  p99TickToTradeUs: number;
  ticksProcessed: number;
  uptimeSec: number;
  startedAt: number;
  maxOrderUsd: number;
}

export type PerpSymbol = 'BTC-PERP' | 'ETH-PERP' | 'SOL-PERP';

export interface PerpMarketSnapshot {
  symbol: PerpSymbol;
  markPrice: number;
  indexPrice: number;
  basisBps: number;
  fundingRatePct: number;       // 8h funding rate in % (e.g. 0.01 = 0.01%)
  fundingAprPct: number;        // Annualized funding APR in %
  nextFundingTs: number;
  cvd10sUsd: number;            // 10s rolling aggressive taker net delta ($)
  cvd30sUsd: number;            // 30s rolling aggressive taker net delta ($)
  takerBuyRatio: number;        // 0..1 share of aggressive buy volume
  liqLongUsd30s: number;
  liqShortUsd30s: number;
  lastUpdateTs: number;
}

export interface PerpLiquidationEvent {
  id: string;
  timestamp: number;
  symbol: PerpSymbol;
  side: 'LONG_LIQ' | 'SHORT_LIQ';
  price: number;
  notionalUsd: number;
}

export interface PerpPositionRecord {
  id: string;
  symbol: PerpSymbol;
  side: 'LONG' | 'SHORT';
  source: 'APEX_AUTO' | 'POLY_HEDGE' | 'MANUAL_OPERATOR';
  linkedMarketId?: string;
  leverage: number;
  marginUsd: number;
  notionalUsd: number;
  qty: number;
  entryPrice: number;
  markPrice: number;
  liquidationPrice: number;
  takeProfitPrice: number;
  stopLossPrice: number;
  trailingStopPrice: number | null;
  peakPrice: number;
  unrealizedPnlUsd: number;
  unrealizedRoePct: number;
  fundingPaidUsd: number;
  realizedPnlUsd: number | null;
  status: 'OPEN' | 'TRAILING' | 'CLOSED';
  openedAt: number;
  closedAt: number | null;
  closeReason: string | null;
  rationale: string;
}

export interface PerpDeskConfig {
  autoScalpEnabled: boolean;
  autoDeltaHedgeEnabled: boolean;
  defaultLeverage: number;          // 1..25x
  maxPerpNotionalUsd: number;
  defaultMarginUsd: number;
  takeProfitRoePct: number;         // e.g. 0.08 = +8% ROE
  stopLossRoePct: number;           // e.g. 0.04 = -4% ROE
  trailingActivationRoePct: number; // e.g. 0.035 = +3.5% ROE
  trailingDeltaPct: number;         // underlying move % trail
  hedgeRatio: number;               // 0..1 Polymarket delta hedge ratio
}

export type ApexRegime =
  | 'TREND_EXPANSION'
  | 'LIQ_CASCADE'
  | 'SQUEEZE_BREAKOUT'
  | 'MEAN_REVERT'
  | 'CHOP_SKIP';

export interface ApexFactorScore {
  id: string;
  label: string;
  score: number;      // -100 to +100
  weight: number;     // 0..1
  reading: string;
}

export interface ApexSignalState {
  compositeScore: number;   // -100 (strong short) to +100 (strong long)
  confidencePct: number;    // 0..100
  regime: ApexRegime;
  bias: 'LONG' | 'SHORT' | 'NEUTRAL';
  actionable: boolean;
  suggestedLeverage: number;
  expectedMoveBps: number;
  summary: string;
  factors: ApexFactorScore[];
  updatedAt: number;
}

export interface PerpAccountSummary {
  perpMarginUsedUsd: number;
  perpTotalNotionalUsd: number;
  perpUnrealizedPnlUsd: number;
  perpRealizedPnlUsd: number;
  perpFundingNetUsd: number;
  netBtcDeltaUsd: number;       // Combined Polymarket BTC equivalent delta + BTC-PERP notional
  polymarketBtcDeltaUsd: number;
  perpBtcDeltaUsd: number;
  openCount: number;
  closedCount: number;
  winRatePct: number;
}

// --- AI Self-Learning, OpenRouter & Mistake-Memory Types (Cold Plane -> Atomic Hot Plane) ---

export type AiProviderId = 'openrouter' | 'gemini';

export type GuardrailMetricKey =
  | 'toxicityScore'
  | 'spreadBps'
  | 'absVelocity'
  | 'absOfi'
  | 'secondsRemaining'
  | 'apexComposite'
  | 'apexAbsScore'
  | 'perpBasisBps'
  | 'cvd10sUsd'
  | 'rsi14'
  | 'bbPercentB'
  | 'bbWidthBps'
  | 'feedSpreadBps';

export type CriticVerdict = 'APPROVED' | 'CAUTION' | 'REJECTED' | 'SKIPPED';

export type OrderExecutionType = 'MAKER_POST_ONLY' | 'TAKER_IOC';

export interface SmartOrderRouterConfig {
  makerFirstEnabled: boolean;
  postOnlyCancelMs: number;          // Auto-cancel unfilled post-only quote after N ms (e.g. 500ms)
  urgencyEdgeThresholdPct: number;   // Edges >= this route IOC Taker immediately (e.g. 0.032 = 3.2%)
  makerRebateBps: number;            // Modeled Polymarket maker rebate (+5 bps)
  takerFeeBps: number;               // Modeled taker fee (-15 bps)
  adverseSpotMoveCancelBps: number;  // Auto-cancel if spot moves against quote by > N bps
}

export interface PendingMakerOrder {
  id: string;
  controllerId: StrategyId;
  controllerName: string;
  marketId: string;
  marketQuestion: string;
  side: 'YES' | 'NO';
  limitPrice: number;
  expectedMid: number;
  sizeUsd: number;
  netEdgePct: number;
  modelProb: number;
  placedAt: number;
  expiresAt: number;
  btcAnchorPrice: number;
  status: 'RESTING' | 'FILLED' | 'CANCELLED_ADVERSE' | 'CANCELLED_TIMEOUT';
}

export interface ExecutionQualityMetrics {
  totalOrdersRouted: number;
  makerOrdersSubmitted: number;
  makerOrdersFilled: number;
  makerCancelledAdverse: number;
  makerCancelledTimeout: number;
  takerOrdersFilled: number;
  makerFillRatePct: number;
  avgSlippageBps: number;
  avgMakerSlippageBps: number;
  avgTakerSlippageBps: number;
  avgExecutionLatencyUs: number;
  totalMakerRebatesUsd: number;
  totalTakerFeesUsd: number;
  netFeeSavingsUsd: number;
  l2WsUpdatesPerSec: number;
  l2WsSubscribedAssets: number;
}

export interface PersistenceStatus {
  enabled: boolean;
  filePath: string;
  loadedFromDisk: boolean;
  restoredJournalCount: number;
  restoredGuardrailsCount: number;
  restoredStrategiesCount: number;
  lastSavedAt: number | null;
  saveCount: number;
}

export interface LearningConfig {
  provider: AiProviderId;
  openRouterModel: string;
  geminiModel: string;
  ensembleCriticEnabled: boolean;    // Stage-2 adversarial Risk Critic pass to reject overfit rules
  criticModel: string;               // OpenRouter critic model (e.g. deepseek/deepseek-r1)
  autoLearnEveryNTrades: number;     // 0 = manual only, else trigger async cycle every N closed trades
  autoApplyGuardrails: boolean;      // automatically enable newly synthesized high-confidence guardrails
  autoApplyReworks: boolean;         // automatically apply parameter reworks with positive counterfactual replay
  autoPromoteTournamentWinners: boolean; // auto-graduate Walk-Forward Shadow Tournament winners
  tournamentMinShadowTrades: number; // e.g. 10 live shadow trades required for qualification
}

export interface TradeJournalEntry {
  id: string;
  timestamp: number;
  venue: 'polymarket' | 'perp';
  strategyId: StrategyId | 'ai_dynamic';
  strategyName: string;
  marketLabel: string;
  side: string;
  entryPrice: number;
  exitPrice: number;
  sizeUsd: number;
  pnlUsd: number;
  pnlPct: number;
  holdSec: number;
  closeReason: string;
  outcomeTag:
    | 'WIN'
    | 'STOP_LOSS'
    | 'TIME_DECAY'
    | 'TOXIC_ADVERSE'
    | 'SPREAD_DRAG'
    | 'SLIPPAGE_BLEED'
    | 'WHIPSAW';
  execution?: {
    orderType: OrderExecutionType;
    expectedPrice: number;
    actualFillPrice: number;
    slippageBps: number;
    executionLatencyUs: number;
    feeOrRebateUsd: number;
  };
  entrySnapshot: {
    btcSpot: number;
    velocityPerSec: number;
    ofiScore: number;
    spreadBps: number;
    toxicityScore: number;
    apexScore: number;
    apexRegime: ApexRegime;
    perpBasisBps: number;
    cvd10sUsd: number;
    rsi14: number;
    bbPercentB: number;
    bbWidthBps: number;
    secondsRemaining: number;
    feedSpreadBps: number;
  };
  operatorNote: string;
}

export interface MistakeCluster {
  id: string;
  label: string;
  strategyName: string;
  outcomeTag: TradeJournalEntry['outcomeTag'];
  lossCount: number;
  totalLossUsd: number;
  avgToxicity: number;
  avgSpreadBps: number;
  avgHoldSec: number;
  dominantRegime: ApexRegime;
  suggestedMetric: GuardrailMetricKey;
  suggestedOp: '>' | '<';
  suggestedThreshold: number;
}

export interface MistakeGuardrailRule {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  source: 'AI_LEARNED' | 'AUTO_CLUSTER' | 'OPERATOR';
  strategyScope: StrategyId | '*';
  metric: GuardrailMetricKey;
  op: '>' | '<';
  threshold: number;
  hitsBlocked: number;
  replayLossesAvoided: number;
  replayWinsBlocked: number;
  estimatedPnlImpactUsd: number;
  criticVerdict?: CriticVerdict;
  criticScore?: number;
  criticNote?: string;
  createdAt: number;
}

export interface StrategyReworkPatch {
  minEdgePct?: number;
  cooldownSec?: number;
  maxSpreadBps?: number;
  kellyMultiplier?: number;
  maxAllocationUsd?: number;
  tripleBarrier?: Partial<TripleBarrierConfig>;
}

export interface StrategyReworkProposal {
  id: string;
  strategyId: StrategyId;
  strategyName: string;
  rationale: string;
  evidenceCount: number;
  estimatedPnlDeltaUsd: number;
  patch: StrategyReworkPatch;
  previousConfig?: StrategyReworkPatch;
  criticVerdict?: CriticVerdict;
  criticScore?: number;
  criticNote?: string;
  status: 'PENDING' | 'APPLIED' | 'ROLLED_BACK' | 'DISMISSED';
  createdAt: number;
  appliedAt: number | null;
}

export interface DynamicStrategyRuleCondition {
  metric: GuardrailMetricKey;
  op: '>' | '<';
  threshold: number;
}

export type ShadowTournamentStatus =
  | 'QUALIFYING'
  | 'READY_TO_PROMOTE'
  | 'PROMOTED_LIVE'
  | 'ELIMINATED';

export interface AiDynamicStrategy {
  id: string;
  name: string;
  thesis: string;
  enabled: boolean;
  shadowOnly: boolean;
  sideLogic: 'BUY_YES' | 'BUY_NO' | 'FOLLOW_APEX';
  rules: DynamicStrategyRuleCondition[];
  minEdgePct: number;
  maxAllocationUsd: number;
  cooldownSec: number;
  tripleBarrier: TripleBarrierConfig;
  criticVerdict?: CriticVerdict;
  criticScore?: number;
  criticNote?: string;
  tournamentStatus: ShadowTournamentStatus;
  stats: {
    signalsFired: number;
    shadowOpen: number;
    shadowWins: number;
    shadowLosses: number;
    shadowPnlUsd: number;
    shadowSharpe: number;
    shadowMaxDrawdownUsd: number;
    shadowPeakPnlUsd: number;
    shadowReturnsPct: number[];
    liveTrades: number;
    livePnlUsd: number;
  };
  createdAt: number;
}

export interface LearningCycleReport {
  id: string;
  timestamp: number;
  trigger: 'manual' | 'auto' | 'telegram';
  provider: AiProviderId;
  model: string;
  criticModel?: string | null;
  criticRejectedCount?: number;
  latencyMs: number;
  tradesAnalyzed: number;
  tracesAnalyzed: number;
  headline: string;
  rootCauseAnalysis: string;
  mistakePatterns: string[];
  guardrailsCreated: number;
  proposalsCreated: number;
  strategiesCreated: number;
  rawSummary: string;
}

export interface LearningSystemState {
  config: LearningConfig;
  status: {
    openRouterConfigured: boolean;
    geminiConfigured: boolean;
    running: boolean;
    stage: 'idle' | 'proposing' | 'critiquing';
    lastRunAt: number | null;
    lastError: string | null;
    hotLoopBlockingUs: number;
    guardrailEvalUs: number;
    totalCyclesRun: number;
    tradesSinceLastCycle: number;
  };
  persistence: PersistenceStatus;
  availableOpenRouterModels: Array<{ id: string; label: string; tier: string }>;
  journal: TradeJournalEntry[];
  mistakeClusters: MistakeCluster[];
  guardrails: MistakeGuardrailRule[];
  proposals: StrategyReworkProposal[];
  dynamicStrategies: AiDynamicStrategy[];
  reports: LearningCycleReport[];
}

// --- BTC 5m Microsecond Arbitrage, Dynamic Fraction-of-Second Reversal & Headless Agent ---

export interface MicroArbConfig {
  enabled: boolean;
  dynamicFlipEnabled: boolean;       // Enable sub-second YES <-> NO dynamic position reversal
  minVenueQuorum: number;            // Minimum independent exchanges confirming direction (2..5)
  minMicroEdgePct: number;           // Minimum stale-CLOB lag edge to snipe IOC (e.g. 0.011 = 1.1%)
  entryCooldownMs: number;           // Sub-second entry cooldown in ms (e.g. 650ms)
  minFlipIntervalMs: number;         // Anti-whipsaw floor between flips in ms (e.g. 550ms)
  flipImpulseUsd: number;            // 250ms/1s adverse impulse ($) to trigger instant flip
  flipProbShiftPct: number;          // Fair-prob shift against open side to trigger flip (e.g. 0.055)
  maxFlipsPerWindow: number;         // Max reversals allowed inside a single 5m window (1..8)
  maxSizeUsd: number;                // Max IOC micro-arb size per 5m leg
}

export interface MicroFlipEvent {
  id: string;
  timestamp: number;
  marketId: string;
  fromSide: 'YES' | 'NO';
  toSide: 'YES' | 'NO';
  trigger:
    | 'STRIKE_CROSS'
    | 'QUORUM_SNAP'
    | 'PERP_CVD_FLIP'
    | 'ODDS_DETERIORATION'
    | 'HARD_LOSS_SWITCH'
    | 'AGENT_OVERRIDE';
  flipLatencyUs: number;
  closedPnlUsd: number;
  oldExitPrice: number;
  newEntryPrice: number;
  quorumCount: number;
  impulse250msUsd: number;
  btcSpot: number;
  priceToBeat: number;
  detail: string;
}

export interface MicroArbTelemetry {
  config: MicroArbConfig;
  headlessMode: boolean;
  agentAuthRequired: boolean;
  decisionLatencyUs: number;
  lastDecisionAt: number | null;
  liveBias: 'UP' | 'DOWN' | 'FLAT';
  liveEdgeBps: number;
  fairUpProb: number;
  quorumCount: number;
  quorumDirection: -1 | 0 | 1;
  impulse250msUsd: number;
  impulse1sUsd: number;
  flipsThisWindow: number;
  totalMicroEntries: number;
  totalDynamicFlips: number;
  avgFlipLatencyUs: number;
  recentFlips: MicroFlipEvent[];
}

export interface EngineSnapshot {
  engine: EngineRuntimeState;
  btc: AggregatedBtcState;
  feeds: FeedSourceStatus[];
  markets: PolymarketContract[];
  strategies: StrategyControllerConfig[];
  strategyMetrics: Record<StrategyId, StrategyMetrics>;
  activeExecutors: PositionExecutorRecord[];
  closedExecutors: PositionExecutorRecord[];
  pendingMakerOrders: PendingMakerOrder[];
  routerConfig: SmartOrderRouterConfig;
  executionQuality: ExecutionQualityMetrics;
  microArb: MicroArbTelemetry;
  traces: DecisionTrace[];
  protections: ProtectionRulesConfig;
  locks: ProtectionLock[];
  telegram: TelegramStatus;
  telegramLog: TelegramMessage[];
  clob: PolymarketClobStatus;
  catalysts: NewsCatalystEvent[];
  equityCurve: EquityPoint[];
  apex: ApexSignalState;
  perpMarkets: PerpMarketSnapshot[];
  perpLiquidations: PerpLiquidationEvent[];
  perpPositions: PerpPositionRecord[];
  perpClosedPositions: PerpPositionRecord[];
  perpConfig: PerpDeskConfig;
  perpSummary: PerpAccountSummary;
  learning: LearningSystemState;
}
