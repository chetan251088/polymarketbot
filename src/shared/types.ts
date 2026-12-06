export type EngineMode = 'paper' | 'stop_entry' | 'halted';

export type StrategyId =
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
    | 'Directional HFT'
    | 'Market Making'
    | 'Arbitrage'
    | 'Microstructure'
    | 'Event Catalyst'
    | 'Freqtrade Confluence'
    | 'Hummingbot Grid';
  origin:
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

export type FeedId = 'binance' | 'coinbase' | 'bybit' | 'polymarket_gamma' | 'polymarket_clob';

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

export interface TelegramStatus {
  liveConnected: boolean;
  botUsername: string | null;
  chatConfigured: boolean;
  maskedChatId: string | null;
  alertsEnabled: boolean;
  alertOnEntry: boolean;
  alertOnExit: boolean;
  alertOnProtection: boolean;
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
  traces: DecisionTrace[];
  protections: ProtectionRulesConfig;
  locks: ProtectionLock[];
  telegram: TelegramStatus;
  telegramLog: TelegramMessage[];
  clob: PolymarketClobStatus;
  catalysts: NewsCatalystEvent[];
  equityCurve: EquityPoint[];
}
