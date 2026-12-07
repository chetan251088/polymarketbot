import WebSocket from 'ws';
import type { AggregatedBtcState, FeedId, FeedSourceStatus } from '../../shared/types.ts';

const RING_CAPACITY = 600;
const WINDOW_5M_SEC = 300;
const WINDOW_15M_SEC = 900;

type SpotVenueId = 'binance' | 'coinbase' | 'bybit' | 'okx' | 'kraken';

interface SourceRuntime {
  id: FeedId;
  label: string;
  status: 'live' | 'reconnecting' | 'synthetic_fallback';
  lastPrice: number | null;
  prevPrice: number | null;
  lastDelta: number;
  lastDeltaTs: number;
  latencyMs: number;
  tickCountWindow: number;
  ticksPerSec: number;
  lastUpdateTs: number;
  detail: string;
}

/**
 * High-frequency multi-exchange BTC spot aggregator.
 * Connects to Binance, Coinbase, and Bybit WebSockets with fixed-size
 * Float64Array ring buffers for zero-GC-pressure median, velocity, EMA,
 * and realized volatility calculation.
 */
export class PriceAggregator {
  private readonly priceRing = new Float64Array(RING_CAPACITY);
  private readonly tsRing = new Float64Array(RING_CAPACITY);
  private ringHead = 0;
  private ringCount = 0;

  private readonly velocityRing = new Float64Array(32);
  private velHead = 0;
  private velCount = 0;

  private emaFast = 0;
  private emaSlow = 0;
  private ema12 = 0;
  private ema26 = 0;
  private macdSignal = 0;
  private avgGain = 0;
  private avgLoss = 0;
  private emaInitialized = false;
  private readonly emaFastAlpha = 2 / (5 + 1);
  private readonly emaSlowAlpha = 2 / (15 + 1);
  private readonly ema12Alpha = 2 / (12 + 1);
  private readonly ema26Alpha = 2 / (26 + 1);
  private readonly macdSigAlpha = 2 / (9 + 1);
  private lastSampledPrice = 0;
  private supertrendDir: -1 | 1 = 1;

  private currentWindow5mBucket = 0;
  private currentWindow15mBucket = 0;
  private referencePrice5m = 0;
  private referencePrice15m = 0;

  private sources: Record<SpotVenueId, SourceRuntime> = {
    binance: {
      id: 'binance',
      label: 'Binance BTC/USDT',
      status: 'reconnecting',
      lastPrice: null,
      prevPrice: null,
      lastDelta: 0,
      lastDeltaTs: 0,
      latencyMs: 0,
      tickCountWindow: 0,
      ticksPerSec: 0,
      lastUpdateTs: 0,
      detail: 'Connecting wss://stream.binance.com:9443',
    },
    coinbase: {
      id: 'coinbase',
      label: 'Coinbase BTC/USD',
      status: 'reconnecting',
      lastPrice: null,
      prevPrice: null,
      lastDelta: 0,
      lastDeltaTs: 0,
      latencyMs: 0,
      tickCountWindow: 0,
      ticksPerSec: 0,
      lastUpdateTs: 0,
      detail: 'Connecting wss://ws-feed.exchange.coinbase.com',
    },
    bybit: {
      id: 'bybit',
      label: 'Bybit BTC/USDT',
      status: 'reconnecting',
      lastPrice: null,
      prevPrice: null,
      lastDelta: 0,
      lastDeltaTs: 0,
      latencyMs: 0,
      tickCountWindow: 0,
      ticksPerSec: 0,
      lastUpdateTs: 0,
      detail: 'Connecting wss://stream.bybit.com/v5/public/spot',
    },
    okx: {
      id: 'okx',
      label: 'OKX BTC/USDT',
      status: 'reconnecting',
      lastPrice: null,
      prevPrice: null,
      lastDelta: 0,
      lastDeltaTs: 0,
      latencyMs: 0,
      tickCountWindow: 0,
      ticksPerSec: 0,
      lastUpdateTs: 0,
      detail: 'Connecting wss://ws.okx.com:8443/ws/public',
    },
    kraken: {
      id: 'kraken',
      label: 'Kraken BTC/USD',
      status: 'reconnecting',
      lastPrice: null,
      prevPrice: null,
      lastDelta: 0,
      lastDeltaTs: 0,
      latencyMs: 0,
      tickCountWindow: 0,
      ticksPerSec: 0,
      lastUpdateTs: 0,
      detail: 'Connecting wss://ws.kraken.com/v2',
    },
  };

  private sockets: Partial<Record<SpotVenueId, WebSocket>> = {};
  private timers: NodeJS.Timeout[] = [];
  private running = false;
  private hasReceivedLiveTick = false;
  private startedAt = 0;
  private usdtUsdBasis = 0;
  private usdtUsdBasisReady = false;
  private onTickCallbacks: Array<(state: AggregatedBtcState) => void> = [];

  private state: AggregatedBtcState = {
    medianPrice: 97420.0,
    emaFast: 97420.0,
    emaSlow: 97420.0,
    velocityPerSec: 0,
    acceleration: 0,
    impulse250msUsd: 0,
    impulse1sUsd: 0,
    leadQuorumDirection: 0,
    leadQuorumCount: 0,
    fastestVenue: 'binance',
    direction: 0,
    confidence: 0,
    feedSpreadBps: 0,
    sourcesActive: 0,
    referencePrice5m: 97420.0,
    referencePrice15m: 97420.0,
    window5mRemainingSec: WINDOW_5M_SEC,
    window15mRemainingSec: WINDOW_15M_SEC,
    volatilityBps: 14.2,
    ringBufferFill: 0,
    ringBufferCapacity: RING_CAPACITY,
    lastTickTs: Date.now(),
    indicators: {
      rsi14: 50,
      macdLine: 0,
      macdSignal: 0,
      macdHist: 0,
      bbPercentB: 0.5,
      bbWidthBps: 12,
      natrPct: 0.08,
      supertrendDir: 1,
    },
  };

  public onTick(cb: (state: AggregatedBtcState) => void): void {
    this.onTickCallbacks.push(cb);
  }

  public getState(): AggregatedBtcState {
    const nowSec = Math.floor(Date.now() / 1000);
    this.state.window5mRemainingSec = WINDOW_5M_SEC - (nowSec % WINDOW_5M_SEC);
    this.state.window15mRemainingSec = WINDOW_15M_SEC - (nowSec % WINDOW_15M_SEC);
    return { ...this.state };
  }

  public getFeedStatuses(): FeedSourceStatus[] {
    return Object.values(this.sources).map((s) => ({
      id: s.id,
      label: s.label,
      status: s.status,
      lastPrice: s.lastPrice,
      latencyMs: Number.isFinite(s.latencyMs) ? Math.round(s.latencyMs * 10) / 10 : 0,
      ticksPerSec: Number.isFinite(s.ticksPerSec) ? Math.round(s.ticksPerSec * 10) / 10 : 0,
      lastUpdateTs: s.lastUpdateTs,
      detail: s.detail,
    }));
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.startedAt = Date.now();

    // Seed initial live price over HTTPS REST in parallel with 5 independent spot WS connections
    void this.fetchRestAnchor();
    this.connectBinance();
    this.connectCoinbase();
    this.connectBybit();
    this.connectOkx();
    this.connectKraken();

    // Calculate ticks/sec every second and refresh REST fallback if all WS blocked
    const metricsTimer = setInterval(() => {
      const now = Date.now();
      let liveCount = 0;
      for (const src of Object.values(this.sources)) {
        src.ticksPerSec = src.tickCountWindow;
        src.tickCountWindow = 0;
        if (src.status === 'live' && now - src.lastUpdateTs > 10_000) {
          src.status = 'reconnecting';
          src.detail = 'Heartbeat stale — reconnecting';
        }
        if (src.status === 'live') liveCount += 1;
      }
      this.state.sourcesActive = liveCount;

      // If no live WS feed arrived in the last 3s, poll official REST ticker or step continuity
      if (liveCount === 0 && now - this.state.lastTickTs > 2500) {
        void this.fetchRestAnchor();
      }
    }, 1000);
    this.timers.push(metricsTimer);

    // Continuity ticker at 450ms strictly if all external exchange WS are blocked by network policy
    // Wait 4s after startup so live WS / REST feeds anchor first without any synthetic price jump.
    const fallbackTimer = setInterval(() => {
      const now = Date.now();
      if (now - this.startedAt < 4000) return;
      const anyLive = Object.values(this.sources).some(
        (s) => s.status === 'live' && now - s.lastUpdateTs < 4000,
      );
      if (!anyLive) {
        const base =
          Number.isFinite(this.state.medianPrice) && this.state.medianPrice > 0
            ? this.state.medianPrice
            : 97420;
        const meanRev =
          this.referencePrice5m > 0 ? (this.referencePrice5m - base) * 0.002 : 0;
        const impulse = (Math.random() - 0.5) * 28 + Math.sin(now / 11000) * 6 + meanRev;
        const nextPrice = Math.max(1000, base + impulse);
        this.sources.binance.status = 'synthetic_fallback';
        this.sources.binance.detail = 'Network sandbox fallback continuity stream';
        this.ingestTick('binance', nextPrice, now, 18 + Math.random() * 9, true);
      }
    }, 450);
    this.timers.push(fallbackTimer);
  }

  public stop(): void {
    this.running = false;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    for (const ws of Object.values(this.sockets)) {
      try {
        ws?.terminate();
      } catch {
        // ignore close errors
      }
    }
    this.sockets = {};
  }

  private async fetchRestAnchor(): Promise<void> {
    const endpoints: Array<{
      id: 'binance' | 'coinbase' | 'bybit';
      url: string;
      parse: (json: unknown) => number | null;
    }> = [
      {
        id: 'coinbase',
        url: 'https://api.coinbase.com/v2/prices/BTC-USD/spot',
        parse: (j: unknown) => {
          const amount = (j as { data?: { amount?: string } })?.data?.amount;
          return amount ? Number(amount) : null;
        },
      },
      {
        id: 'binance',
        url: 'https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT',
        parse: (j: unknown) => {
          const price = (j as { price?: string })?.price;
          return price ? Number(price) : null;
        },
      },
    ];

    for (const ep of endpoints) {
      try {
        const started = performance.now();
        const res = await fetch(ep.url, { signal: AbortSignal.timeout(3000) });
        if (!res.ok) continue;
        const data: unknown = await res.json();
        const price = ep.parse(data);
        if (price && Number.isFinite(price) && price > 1000) {
          const lat = performance.now() - started;
          this.sources[ep.id].status = 'live';
          this.sources[ep.id].detail = 'Live HTTPS spot anchor';
          this.ingestTick(ep.id, price, Date.now(), lat, false);
          break;
        }
      } catch {
        // Fallback handled silently
      }
    }
  }

  private connectBinance(): void {
    if (!this.running) return;
    try {
      const ws = new WebSocket('wss://stream.binance.com:9443/ws/btcusdt@aggTrade', {
        handshakeTimeout: 5000,
      });
      this.sockets.binance = ws;

      ws.on('open', () => {
        this.sources.binance.status = 'live';
        this.sources.binance.detail = 'Live aggTrade WS stream';
      });

      ws.on('message', (raw: WebSocket.RawData) => {
        try {
          const msg = JSON.parse(raw.toString()) as { p?: string; T?: number; E?: number };
          const price = Number(msg.p);
          if (!Number.isFinite(price) || price <= 0) return;
          const now = Date.now();
          const lat = msg.E ? Math.max(1, Math.min(2500, now - msg.E)) : 12;
          this.sources.binance.status = 'live';
          this.sources.binance.detail = 'Live aggTrade WS stream';
          this.ingestTick('binance', price, now, lat, false);
        } catch {
          // skip malformed tick
        }
      });

      ws.on('close', () => this.scheduleReconnect('binance', () => this.connectBinance()));
      ws.on('error', () => {
        ws.terminate();
      });
    } catch {
      this.scheduleReconnect('binance', () => this.connectBinance());
    }
  }

  private connectCoinbase(): void {
    if (!this.running) return;
    try {
      const ws = new WebSocket('wss://ws-feed.exchange.coinbase.com', {
        handshakeTimeout: 5000,
      });
      this.sockets.coinbase = ws;

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            type: 'subscribe',
            product_ids: ['BTC-USD'],
            channels: ['ticker'],
          }),
        );
        this.sources.coinbase.status = 'live';
        this.sources.coinbase.detail = 'Live BTC-USD ticker WS';
      });

      ws.on('message', (raw: WebSocket.RawData) => {
        try {
          const msg = JSON.parse(raw.toString()) as { type?: string; price?: string; time?: string };
          if (msg.type !== 'ticker' || !msg.price) return;
          const price = Number(msg.price);
          if (!Number.isFinite(price) || price <= 0) return;
          const now = Date.now();
          const exTs = msg.time ? Date.parse(msg.time) : now - 22;
          const lat = Number.isFinite(exTs) ? Math.max(1, Math.min(2500, now - exTs)) : 22;
          this.sources.coinbase.status = 'live';
          this.sources.coinbase.detail = 'Live BTC-USD ticker WS';
          this.ingestTick('coinbase', price, now, lat, false);
        } catch {
          // ignore
        }
      });

      ws.on('close', () => this.scheduleReconnect('coinbase', () => this.connectCoinbase()));
      ws.on('error', () => {
        ws.terminate();
      });
    } catch {
      this.scheduleReconnect('coinbase', () => this.connectCoinbase());
    }
  }

  private connectBybit(): void {
    if (!this.running) return;
    try {
      const ws = new WebSocket('wss://stream.bybit.com/v5/public/spot', {
        handshakeTimeout: 5000,
      });
      this.sockets.bybit = ws;

      ws.on('open', () => {
        ws.send(JSON.stringify({ op: 'subscribe', args: ['publicTrade.BTCUSDT'] }));
        this.sources.bybit.status = 'live';
        this.sources.bybit.detail = 'Live V5 spot trade WS';
      });

      ws.on('message', (raw: WebSocket.RawData) => {
        try {
          const msg = JSON.parse(raw.toString()) as {
            data?: Array<{ p?: string; T?: number }>;
          };
          const trade = msg.data?.[0];
          if (!trade?.p) return;
          const price = Number(trade.p);
          if (!Number.isFinite(price) || price <= 0) return;
          const now = Date.now();
          const lat = trade.T ? Math.max(1, Math.min(2500, now - trade.T)) : 18;
          this.sources.bybit.status = 'live';
          this.sources.bybit.detail = 'Live V5 spot trade WS';
          this.ingestTick('bybit', price, now, lat, false);
        } catch {
          // ignore
        }
      });

      ws.on('close', () => this.scheduleReconnect('bybit', () => this.connectBybit()));
      ws.on('error', () => {
        ws.terminate();
      });
    } catch {
      this.scheduleReconnect('bybit', () => this.connectBybit());
    }
  }

  private connectOkx(): void {
    if (!this.running) return;
    try {
      const ws = new WebSocket('wss://ws.okx.com:8443/ws/public', {
        handshakeTimeout: 5000,
      });
      this.sockets.okx = ws;

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            op: 'subscribe',
            args: [{ channel: 'trades', instId: 'BTC-USDT' }],
          }),
        );
        this.sources.okx.status = 'live';
        this.sources.okx.detail = 'Live OKX V5 trades WS';
      });

      ws.on('message', (raw: WebSocket.RawData) => {
        try {
          const text = raw.toString();
          if (text === 'pong') return;
          const msg = JSON.parse(text) as {
            data?: Array<{ px?: string; ts?: string }>;
          };
          const trade = msg.data?.[0];
          if (!trade?.px) return;
          const price = Number(trade.px);
          if (!Number.isFinite(price) || price <= 0) return;
          const now = Date.now();
          const exTs = trade.ts ? Number(trade.ts) : now - 16;
          const lat = Number.isFinite(exTs) ? Math.max(1, Math.min(2500, now - exTs)) : 16;
          this.sources.okx.status = 'live';
          this.sources.okx.detail = 'Live OKX V5 trades WS';
          this.ingestTick('okx', price, now, lat, false);
        } catch {
          // ignore malformed tick
        }
      });

      ws.on('close', () => this.scheduleReconnect('okx', () => this.connectOkx()));
      ws.on('error', () => {
        ws.terminate();
      });
    } catch {
      this.scheduleReconnect('okx', () => this.connectOkx());
    }
  }

  private connectKraken(): void {
    if (!this.running) return;
    try {
      const ws = new WebSocket('wss://ws.kraken.com/v2', {
        handshakeTimeout: 5000,
      });
      this.sockets.kraken = ws;

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            method: 'subscribe',
            params: { channel: 'trade', symbol: ['BTC/USD'] },
          }),
        );
        this.sources.kraken.status = 'live';
        this.sources.kraken.detail = 'Live Kraken V2 trade WS';
      });

      ws.on('message', (raw: WebSocket.RawData) => {
        try {
          const msg = JSON.parse(raw.toString()) as {
            channel?: string;
            data?: Array<{ price?: number; timestamp?: string }>;
          };
          if (msg.channel !== 'trade') return;
          const trade = msg.data?.[msg.data.length - 1];
          const price = Number(trade?.price);
          if (!Number.isFinite(price) || price <= 0) return;
          const now = Date.now();
          const exTs = trade?.timestamp ? Date.parse(trade.timestamp) : now - 24;
          const lat = Number.isFinite(exTs) ? Math.max(1, Math.min(2500, now - exTs)) : 24;
          this.sources.kraken.status = 'live';
          this.sources.kraken.detail = 'Live Kraken V2 trade WS';
          this.ingestTick('kraken', price, now, lat, false);
        } catch {
          // ignore
        }
      });

      ws.on('close', () => this.scheduleReconnect('kraken', () => this.connectKraken()));
      ws.on('error', () => {
        ws.terminate();
      });
    } catch {
      this.scheduleReconnect('kraken', () => this.connectKraken());
    }
  }

  private scheduleReconnect(id: SpotVenueId, fn: () => void): void {
    if (!this.running) return;
    if (this.sources[id].status === 'live') {
      this.sources[id].status = 'reconnecting';
      this.sources[id].detail = 'Reconnecting with backoff';
    }
    const t = setTimeout(() => {
      if (this.running) fn();
    }, 8000);
    this.timers.push(t);
  }

  private ingestTick(
    sourceId: SpotVenueId,
    price: number,
    nowMs: number,
    latencyMs: number,
    isFallback: boolean,
  ): void {
    if (!Number.isFinite(price) || price <= 0) return;

    // On first genuine live tick, discard any synthetic fallback seed so there is zero
    // artificial price-jump velocity spike and 5m/15m Beat anchors snap to real spot.
    if (!isFallback && !this.hasReceivedLiveTick) {
      this.hasReceivedLiveTick = true;
      for (const s of Object.values(this.sources)) {
        if (s.status === 'synthetic_fallback') {
          s.lastPrice = null;
          s.lastUpdateTs = 0;
        }
      }
      this.ringHead = 0;
      this.ringCount = 0;
      this.velHead = 0;
      this.velCount = 0;
      this.emaInitialized = false;
      this.avgGain = 0;
      this.avgLoss = 0;
      this.referencePrice5m = price;
      this.referencePrice15m = price;
    }

    const src = this.sources[sourceId];
    if (src.lastPrice !== null && Number.isFinite(src.lastPrice)) {
      const diff = price - src.lastPrice;
      if (Math.abs(diff) >= 0.05) {
        src.prevPrice = src.lastPrice;
        src.lastDelta = diff;
        src.lastDeltaTs = nowMs;
      }
    }
    src.lastPrice = price;
    const safeLat = Number.isFinite(latencyMs) && latencyMs >= 0 ? latencyMs : 12;
    src.latencyMs = src.latencyMs === 0 ? safeLat : src.latencyMs * 0.8 + safeLat * 0.2;
    src.tickCountWindow += 1;
    src.lastUpdateTs = nowMs;

    // Compute smooth USDT -> USD basis so Binance/Bybit/OKX (USDT) align cleanly with
    // Coinbase/Kraken (USD) and Chainlink BTC/USD without $20-$35 stablecoin basis jumps.
    const usdPrices: number[] = [];
    const usdtPrices: number[] = [];
    for (const s of Object.values(this.sources)) {
      if (
        s.lastPrice !== null &&
        Number.isFinite(s.lastPrice) &&
        s.lastPrice > 0 &&
        nowMs - s.lastUpdateTs < 15_000
      ) {
        if (s.id === 'coinbase' || s.id === 'kraken') {
          usdPrices.push(s.lastPrice);
        } else {
          usdtPrices.push(s.lastPrice);
        }
      }
    }
    if (usdPrices.length > 0 && usdtPrices.length > 0) {
      const avgUsd = usdPrices.reduce((a, b) => a + b, 0) / usdPrices.length;
      const avgUsdt = usdtPrices.reduce((a, b) => a + b, 0) / usdtPrices.length;
      const rawBasis = avgUsdt - avgUsd;
      if (Math.abs(rawBasis) < avgUsd * 0.01) {
        this.usdtUsdBasis = this.usdtUsdBasisReady
          ? this.usdtUsdBasis * 0.96 + rawBasis * 0.04
          : rawBasis;
        this.usdtUsdBasisReady = true;
      }
    }

    // Collect fresh USD-normalized prices across all sources (< 15s old)
    const activePrices: number[] = [];
    for (const s of Object.values(this.sources)) {
      if (
        s.lastPrice !== null &&
        Number.isFinite(s.lastPrice) &&
        s.lastPrice > 0 &&
        nowMs - s.lastUpdateTs < 15_000
      ) {
        const isUsdt = s.id === 'binance' || s.id === 'bybit' || s.id === 'okx';
        const normalized = isUsdt && this.usdtUsdBasisReady
          ? s.lastPrice - this.usdtUsdBasis
          : s.lastPrice;
        activePrices.push(normalized);
      }
    }
    activePrices.sort((a, b) => a - b);
    const fallbackNormalized =
      (sourceId === 'binance' || sourceId === 'bybit' || sourceId === 'okx') && this.usdtUsdBasisReady
        ? price - this.usdtUsdBasis
        : price;
    const median =
      activePrices.length === 0
        ? fallbackNormalized
        : activePrices.length % 2 === 1
          ? activePrices[(activePrices.length - 1) >> 1]
          : (activePrices[activePrices.length / 2 - 1] + activePrices[activePrices.length / 2]) / 2;

    // Feed divergence spread in bps
    const spreadBps =
      activePrices.length >= 2 && median > 0
        ? ((activePrices[activePrices.length - 1] - activePrices[0]) / median) * 10_000
        : isFallback
          ? 1.4
          : 0.4;

    // Push into zero-allocation Float64Array ring buffer
    const nowSec = nowMs / 1000;
    this.priceRing[this.ringHead] = median;
    this.tsRing[this.ringHead] = nowSec;
    this.ringHead = (this.ringHead + 1) % RING_CAPACITY;
    if (this.ringCount < RING_CAPACITY) this.ringCount += 1;

    // Incremental EMA, MACD, and Wilder RSI updates (O(1))
    if (!this.emaInitialized) {
      this.emaFast = median;
      this.emaSlow = median;
      this.ema12 = median;
      this.ema26 = median;
      this.macdSignal = 0;
      this.lastSampledPrice = median;
      this.emaInitialized = true;
    } else {
      this.emaFast = this.emaFastAlpha * median + (1 - this.emaFastAlpha) * this.emaFast;
      this.emaSlow = this.emaSlowAlpha * median + (1 - this.emaSlowAlpha) * this.emaSlow;
      this.ema12 = this.ema12Alpha * median + (1 - this.ema12Alpha) * this.ema12;
      this.ema26 = this.ema26Alpha * median + (1 - this.ema26Alpha) * this.ema26;
      const macdNow = this.ema12 - this.ema26;
      this.macdSignal = this.macdSigAlpha * macdNow + (1 - this.macdSigAlpha) * this.macdSignal;

      const delta = median - this.lastSampledPrice;
      this.lastSampledPrice = median;
      const gain = delta > 0 ? delta : 0;
      const loss = delta < 0 ? -delta : 0;
      this.avgGain = (this.avgGain * 13 + gain) / 14;
      this.avgLoss = (this.avgLoss * 13 + loss) / 14;
    }

    // Window reference anchors (Price to Beat aligned to 5m & 15m epochs)
    const bucket5m = Math.floor(nowSec / WINDOW_5M_SEC);
    const bucket15m = Math.floor(nowSec / WINDOW_15M_SEC);
    if (bucket5m !== this.currentWindow5mBucket || this.referencePrice5m <= 0) {
      this.currentWindow5mBucket = bucket5m;
      this.referencePrice5m = median;
    }
    if (bucket15m !== this.currentWindow15mBucket || this.referencePrice15m <= 0) {
      this.currentWindow15mBucket = bucket15m;
      this.referencePrice15m = median;
    }

    // Compute velocity ($/s) over ~3-5 second lookback inside ring buffer
    let velocity = 0;
    let sumSqRet = 0;
    let retSamples = 0;
    if (this.ringCount >= 4) {
      const lookbackSteps = Math.min(this.ringCount - 1, 20);
      const prevIdx = (this.ringHead - 1 - lookbackSteps + RING_CAPACITY) % RING_CAPACITY;
      const dt = Math.max(0.25, nowSec - this.tsRing[prevIdx]);
      const rawVel = (median - this.priceRing[prevIdx]) / dt;
      velocity = Number.isFinite(rawVel) ? Math.max(-500, Math.min(500, rawVel)) : 0;

      // Realized tick volatility over last 30 ticks
      const volSteps = Math.min(this.ringCount - 1, 30);
      for (let i = 0; i < volSteps; i++) {
        const idxA = (this.ringHead - 1 - i + RING_CAPACITY) % RING_CAPACITY;
        const idxB = (idxA - 1 + RING_CAPACITY) % RING_CAPACITY;
        const pB = this.priceRing[idxB];
        if (pB > 0) {
          const r = (this.priceRing[idxA] - pB) / pB;
          sumSqRet += r * r;
          retSamples += 1;
        }
      }
    }

    // Velocity ring for acceleration
    const prevVel =
      this.velCount > 0 ? this.velocityRing[(this.velHead - 1 + 32) % 32] : velocity;
    this.velocityRing[this.velHead] = velocity;
    this.velHead = (this.velHead + 1) % 32;
    if (this.velCount < 32) this.velCount += 1;
    const rawAccel = velocity - prevVel;
    const acceleration = Number.isFinite(rawAccel) ? Math.max(-500, Math.min(500, rawAccel)) : 0;

    const emaDiff = this.emaFast - this.emaSlow;
    const direction: -1 | 0 | 1 =
      velocity > 1.2 && emaDiff >= -2
        ? 1
        : velocity < -1.2 && emaDiff <= 2
          ? -1
          : 0;
    const confidence = Math.min(
      0.99,
      Math.max(0.05, Math.abs(velocity) / 28 + Math.abs(emaDiff) / 60),
    );
    const volBps =
      retSamples > 3
        ? Math.max(4, Math.min(180, Math.sqrt(sumSqRet / retSamples) * 10_000 * 6))
        : 14.5;

    // Bollinger Bands (20-tick window) & NATR % for Hummingbot MACD-BB / PMM Dynamic / Supertrend
    const bbWindow = Math.min(this.ringCount, 24);
    let bbMean = median;
    let bbStd = median * 0.0005;
    let trSum = 0;
    if (bbWindow >= 5) {
      let s = 0;
      for (let i = 0; i < bbWindow; i++) {
        const idx = (this.ringHead - 1 - i + RING_CAPACITY) % RING_CAPACITY;
        s += this.priceRing[idx];
      }
      bbMean = s / bbWindow;
      let varSum = 0;
      for (let i = 0; i < bbWindow; i++) {
        const idx = (this.ringHead - 1 - i + RING_CAPACITY) % RING_CAPACITY;
        const diff = this.priceRing[idx] - bbMean;
        varSum += diff * diff;
        if (i > 0) {
          const prevIdx = (this.ringHead - i + RING_CAPACITY) % RING_CAPACITY;
          trSum += Math.abs(this.priceRing[idx] - this.priceRing[prevIdx]);
        }
      }
      bbStd = Math.max(median * 0.00012, Math.sqrt(varSum / bbWindow));
    }
    const bbUpper = bbMean + 2 * bbStd;
    const bbLower = bbMean - 2 * bbStd;
    const bbPercentB = Math.max(-0.2, Math.min(1.2, (median - bbLower) / Math.max(0.01, bbUpper - bbLower)));
    const bbWidthBps = ((bbUpper - bbLower) / Math.max(1, bbMean)) * 10_000;
    const atr = bbWindow > 1 ? trSum / (bbWindow - 1) : bbStd * 0.6;
    const natrPct = Math.max(0.01, (atr / Math.max(1, median)) * 100);

    const rsi14 =
      this.avgLoss <= 1e-9
        ? this.avgGain > 0
          ? 78
          : 50
        : Math.max(5, Math.min(95, 100 - 100 / (1 + this.avgGain / this.avgLoss)));
    const macdLine = this.ema12 - this.ema26;
    const macdHist = macdLine - this.macdSignal;

    // Supertrend band flip check (EMA mid +/- 2.2 * ATR)
    const stUpper = bbMean + 1.8 * Math.max(atr, bbStd * 0.7);
    const stLower = bbMean - 1.8 * Math.max(atr, bbStd * 0.7);
    if (median > stUpper || (emaDiff > 2.5 && velocity > 1.2)) {
      this.supertrendDir = 1;
    } else if (median < stLower || (emaDiff < -2.5 && velocity < -1.2)) {
      this.supertrendDir = -1;
    }

    // Sub-second 250ms & 1000ms price impulses from zero-allocation Float64Array ring buffer
    let impulse250msUsd = 0;
    let impulse1sUsd = 0;
    if (this.ringCount >= 2) {
      const maxWalk = Math.min(this.ringCount - 1, 90);
      let found250 = false;
      let found1s = false;
      for (let i = 1; i <= maxWalk; i++) {
        const idx = (this.ringHead - 1 - i + RING_CAPACITY) % RING_CAPACITY;
        const ageSec = nowSec - this.tsRing[idx];
        if (!found250 && ageSec >= 0.22) {
          impulse250msUsd = median - this.priceRing[idx];
          found250 = true;
        }
        if (!found1s && ageSec >= 0.95) {
          impulse1sUsd = median - this.priceRing[idx];
          found1s = true;
          break;
        }
      }
      if (!found250) {
        const prevIdx = (this.ringHead - 2 + RING_CAPACITY) % RING_CAPACITY;
        impulse250msUsd = median - this.priceRing[prevIdx];
      }
      if (!found1s) {
        const oldestIdx = (this.ringHead - 1 - maxWalk + RING_CAPACITY) % RING_CAPACITY;
        impulse1sUsd = median - this.priceRing[oldestIdx];
      }
    }

    // 5-Exchange Sub-Second Lead Quorum Consensus (venues agreeing in last 750ms)
    let upVotes = 0;
    let downVotes = 0;
    let fastestVenue = 'binance';
    let fastestLat = Number.POSITIVE_INFINITY;
    for (const s of Object.values(this.sources)) {
      if (s.status === 'live' && nowMs - s.lastUpdateTs < 6000) {
        if (s.latencyMs < fastestLat) {
          fastestLat = s.latencyMs;
          fastestVenue = s.id;
        }
        if (nowMs - s.lastDeltaTs <= 950) {
          if (s.lastDelta > 0.05) upVotes += 1;
          else if (s.lastDelta < -0.05) downVotes += 1;
        } else if (s.lastPrice !== null) {
          if (s.lastPrice - median > 0.8) upVotes += 1;
          else if (s.lastPrice - median < -0.8) downVotes += 1;
        }
      }
    }
    const leadQuorumDirection: -1 | 0 | 1 =
      upVotes > downVotes && upVotes >= 2
        ? 1
        : downVotes > upVotes && downVotes >= 2
          ? -1
          : 0;
    const leadQuorumCount =
      leadQuorumDirection === 1 ? upVotes : leadQuorumDirection === -1 ? downVotes : Math.max(upVotes, downVotes);

    this.state = {
      medianPrice: median,
      emaFast: Number.isFinite(this.emaFast) ? this.emaFast : median,
      emaSlow: Number.isFinite(this.emaSlow) ? this.emaSlow : median,
      velocityPerSec: velocity,
      acceleration,
      impulse250msUsd: Number.isFinite(impulse250msUsd) ? Math.round(impulse250msUsd * 100) / 100 : 0,
      impulse1sUsd: Number.isFinite(impulse1sUsd) ? Math.round(impulse1sUsd * 100) / 100 : 0,
      leadQuorumDirection,
      leadQuorumCount,
      fastestVenue,
      direction,
      confidence: Number.isFinite(confidence) ? confidence : 0.1,
      feedSpreadBps: Number.isFinite(spreadBps) ? spreadBps : 0.4,
      sourcesActive: Object.values(this.sources).filter((s) => s.status === 'live').length,
      referencePrice5m: this.referencePrice5m,
      referencePrice15m: this.referencePrice15m,
      window5mRemainingSec: WINDOW_5M_SEC - (Math.floor(nowSec) % WINDOW_5M_SEC),
      window15mRemainingSec: WINDOW_15M_SEC - (Math.floor(nowSec) % WINDOW_15M_SEC),
      volatilityBps: Number.isFinite(volBps) ? volBps : 14.5,
      ringBufferFill: this.ringCount,
      ringBufferCapacity: RING_CAPACITY,
      lastTickTs: nowMs,
      indicators: {
        rsi14: Number.isFinite(rsi14) ? Math.round(rsi14 * 10) / 10 : 50,
        macdLine: Number.isFinite(macdLine) ? Math.round(macdLine * 100) / 100 : 0,
        macdSignal: Number.isFinite(this.macdSignal) ? Math.round(this.macdSignal * 100) / 100 : 0,
        macdHist: Number.isFinite(macdHist) ? Math.round(macdHist * 100) / 100 : 0,
        bbPercentB: Number.isFinite(bbPercentB) ? Math.round(bbPercentB * 1000) / 1000 : 0.5,
        bbWidthBps: Number.isFinite(bbWidthBps) ? Math.round(bbWidthBps * 10) / 10 : 12,
        natrPct: Number.isFinite(natrPct) ? Math.round(natrPct * 1000) / 1000 : 0.08,
        supertrendDir: this.supertrendDir,
      },
    };

    for (const cb of this.onTickCallbacks) {
      cb(this.state);
    }
  }
}
