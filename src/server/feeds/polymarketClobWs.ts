import WebSocket from 'ws';
import type { FeedSourceStatus, OrderBookLevel } from '../../shared/types.ts';

const CLOB_WS_URL = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';

export interface LiveL2Book {
  assetId: string;
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  bestBid: number;
  bestAsk: number;
  microPrice: number;
  ofiScore: number;
  updatedAt: number;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return (min + max) / 2;
  return Math.max(min, Math.min(max, v));
}

function parseLevels(
  raw: Array<{ price?: string | number; size?: string | number }> | undefined,
  desc: boolean,
): OrderBookLevel[] {
  if (!Array.isArray(raw)) return [];
  const levels: OrderBookLevel[] = [];
  for (const item of raw) {
    const price = Number(item.price);
    const size = Number(item.size);
    if (Number.isFinite(price) && price > 0 && price < 1 && Number.isFinite(size) && size > 0) {
      levels.push({ price: Math.round(price * 1000) / 1000, size: Math.round(size * 10) / 10 });
    }
  }
  levels.sort((a, b) => (desc ? b.price - a.price : a.price - b.price));
  return levels.slice(0, 8);
}

/**
 * Event-Driven Polymarket CLOB L2 WebSocket Feed.
 * Connects directly to wss://ws-subscriptions-clob.polymarket.com/ws/market for real-time
 * order book snapshots & price_change diffs, eliminating REST polling jitter for live CLOB assets.
 */
export class PolymarketClobWsFeed {
  private ws: WebSocket | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private running = false;

  private subscribedAssets = new Set<string>();
  private books = new Map<string, LiveL2Book>();
  private msgTimestamps: number[] = [];

  private status: FeedSourceStatus = {
    id: 'polymarket_clob_ws',
    label: 'Polymarket CLOB L2 WS',
    status: 'reconnecting',
    lastPrice: null,
    latencyMs: 0,
    ticksPerSec: 0,
    lastUpdateTs: 0,
    detail: 'Connecting wss://ws-subscriptions-clob.polymarket.com',
  };

  public start(): void {
    this.running = true;
    this.connect();
  }

  public stop(): void {
    this.running = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore close error
      }
      this.ws = null;
    }
  }

  public syncAssetIds(assetIds: string[]): void {
    const valid = assetIds.filter((id) => typeof id === 'string' && id.length >= 16);
    if (valid.length === 0) return;

    const newlyAdded: string[] = [];
    for (const id of valid.slice(0, 24)) {
      if (!this.subscribedAssets.has(id)) {
        this.subscribedAssets.add(id);
        newlyAdded.push(id);
      }
    }

    if (newlyAdded.length > 0 && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendSubscribe(Array.from(this.subscribedAssets));
    }
  }

  public getLiveBook(assetId: string): LiveL2Book | undefined {
    const book = this.books.get(assetId);
    if (!book) return undefined;
    // Only use L2 WS book if updated within last 60s
    if (Date.now() - book.updatedAt > 60_000) return undefined;
    return book;
  }

  public getStats(): { updatesPerSec: number; subscribedAssets: number } {
    const now = Date.now();
    this.msgTimestamps = this.msgTimestamps.filter((t) => now - t < 5000);
    return {
      updatesPerSec: Math.round((this.msgTimestamps.length / 5) * 10) / 10,
      subscribedAssets: this.subscribedAssets.size,
    };
  }

  public getFeedStatus(): FeedSourceStatus {
    const stats = this.getStats();
    return {
      ...this.status,
      ticksPerSec: stats.updatesPerSec,
      detail:
        this.status.status === 'live'
          ? `L2 WebSocket streaming ${stats.subscribedAssets} CLOB asset(s) (${this.books.size} books)`
          : this.status.detail,
    };
  }

  private connect(): void {
    if (!this.running) return;
    try {
      const ws = new WebSocket(CLOB_WS_URL);
      this.ws = ws;

      ws.on('open', () => {
        this.status.status = 'live';
        this.status.lastUpdateTs = Date.now();
        this.status.latencyMs = 22;
        if (this.subscribedAssets.size > 0) {
          this.sendSubscribe(Array.from(this.subscribedAssets));
        }
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            try {
              this.ws.send('PING');
            } catch {
              // ignore
            }
          }
        }, 12_000);
      });

      ws.on('message', (raw) => {
        const text = raw.toString();
        if (text === 'PONG' || !text.startsWith('{') && !text.startsWith('[')) return;
        try {
          const parsed = JSON.parse(text) as unknown;
          const events = Array.isArray(parsed) ? parsed : [parsed];
          for (const ev of events) {
            this.handleEvent(ev as Record<string, unknown>);
          }
        } catch {
          // ignore malformed frames
        }
      });

      ws.on('close', () => {
        this.status.status = 'reconnecting';
        this.status.detail = 'Reconnecting Polymarket CLOB L2 WebSocket';
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        if (this.running) {
          this.reconnectTimer = setTimeout(() => this.connect(), 3500);
        }
      });

      ws.on('error', () => {
        this.status.status = 'reconnecting';
      });
    } catch {
      this.status.status = 'reconnecting';
      if (this.running) {
        this.reconnectTimer = setTimeout(() => this.connect(), 4000);
      }
    }
  }

  private sendSubscribe(assetsIds: string[]): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || assetsIds.length === 0) return;
    try {
      this.ws.send(
        JSON.stringify({
          assets_ids: assetsIds,
          type: 'market',
        }),
      );
    } catch {
      // ignore send errors
    }
  }

  private handleEvent(ev: Record<string, unknown>): void {
    const now = Date.now();
    const eventType = String(ev.event_type ?? '');
    const assetId = typeof ev.asset_id === 'string' ? ev.asset_id : '';

    if (eventType === 'book' && assetId) {
      const bids = parseLevels(ev.bids as Array<{ price?: string; size?: string }>, true);
      const asks = parseLevels(ev.asks as Array<{ price?: string; size?: string }>, false);
      if (bids.length === 0 && asks.length === 0) return;
      this.upsertBook(assetId, bids, asks, now, ev.timestamp);
      return;
    }

    if (eventType === 'price_change' && Array.isArray(ev.price_changes)) {
      for (const ch of ev.price_changes as Array<Record<string, unknown>>) {
        const chAsset = typeof ch.asset_id === 'string' ? ch.asset_id : assetId;
        if (!chAsset) continue;
        const bestBid = Number(ch.best_bid);
        const bestAsk = Number(ch.best_ask);
        const existing = this.books.get(chAsset);
        if (
          Number.isFinite(bestBid) &&
          Number.isFinite(bestAsk) &&
          bestBid > 0 &&
          bestAsk < 1 &&
          bestBid < bestAsk
        ) {
          const bids = existing?.bids.length
            ? [{ price: Math.round(bestBid * 1000) / 1000, size: existing.bids[0].size }, ...existing.bids.slice(1)]
            : [{ price: Math.round(bestBid * 1000) / 1000, size: 250 }];
          const asks = existing?.asks.length
            ? [{ price: Math.round(bestAsk * 1000) / 1000, size: existing.asks[0].size }, ...existing.asks.slice(1)]
            : [{ price: Math.round(bestAsk * 1000) / 1000, size: 250 }];
          this.upsertBook(chAsset, bids, asks, now, ev.timestamp);
        }
      }
      return;
    }

    if (eventType === 'best_bid_ask' && assetId) {
      const bestBid = Number(ev.best_bid);
      const bestAsk = Number(ev.best_ask);
      if (
        Number.isFinite(bestBid) &&
        Number.isFinite(bestAsk) &&
        bestBid > 0 &&
        bestAsk < 1 &&
        bestBid < bestAsk
      ) {
        const existing = this.books.get(assetId);
        const bids = existing?.bids.length
          ? [{ price: Math.round(bestBid * 1000) / 1000, size: existing.bids[0].size }, ...existing.bids.slice(1)]
          : [{ price: Math.round(bestBid * 1000) / 1000, size: 250 }];
        const asks = existing?.asks.length
          ? [{ price: Math.round(bestAsk * 1000) / 1000, size: existing.asks[0].size }, ...existing.asks.slice(1)]
          : [{ price: Math.round(bestAsk * 1000) / 1000, size: 250 }];
        this.upsertBook(assetId, bids, asks, now, ev.timestamp);
      }
    }
  }

  private upsertBook(
    assetId: string,
    bids: OrderBookLevel[],
    asks: OrderBookLevel[],
    now: number,
    rawTs: unknown,
  ): void {
    // Derive missing side from the live opposing side — NEVER default empty bids to 0.49!
    let bestAsk = asks[0]?.price;
    let bestBid = bids[0]?.price;

    if (bestBid === undefined && bestAsk !== undefined) {
      bestBid = clamp(bestAsk - 0.01, 0.001, 0.99);
    } else if (bestAsk === undefined && bestBid !== undefined) {
      bestAsk = clamp(bestBid + 0.01, 0.01, 0.999);
    } else if (bestBid === undefined && bestAsk === undefined) {
      return;
    }

    // Never emit an inverted/crossed book
    if (bestBid! >= bestAsk!) {
      if (bids.length === 0) {
        bestBid = clamp(bestAsk! - 0.01, 0.001, bestAsk! - 0.001);
      } else if (asks.length === 0) {
        bestAsk = clamp(bestBid! + 0.01, bestBid! + 0.001, 0.999);
      } else {
        // Ignore stale crossed snapshot
        return;
      }
    }

    const bidSize = bids[0]?.size ?? 0;
    const askSize = asks[0]?.size ?? 0;
    const microPrice =
      bidSize > 0 && askSize > 0
        ? (bestBid! * askSize + bestAsk! * bidSize) / (bidSize + askSize)
        : (bestBid! + bestAsk!) / 2;

    const sumBid = bids.slice(0, 4).reduce((s, l) => s + l.size, 0);
    const sumAsk = asks.slice(0, 4).reduce((s, l) => s + l.size, 0);
    const ofiScore =
      sumBid + sumAsk > 0 ? clamp((sumBid - sumAsk) / (sumBid + sumAsk), -1, 1) : 0;

    this.books.set(assetId, {
      assetId,
      bids,
      asks,
      bestBid: Math.round(bestBid! * 1000) / 1000,
      bestAsk: Math.round(bestAsk! * 1000) / 1000,
      microPrice: Math.round(microPrice * 10000) / 10000,
      ofiScore: Math.round(ofiScore * 1000) / 1000,
      updatedAt: now,
    });

    this.msgTimestamps.push(now);
    this.status.status = 'live';
    this.status.lastPrice = Math.round(microPrice * 1000) / 1000;
    this.status.lastUpdateTs = now;
    const tsNum = Number(rawTs);
    if (Number.isFinite(tsNum) && tsNum > 1_700_000_000_000) {
      this.status.latencyMs = Math.max(5, Math.min(800, Math.round(now - tsNum)));
    }
  }
}
