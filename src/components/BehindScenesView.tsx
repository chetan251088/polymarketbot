import { useState } from 'react';
import { ArrowLeftRight, Layers, Search, ShieldCheck, Terminal, Zap } from 'lucide-react';
import type {
  DecisionTrace,
  EngineSnapshot,
  MicroArbConfig,
  SmartOrderRouterConfig,
} from '../shared/types.ts';

interface BehindScenesViewProps {
  snapshot: EngineSnapshot;
  onInspectTrace: (trace: DecisionTrace) => void;
  onInjectCatalyst: (headline: string, sentiment: 'bullish' | 'bearish') => Promise<void>;
  onUpdateRouterConfig: (patch: Partial<SmartOrderRouterConfig>) => Promise<unknown>;
  onUpdateMicroArbConfig: (patch: Partial<MicroArbConfig>) => Promise<unknown>;
  onTriggerFlip5m: (payload?: {
    targetSide?: 'YES' | 'NO';
    sizeUsd?: number;
    reason?: string;
  }) => Promise<unknown>;
}

function safeNum(v: number | null | undefined, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function safeFmt(v: number | null | undefined, digits: number, fallback = '—'): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : fallback;
}

export function BehindScenesView({
  snapshot,
  onInspectTrace,
  onInjectCatalyst,
  onUpdateRouterConfig,
  onUpdateMicroArbConfig,
  onTriggerFlip5m,
}: BehindScenesViewProps) {
  const [bookMarketId, setBookMarketId] = useState<string>('pm-btc-5m-updown');
  const [auditQuery, setAuditQuery] = useState('');
  const [catalystText, setCatalystText] = useState('');
  const [catalystSentiment, setCatalystSentiment] = useState<'bullish' | 'bearish'>('bullish');
  const [injecting, setInjecting] = useState(false);
  const [flipping, setFlipping] = useState(false);

  const selectedMarket =
    snapshot.markets.find((m) => m.id === bookMarketId) ?? snapshot.markets[0];
  const blockedTraces = snapshot.traces.filter((t) => {
    if (t.outcome !== 'BLOCKED') return false;
    if (!auditQuery.trim()) return true;
    const q = auditQuery.toLowerCase();
    return (
      t.controllerName.toLowerCase().includes(q) ||
      t.summary.toLowerCase().includes(q) ||
      t.marketQuestion.toLowerCase().includes(q)
    );
  });

  const maxDepth = Math.max(
    1,
    ...(selectedMarket?.bids.map((b) => safeNum(b.size, 1)) ?? [1]),
    ...(selectedMarket?.asks.map((a) => safeNum(a.size, 1)) ?? [1]),
  );

  const submitCatalyst = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!catalystText.trim()) return;
    setInjecting(true);
    try {
      await onInjectCatalyst(catalystText.trim(), catalystSentiment);
      setCatalystText('');
    } finally {
      setInjecting(false);
    }
  };

  return (
    <div className="divide-y divide-[#1E2530]">
      {/* Header */}
      <section className="px-5 py-4 bg-[#0F1318] flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-base font-semibold text-[#F1F5F9]">
            Behind the Scenes — Hot-Plane Pipeline Architecture
          </h1>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Live inspection of multi-exchange feed consensus, Polymarket CLOB L2 authentication, ring-buffer indicators, CLOB order book depth, and gate rejections.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs tabular border border-[#1E2530] bg-[#090B0E] px-3.5 py-2">
          <div>
            <span className="text-[#64748B] mr-1.5">CLOB Auth</span>
            <span
              className={
                snapshot.clob.authenticated ? 'text-[#10B981] font-medium' : 'text-[#F59E0B] font-medium'
              }
            >
              {snapshot.clob.authenticated ? 'Authenticated' : 'Paper Only'}
            </span>
          </div>
          <span className="text-[#1E2530]" aria-hidden="true">|</span>
          <div>
            <span className="text-[#64748B] mr-1.5">USDC.e</span>
            <span className="text-[#F1F5F9]">
              {typeof snapshot.clob.usdcBalance === 'number' && Number.isFinite(snapshot.clob.usdcBalance)
                ? `$${snapshot.clob.usdcBalance.toFixed(2)}`
                : '—'}
            </span>
          </div>
          <span className="text-[#1E2530]" aria-hidden="true">|</span>
          <div>
            <span className="text-[#64748B] mr-1.5">Region</span>
            <span
              className={
                snapshot.clob.geoBlocked === true
                  ? 'text-[#EF4444]'
                  : snapshot.clob.geoBlocked === false
                    ? 'text-[#10B981]'
                    : 'text-[#94A3B8]'
              }
            >
              {snapshot.clob.geoBlocked === null
                ? 'Checking'
                : snapshot.clob.geoBlocked
                  ? `Blocked (${snapshot.clob.geoCountry ?? 'geo'})`
                  : `Eligible (${snapshot.clob.geoCountry ?? 'ok'})`}
            </span>
          </div>
        </div>
      </section>

      {/* Stage 1: Multi-Exchange Feed Consensus & Ring Buffer */}
      <section className="grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-[#1E2530]">
        <div className="xl:col-span-7 bg-[#090B0E]">
          <div className="px-5 py-3 border-b border-[#1E2530] bg-[#0F1318] flex items-center justify-between">
            <h2 className="text-xs font-medium text-[#F1F5F9]">
              Stage 1 · Exchange Feeds &amp; Polymarket Connectivity
            </h2>
            <span className="text-[11px] text-[#64748B] tabular">
              Ring Buffer {snapshot.btc.ringBufferFill}/{snapshot.btc.ringBufferCapacity} Float64 slots
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#1E2530] text-[#64748B] text-left">
                  <th className="py-2 px-5 font-medium">Feed Source</th>
                  <th className="py-2 px-3 font-medium">State</th>
                  <th className="py-2 px-3 font-medium text-right">Last Spot / Count</th>
                  <th className="py-2 px-3 font-medium text-right">Latency</th>
                  <th className="py-2 px-5 font-medium text-right">Rate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2530]">
                {snapshot.feeds.map((f) => (
                  <tr key={f.id} className="hover:bg-[#0F1318]/60">
                    <td className="py-2.5 px-5">
                      <div className="font-medium text-[#F1F5F9]">{f.label}</div>
                      <div className="text-[11px] text-[#64748B]">{f.detail}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`text-xs font-medium ${
                          f.status === 'live'
                            ? 'text-[#10B981]'
                            : f.status === 'reconnecting'
                              ? 'text-[#F59E0B]'
                              : 'text-[#94A3B8]'
                        }`}
                      >
                        {f.status === 'live'
                          ? 'Live Stream'
                          : f.status === 'reconnecting'
                            ? 'Connecting'
                            : 'Fallback Continuity'}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular text-[#F1F5F9]">
                      {typeof f.lastPrice === 'number' && Number.isFinite(f.lastPrice)
                        ? f.id === 'polymarket_gamma'
                          ? `${f.lastPrice} markets`
                          : f.id === 'polymarket_clob_ws'
                            ? `${f.lastPrice} L2 books`
                            : `$${f.lastPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                        : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular text-[#22D3EE]">
                      {safeFmt(f.latencyMs, 1, '0.0')} ms
                    </td>
                    <td className="py-2.5 px-5 text-right tabular text-[#94A3B8]">
                      {safeFmt(f.ticksPerSec, 1, '0.0')} /s
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Hot Loop Internal Metrics & Live Strategy Indicators */}
          <div className="grid grid-cols-4 divide-x divide-[#1E2530] border-t border-[#1E2530] bg-[#0F1318]">
            <div className="px-4 py-3">
              <div className="text-[11px] text-[#64748B]">EMA Fast / Slow</div>
              <div className="text-xs font-medium tabular text-[#F1F5F9] mt-0.5">
                ${safeFmt(snapshot.btc.emaFast, 1)} / ${safeFmt(snapshot.btc.emaSlow, 1)}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[11px] text-[#64748B]">Wilder RSI-14</div>
              <div
                className={`text-xs font-medium tabular mt-0.5 ${
                  safeNum(snapshot.btc.indicators.rsi14, 50) > 68
                    ? 'text-[#EF4444]'
                    : safeNum(snapshot.btc.indicators.rsi14, 50) < 32
                      ? 'text-[#10B981]'
                      : 'text-[#F1F5F9]'
                }`}
              >
                {safeFmt(snapshot.btc.indicators.rsi14, 1, '50.0')}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[11px] text-[#64748B]">MACD Hist · BB %B</div>
              <div className="text-xs font-medium tabular text-[#22D3EE] mt-0.5">
                {safeNum(snapshot.btc.indicators.macdHist) >= 0 ? '+' : ''}
                {safeFmt(snapshot.btc.indicators.macdHist, 2, '0.00')} ·{' '}
                {safeFmt(safeNum(snapshot.btc.indicators.bbPercentB, 0.5) * 100, 0, '50')}%
              </div>
            </div>
            <div className="px-4 py-3">
              <div className="text-[11px] text-[#64748B]">NATR · Supertrend</div>
              <div className="text-xs font-medium tabular mt-0.5">
                <span className="text-[#94A3B8]">
                  {safeFmt(snapshot.btc.indicators.natrPct, 3, '0.000')}%
                </span>{' '}
                <span
                  className={
                    snapshot.btc.indicators.supertrendDir > 0
                      ? 'text-[#10B981]'
                      : 'text-[#EF4444]'
                  }
                >
                  {snapshot.btc.indicators.supertrendDir > 0 ? 'BULL' : 'BEAR'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Stage 2: Polymarket CLOB Order Book & Microstructure Telemetry */}
        <div className="xl:col-span-5 bg-[#090B0E] flex flex-col">
          <div className="px-5 py-3 border-b border-[#1E2530] bg-[#0F1318] flex items-center justify-between gap-2">
            <h2 className="text-xs font-medium text-[#F1F5F9]">
              Stage 2 · CLOB Depth &amp; Microstructure
            </h2>
            <select
              aria-label="Select contract order book"
              value={selectedMarket?.id ?? ''}
              onChange={(e) => setBookMarketId(e.target.value)}
              className="bg-[#090B0E] border border-[#1E2530] text-xs text-[#F1F5F9] px-2 py-1 focus:border-[#22D3EE] focus:outline-none max-w-[200px]"
            >
              {snapshot.markets.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.category} · {m.question.slice(0, 26)}
                </option>
              ))}
            </select>
          </div>

          {selectedMarket && (
            <div className="p-4 flex-1 flex flex-col justify-between gap-4">
              {/* Microstructure Gauges */}
              <div className="grid grid-cols-4 border border-[#1E2530] divide-x divide-[#1E2530] bg-[#0F1318] text-xs tabular">
                <div className="p-2.5">
                  <div className="text-[10px] text-[#64748B]">OFI Score</div>
                  <div
                    className={`mt-0.5 font-medium ${
                      safeNum(selectedMarket.ofiScore) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                    }`}
                  >
                    {safeNum(selectedMarket.ofiScore) >= 0 ? '+' : ''}
                    {safeFmt(safeNum(selectedMarket.ofiScore) * 100, 0, '0')}%
                  </div>
                </div>
                <div className="p-2.5">
                  <div className="text-[10px] text-[#64748B]">VPIN Toxicity</div>
                  <div
                    className={`mt-0.5 font-medium ${
                      safeNum(selectedMarket.toxicityScore) > 0.65 ? 'text-[#EF4444]' : 'text-[#F1F5F9]'
                    }`}
                  >
                    {safeFmt(safeNum(selectedMarket.toxicityScore) * 100, 0, '0')}%
                  </div>
                </div>
                <div className="p-2.5">
                  <div className="text-[10px] text-[#64748B]">Spread</div>
                  <div className="mt-0.5 font-medium text-[#22D3EE]">
                    {safeNum(selectedMarket.spreadBps, 0)} bps
                  </div>
                </div>
                <div className="p-2.5">
                  <div className="text-[10px] text-[#64748B]">YES+NO Ask</div>
                  <div
                    className={`mt-0.5 font-medium ${
                      safeNum(selectedMarket.paritySumAsk, 1) < 0.997
                        ? 'text-[#10B981]'
                        : 'text-[#94A3B8]'
                    }`}
                  >
                    ${safeFmt(selectedMarket.paritySumAsk, 4, '—')}
                  </div>
                </div>
              </div>

              {/* 6-Level Bid / Ask Ladder */}
              <div className="grid grid-cols-2 gap-3 text-xs tabular">
                <div>
                  <div className="flex justify-between text-[11px] text-[#64748B] pb-1.5 border-b border-[#1E2530]">
                    <span>YES Bid</span>
                    <span>Size (sh)</span>
                  </div>
                  <div className="mt-1 space-y-1">
                    {selectedMarket.bids.map((lvl, idx) => (
                      <div key={idx} className="relative flex justify-between px-1.5 py-0.5">
                        <div
                          className="absolute inset-y-0 left-0 bg-[#10B981]/12 pointer-events-none"
                          style={{
                            width: `${Math.min(100, (safeNum(lvl.size, 0) / maxDepth) * 100)}%`,
                          }}
                        />
                        <span className="relative text-[#10B981]">
                          ${safeFmt(lvl.price, 3)}
                        </span>
                        <span className="relative text-[#94A3B8]">
                          {safeNum(lvl.size, 0).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-[11px] text-[#64748B] pb-1.5 border-b border-[#1E2530]">
                    <span>YES Ask</span>
                    <span>Size (sh)</span>
                  </div>
                  <div className="mt-1 space-y-1">
                    {selectedMarket.asks.map((lvl, idx) => (
                      <div key={idx} className="relative flex justify-between px-1.5 py-0.5">
                        <div
                          className="absolute inset-y-0 right-0 bg-[#EF4444]/12 pointer-events-none"
                          style={{
                            width: `${Math.min(100, (safeNum(lvl.size, 0) / maxDepth) * 100)}%`,
                          }}
                        />
                        <span className="relative text-[#EF4444]">
                          ${safeFmt(lvl.price, 3)}
                        </span>
                        <span className="relative text-[#94A3B8]">
                          {safeNum(lvl.size, 0).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Stage 1.5: BTC 5m Microsecond Arb, Dynamic Sub-Second Flip & Headless Hermes Agent Plane */}
      <section className="bg-[#090B0E] divide-y divide-[#1E2530]">
        <div className="px-5 py-3 bg-[#0F1318] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ArrowLeftRight className="w-4 h-4 text-[#22D3EE]" />
            <h2 className="text-xs font-medium text-[#F1F5F9]">
              Stage 1.5 · BTC 5m Microsecond Arbitrage, Dynamic Sub-Second Flip &amp; Headless Hermes Plane
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-1.5 text-[#F1F5F9] cursor-pointer">
              <input
                type="checkbox"
                checked={snapshot.microArb.config.enabled}
                onChange={(e) => void onUpdateMicroArbConfig({ enabled: e.target.checked })}
                className="accent-[#22D3EE]"
              />
              5m Micro-Arb
            </label>

            <label className="flex items-center gap-1.5 text-[#10B981] cursor-pointer">
              <input
                type="checkbox"
                checked={snapshot.microArb.config.dynamicFlipEnabled}
                onChange={(e) =>
                  void onUpdateMicroArbConfig({ dynamicFlipEnabled: e.target.checked })
                }
                className="accent-[#10B981]"
              />
              Auto Dynamic Flip
            </label>

            <div className="flex items-center gap-1.5 text-[11px] text-[#94A3B8]">
              <span>Quorum</span>
              <select
                aria-label="Minimum exchange quorum"
                value={snapshot.microArb.config.minVenueQuorum}
                onChange={(e) =>
                  void onUpdateMicroArbConfig({ minVenueQuorum: Number(e.target.value) })
                }
                className="bg-[#090B0E] border border-[#1E2530] px-1.5 py-0.5 text-xs font-mono text-[#F1F5F9] focus:border-[#22D3EE] focus:outline-none"
              >
                <option value={2}>2 / 5</option>
                <option value={3}>3 / 5</option>
                <option value={4}>4 / 5</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] text-[#94A3B8]">
              <span>Flip Floor</span>
              <select
                aria-label="Minimum flip interval ms"
                value={snapshot.microArb.config.minFlipIntervalMs}
                onChange={(e) =>
                  void onUpdateMicroArbConfig({ minFlipIntervalMs: Number(e.target.value) })
                }
                className="bg-[#090B0E] border border-[#1E2530] px-1.5 py-0.5 text-xs font-mono text-[#F1F5F9] focus:border-[#22D3EE] focus:outline-none"
              >
                <option value={300}>300ms</option>
                <option value={550}>550ms</option>
                <option value={900}>900ms</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] text-[#94A3B8]">
              <span>Impulse</span>
              <select
                aria-label="Flip impulse threshold USD"
                value={snapshot.microArb.config.flipImpulseUsd}
                onChange={(e) =>
                  void onUpdateMicroArbConfig({ flipImpulseUsd: Number(e.target.value) })
                }
                className="bg-[#090B0E] border border-[#1E2530] px-1.5 py-0.5 text-xs font-mono text-[#F1F5F9] focus:border-[#22D3EE] focus:outline-none"
              >
                <option value={10}>$10</option>
                <option value={16}>$16</option>
                <option value={25}>$25</option>
              </select>
            </div>

            <button
              type="button"
              disabled={flipping}
              onClick={() => {
                setFlipping(true);
                void onTriggerFlip5m({ reason: 'Dashboard Atomic 5m Reversal' }).finally(() =>
                  setFlipping(false),
                );
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono border border-[#22D3EE]/70 bg-[#22D3EE]/15 text-[#22D3EE] hover:bg-[#22D3EE]/25 disabled:opacity-40"
            >
              <ArrowLeftRight className="w-3 h-3" />
              {flipping ? 'Flipping...' : 'Atomic Flip 5m'}
            </button>
          </div>
        </div>

        {/* 5-Column Sub-Second Telemetry Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 divide-x divide-[#1E2530] bg-[#0F1318]/60 text-xs tabular">
          <div className="px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">
              5-Venue Quorum ({snapshot.btc.sourcesActive} Live)
            </div>
            <div
              className={`mt-1 font-mono text-sm font-semibold ${
                snapshot.microArb.quorumDirection > 0
                  ? 'text-[#10B981]'
                  : snapshot.microArb.quorumDirection < 0
                    ? 'text-[#EF4444]'
                    : 'text-[#94A3B8]'
              }`}
            >
              {snapshot.microArb.quorumCount}/5{' '}
              {snapshot.microArb.quorumDirection > 0
                ? 'UP'
                : snapshot.microArb.quorumDirection < 0
                  ? 'DOWN'
                  : 'NEUTRAL'}
            </div>
            <div className="text-[11px] text-[#94A3B8] mt-0.5">
              Fastest: {snapshot.btc.fastestVenue} · Dec {snapshot.microArb.decisionLatencyUs}µs
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">
              250ms / 1s Impulse
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-[#F1F5F9]">
              {snapshot.microArb.impulse250msUsd >= 0 ? '+' : ''}$
              {safeFmt(snapshot.microArb.impulse250msUsd, 1, '0.0')} /{' '}
              {snapshot.microArb.impulse1sUsd >= 0 ? '+' : ''}$
              {safeFmt(snapshot.microArb.impulse1sUsd, 1, '0.0')}
            </div>
            <div className="text-[11px] text-[#94A3B8] mt-0.5">
              Zero-alloc Float64 ring lookback
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">
              5m Fair UP &amp; Lag Edge
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-[#22D3EE]">
              {safeFmt(snapshot.microArb.fairUpProb * 100, 1, '50.0')}% ({snapshot.microArb.liveBias})
            </div>
            <div className="text-[11px] text-[#94A3B8] mt-0.5">
              Stale CLOB lag: +{snapshot.microArb.liveEdgeBps} bps
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">
              Dynamic Reversals (Flips)
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-[#F59E0B]">
              {snapshot.microArb.totalDynamicFlips} Flips ({snapshot.microArb.avgFlipLatencyUs}µs avg)
            </div>
            <div className="text-[11px] text-[#94A3B8] mt-0.5">
              Window {snapshot.microArb.flipsThisWindow}/{snapshot.microArb.config.maxFlipsPerWindow}{' '}
              · {snapshot.microArb.totalMicroEntries} IOC entries
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B] flex items-center gap-1">
              <Terminal className="w-3 h-3 text-[#10B981]" />
              Hermes Headless API
            </div>
            <div className="mt-1 font-mono text-xs font-semibold text-[#10B981]">
              /api/agent/pulse · /exec
            </div>
            <div className="text-[11px] text-[#94A3B8] mt-0.5 font-mono">
              npm run headless · {snapshot.microArb.agentAuthRequired ? 'Bearer Auth' : 'Local Mode'}
            </div>
          </div>
        </div>

        {/* Recent Atomic Dynamic Reversals Tape */}
        {snapshot.microArb.recentFlips.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse tabular">
              <thead>
                <tr className="border-b border-[#1E2530] text-[#64748B] text-left bg-[#0F1318]/40">
                  <th className="py-1.5 px-5 font-medium">Flip Direction</th>
                  <th className="py-1.5 px-3 font-medium">Trigger</th>
                  <th className="py-1.5 px-3 font-medium text-right">Latency</th>
                  <th className="py-1.5 px-3 font-medium text-right">Exit / New Entry</th>
                  <th className="py-1.5 px-3 font-medium text-right">Closed Leg P&amp;L</th>
                  <th className="py-1.5 px-5 font-medium text-right">Quorum / Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2530]">
                {snapshot.microArb.recentFlips.slice(0, 5).map((fl) => (
                  <tr key={fl.id} className="hover:bg-[#0F1318]/60">
                    <td className="py-1.5 px-5 font-mono font-medium text-[#22D3EE]">
                      {fl.fromSide} -&gt; {fl.toSide}
                    </td>
                    <td className="py-1.5 px-3 font-mono text-[#F59E0B]">{fl.trigger}</td>
                    <td className="py-1.5 px-3 text-right font-mono text-[#10B981]">
                      {fl.flipLatencyUs}µs
                    </td>
                    <td className="py-1.5 px-3 text-right font-mono text-[#94A3B8]">
                      ${safeFmt(fl.oldExitPrice, 3)} / ${safeFmt(fl.newEntryPrice, 3)}
                    </td>
                    <td
                      className={`py-1.5 px-3 text-right font-mono ${
                        fl.closedPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                      }`}
                    >
                      {fl.closedPnlUsd >= 0 ? '+' : '-'}${Math.abs(fl.closedPnlUsd).toFixed(2)}
                    </td>
                    <td className="py-1.5 px-5 text-right font-mono text-[11px] text-[#94A3B8]">
                      {fl.quorumCount}/5 · {new Date(fl.timestamp).toLocaleTimeString([], { hour12: false })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Stage 2.5: Maker-First Smart Order Router & Execution Quality Attribution */}
      <section className="bg-[#090B0E] divide-y divide-[#1E2530]">
        <div className="px-5 py-3 bg-[#0F1318] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#22D3EE]" />
            <h2 className="text-xs font-medium text-[#F1F5F9]">
              Stage 2.5 · Smart Order Router (Maker-First Post-Only) &amp; Slippage Attribution
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-1.5 text-[#F1F5F9] cursor-pointer">
              <input
                type="checkbox"
                checked={snapshot.routerConfig.makerFirstEnabled}
                onChange={(e) =>
                  void onUpdateRouterConfig({ makerFirstEnabled: e.target.checked })
                }
                className="accent-[#22D3EE]"
              />
              Maker-First Post-Only
            </label>

            <div className="flex items-center gap-1.5 text-[11px] text-[#94A3B8]">
              <span>TTL</span>
              <select
                aria-label="Post-only cancel TTL"
                value={snapshot.routerConfig.postOnlyCancelMs}
                onChange={(e) =>
                  void onUpdateRouterConfig({ postOnlyCancelMs: Number(e.target.value) })
                }
                className="bg-[#090B0E] border border-[#1E2530] px-1.5 py-0.5 text-xs font-mono text-[#F1F5F9] focus:border-[#22D3EE] focus:outline-none"
              >
                <option value={400}>400ms</option>
                <option value={650}>650ms</option>
                <option value={900}>900ms</option>
                <option value={1500}>1500ms</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] text-[#94A3B8]">
              <span>Urgent Taker Edge</span>
              <select
                aria-label="Urgency edge threshold"
                value={snapshot.routerConfig.urgencyEdgeThresholdPct}
                onChange={(e) =>
                  void onUpdateRouterConfig({
                    urgencyEdgeThresholdPct: Number(e.target.value),
                  })
                }
                className="bg-[#090B0E] border border-[#1E2530] px-1.5 py-0.5 text-xs font-mono text-[#F1F5F9] focus:border-[#22D3EE] focus:outline-none"
              >
                <option value={0.03}>3.0%</option>
                <option value={0.045}>4.5%</option>
                <option value={0.06}>6.0%</option>
                <option value={0.08}>8.0%</option>
              </select>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] text-[#94A3B8]">
              <span>Adverse Cancel</span>
              <select
                aria-label="Adverse spot move cancel bps"
                value={snapshot.routerConfig.adverseSpotMoveCancelBps}
                onChange={(e) =>
                  void onUpdateRouterConfig({
                    adverseSpotMoveCancelBps: Number(e.target.value),
                  })
                }
                className="bg-[#090B0E] border border-[#1E2530] px-1.5 py-0.5 text-xs font-mono text-[#F1F5F9] focus:border-[#22D3EE] focus:outline-none"
              >
                <option value={3}>3 bps</option>
                <option value={5}>5 bps</option>
                <option value={8}>8 bps</option>
                <option value={12}>12 bps</option>
              </select>
            </div>
          </div>
        </div>

        {/* 5-Column Execution Quality Telemetry Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 divide-x divide-[#1E2530] bg-[#0F1318]/60 text-xs tabular">
          <div className="px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">
              Maker Fill Rate
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-[#10B981]">
              {safeFmt(snapshot.executionQuality.makerFillRatePct, 1, '0.0')}%
            </div>
            <div className="text-[11px] text-[#94A3B8] mt-0.5">
              {snapshot.executionQuality.makerOrdersFilled} Maker / {snapshot.executionQuality.takerOrdersFilled} IOC
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">
              Avg Slippage (Maker / IOC)
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-[#22D3EE]">
              {safeFmt(snapshot.executionQuality.avgMakerSlippageBps, 1, '0.0')} /{' '}
              {safeFmt(snapshot.executionQuality.avgTakerSlippageBps, 1, '0.0')} bps
            </div>
            <div className="text-[11px] text-[#94A3B8] mt-0.5">
              Blended {safeFmt(snapshot.executionQuality.avgSlippageBps, 1, '0.0')} bps
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">
              Maker Rebates &amp; Fee Savings
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-[#10B981]">
              +${safeFmt(snapshot.executionQuality.netFeeSavingsUsd, 3, '0.000')}
            </div>
            <div className="text-[11px] text-[#94A3B8] mt-0.5">
              Rebates +${safeFmt(snapshot.executionQuality.totalMakerRebatesUsd, 3, '0.000')} · Fees -$
              {safeFmt(snapshot.executionQuality.totalTakerFeesUsd, 3, '0.000')}
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">
              Adverse Selection Shield
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-[#F59E0B] flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5" />
              {snapshot.executionQuality.makerCancelledAdverse} Pulled
            </div>
            <div className="text-[11px] text-[#94A3B8] mt-0.5">
              {snapshot.executionQuality.makerCancelledTimeout} TTL expiry · Exec{' '}
              {snapshot.executionQuality.avgExecutionLatencyUs}µs
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[10px] uppercase tracking-wider text-[#64748B]">
              CLOB L2 WebSocket
            </div>
            <div className="mt-1 font-mono text-sm font-semibold text-[#F1F5F9]">
              {safeFmt(snapshot.executionQuality.l2WsUpdatesPerSec, 1, '0.0')} upd/s
            </div>
            <div className="text-[11px] text-[#94A3B8] mt-0.5">
              {snapshot.executionQuality.l2WsSubscribedAssets} live L2 token streams
            </div>
          </div>
        </div>

        {/* Resting & Recent Post-Only Maker Queue */}
        <div className="overflow-x-auto">
          {snapshot.pendingMakerOrders.length === 0 ? (
            <div className="px-5 py-4 text-xs text-[#64748B]">
              No resting or recent post-only maker quotes yet. Non-urgent signals peg 1 tick inside the CLOB spread and auto-cancel within {snapshot.routerConfig.postOnlyCancelMs}ms if BTC spot moves &gt;{snapshot.routerConfig.adverseSpotMoveCancelBps} bps adversely.
            </div>
          ) : (
            <table className="w-full text-xs border-collapse tabular">
              <thead>
                <tr className="border-b border-[#1E2530] text-[#64748B] text-left bg-[#0F1318]/40">
                  <th className="py-2 px-5 font-medium">Strategy</th>
                  <th className="py-2 px-3 font-medium">Side</th>
                  <th className="py-2 px-3 font-medium text-right">Limit Bid</th>
                  <th className="py-2 px-3 font-medium text-right">Ref Mid</th>
                  <th className="py-2 px-3 font-medium text-right">Notional</th>
                  <th className="py-2 px-3 font-medium text-right">Status</th>
                  <th className="py-2 px-5 font-medium text-right">Edge / TTL</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2530]">
                {snapshot.pendingMakerOrders.slice(0, 8).map((ord) => (
                  <tr key={ord.id} className="hover:bg-[#0F1318]/60">
                    <td className="py-2 px-5 text-[#F1F5F9] font-medium truncate max-w-[200px]">
                      {ord.controllerName}
                    </td>
                    <td className="py-2 px-3 font-mono text-[#22D3EE]">{ord.side}</td>
                    <td className="py-2 px-3 text-right font-mono text-[#10B981]">
                      ${safeFmt(ord.limitPrice, 4)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-[#94A3B8]">
                      ${safeFmt(ord.expectedMid, 4)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-[#F1F5F9]">
                      ${safeFmt(ord.sizeUsd, 2)}
                    </td>
                    <td className="py-2 px-3 text-right font-mono">
                      <span
                        className={
                          ord.status === 'FILLED'
                            ? 'text-[#10B981]'
                            : ord.status === 'RESTING'
                              ? 'text-[#22D3EE]'
                              : ord.status === 'CANCELLED_ADVERSE'
                                ? 'text-[#F59E0B]'
                                : 'text-[#64748B]'
                        }
                      >
                        {ord.status}
                      </span>
                    </td>
                    <td className="py-2 px-5 text-right text-[11px] font-mono text-[#94A3B8]">
                      +{(ord.netEdgePct * 100).toFixed(2)}% ·{' '}
                      {ord.status === 'RESTING'
                        ? `${Math.max(0, ord.expiresAt - Date.now())}ms`
                        : new Date(ord.placedAt).toLocaleTimeString([], { hour12: false })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* Stage 3 & Stage 4: Catalyst Sniper Tape + Signal Gate Rejection Audit */}
      <section className="grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-[#1E2530]">
        {/* Stage 3: Live Catalyst Tape & Test Injector */}
        <div className="xl:col-span-5 bg-[#090B0E] flex flex-col">
          <div className="px-5 py-3 border-b border-[#1E2530] bg-[#0F1318]">
            <h2 className="text-xs font-medium text-[#F1F5F9]">
              Stage 3 · Event Catalyst Tape (News Sniper Input)
            </h2>
          </div>

          <form
            onSubmit={(e) => void submitCatalyst(e)}
            className="p-4 border-b border-[#1E2530] bg-[#0F1318]/50 flex flex-col gap-2"
          >
            <div className="text-[11px] text-[#94A3B8]">
              Inject an operator news/volatility catalyst to test the Event Sniper pipeline live:
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={catalystText}
                onChange={(e) => setCatalystText(e.target.value)}
                placeholder="e.g. Spot ETF inflow spike $420M in 15m"
                className="flex-1 px-2.5 py-1.5 text-xs bg-[#090B0E] border border-[#1E2530] focus:border-[#22D3EE] focus:outline-none text-[#F1F5F9]"
              />
              <select
                value={catalystSentiment}
                onChange={(e) => setCatalystSentiment(e.target.value as 'bullish' | 'bearish')}
                className="px-2 py-1.5 text-xs bg-[#090B0E] border border-[#1E2530] text-[#F1F5F9]"
              >
                <option value="bullish">Bullish</option>
                <option value="bearish">Bearish</option>
              </select>
              <button
                type="submit"
                disabled={injecting || !catalystText.trim()}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-[#22D3EE] text-[#090B0E] hover:bg-[#38BDF8] disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <Zap className="w-3.5 h-3.5" />
                Trigger
              </button>
            </div>
          </form>

          <div className="divide-y divide-[#1E2530] max-h-[320px] overflow-y-auto">
            {snapshot.catalysts.length === 0 ? (
              <div className="px-5 py-8 text-center text-xs text-[#64748B]">
                Monitoring spot venues for high-velocity sweep catalysts (&gt;$14/s) or operator triggers.
              </div>
            ) : (
              snapshot.catalysts.map((c) => (
                <div key={c.id} className="px-5 py-3">
                  <div className="flex items-center justify-between text-[11px]">
                    <div className="flex items-center gap-2">
                      <span
                        className={`font-medium ${
                          c.sentiment === 'bullish' ? 'text-[#10B981]' : 'text-[#EF4444]'
                        }`}
                      >
                        {c.sentiment === 'bullish' ? 'Bullish Shock' : 'Bearish Shock'}
                      </span>
                      <span className="text-[#64748B]" aria-hidden="true">·</span>
                      <span className="text-[#94A3B8]">{c.source}</span>
                    </div>
                    <span className="tabular text-[#64748B]">
                      Impact {safeFmt(safeNum(c.impactScore) * 100, 0, '0')}% ·{' '}
                      {new Date(c.timestamp).toLocaleTimeString([], { hour12: false })}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-[#F1F5F9]">{c.headline}</p>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Stage 4: Blocked Signal Audit ("Why It Didn't Trade") */}
        <div className="xl:col-span-7 bg-[#090B0E] flex flex-col">
          <div className="px-5 py-3 border-b border-[#1E2530] bg-[#0F1318] flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xs font-medium text-[#F1F5F9]">
              Stage 4 · Blocked Signal Gate Audit ("Why It Didn't Trade")
            </h2>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={auditQuery}
                onChange={(e) => setAuditQuery(e.target.value)}
                placeholder="Filter gate or strategy..."
                className="pl-8 pr-3 py-1 text-xs bg-[#090B0E] border border-[#1E2530] focus:border-[#22D3EE] focus:outline-none text-[#F1F5F9] w-52"
              />
            </div>
          </div>

          <div className="divide-y divide-[#1E2530] max-h-[380px] overflow-y-auto">
            {blockedTraces.length === 0 ? (
              <div className="px-5 py-10 text-center text-xs text-[#64748B]">
                No blocked signals matching your filter yet. Whenever a candidate edge is rejected by Spread Cap, Toxicity Shield, Cooldown, or Master Switch, its full audit trail appears here.
              </div>
            ) : (
              blockedTraces.slice(0, 25).map((t) => {
                const failedGate = t.gates.find((g) => !g.passed);
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onInspectTrace(t)}
                    className="w-full text-left px-5 py-3 hover:bg-[#0F1318] transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[#F59E0B] font-medium shrink-0">
                          {failedGate?.gateName ?? 'Gate Rejected'}
                        </span>
                        <span className="text-[#64748B]" aria-hidden="true">·</span>
                        <span className="text-[#94A3B8] truncate">{t.controllerName}</span>
                      </div>
                      <span className="tabular text-[#64748B] shrink-0">
                        {new Date(t.timestamp).toLocaleTimeString([], { hour12: false })}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-[#F1F5F9] truncate">
                      {failedGate?.detail ?? t.summary}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
