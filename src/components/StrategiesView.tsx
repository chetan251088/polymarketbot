import { useState } from 'react';
import { SlidersHorizontal, Download, Check } from 'lucide-react';
import type {
  EngineSnapshot,
  StrategyControllerConfig,
  StrategyId,
} from '../shared/types.ts';

interface StrategiesViewProps {
  snapshot: EngineSnapshot;
  onUpdateStrategy: (
    id: StrategyId,
    patch: Partial<Omit<StrategyControllerConfig, 'id' | 'tripleBarrier'>> & {
      tripleBarrier?: Partial<StrategyControllerConfig['tripleBarrier']>;
    },
  ) => Promise<void>;
}

export function StrategiesView({ snapshot, onUpdateStrategy }: StrategiesViewProps) {
  const [expandedId, setExpandedId] = useState<StrategyId | null>('apex_crypto_scalper');
  const [originFilter, setOriginFilter] = useState<string>('all');
  const [drafts, setDrafts] = useState<Record<string, StrategyControllerConfig>>({});
  const [savedId, setSavedId] = useState<string | null>(null);

  const visibleStrategies =
    originFilter === 'all'
      ? snapshot.strategies
      : snapshot.strategies.filter((s) => s.origin === originFilter);

  const openEditor = (strat: StrategyControllerConfig) => {
    if (expandedId === strat.id) {
      setExpandedId(null);
      return;
    }
    setDrafts((prev) => ({ ...prev, [strat.id]: structuredClone(strat) }));
    setExpandedId(strat.id);
  };

  const updateDraftField = (
    id: StrategyId,
    updater: (s: StrategyControllerConfig) => StrategyControllerConfig,
  ) => {
    const base =
      drafts[id] ?? snapshot.strategies.find((s) => s.id === id);
    if (!base) return;
    setDrafts((prev) => ({ ...prev, [id]: updater(structuredClone(base)) }));
  };

  const saveDraft = async (id: StrategyId) => {
    const d = drafts[id];
    if (!d) return;
    await onUpdateStrategy(id, {
      maxAllocationUsd: d.maxAllocationUsd,
      minEdgePct: d.minEdgePct,
      cooldownSec: d.cooldownSec,
      maxSpreadBps: d.maxSpreadBps,
      kellyMultiplier: d.kellyMultiplier,
      tripleBarrier: d.tripleBarrier,
    });
    setSavedId(id);
    window.setTimeout(() => setSavedId((curr) => (curr === id ? null : curr)), 1800);
  };

  const handleExport = () => {
    window.location.href = '/api/export/config';
  };

  return (
    <div className="divide-y divide-[#1E2530]">
      <section className="px-5 py-4 bg-[#0F1318] flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-base font-semibold text-[#F1F5F9]">
            Modular Strategy Controller Matrix ({snapshot.strategies.length})
          </h1>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Flagship Apex 6-Factor Microstructure Scalper &amp; Perp-Polymarket Delta-Hedge alongside Hummingbot V2, Freqtrade Core, and your Polymarket repo.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center border border-[#1E2530] bg-[#090B0E]">
            {(
              [
                ['all', 'All'],
                ['Apex Quant Engine', 'Apex Flagship'],
                ['Perp + Polymarket', 'Perp + Poly'],
                ['Hummingbot V2', 'Hummingbot V2'],
                ['Freqtrade Core', 'Freqtrade'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setOriginFilter(key)}
                className={`px-2.5 py-1.5 text-xs transition-colors whitespace-nowrap ${
                  originFilter === key
                    ? 'bg-[#141920] text-[#22D3EE]'
                    : 'text-[#64748B] hover:text-[#F1F5F9]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#F1F5F9] bg-[#090B0E] border border-[#2A3441] hover:border-[#22D3EE] transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 text-[#22D3EE]" />
            Export Config JSON
          </button>
        </div>
      </section>

      <section className="divide-y divide-[#1E2530] bg-[#090B0E]">
        {visibleStrategies.map((strat) => {
          const m = snapshot.strategyMetrics[strat.id];
          const isExpanded = expandedId === strat.id;
          const draft = drafts[strat.id] ?? strat;
          const totalPnl = m.realizedPnlUsd + m.unrealizedPnlUsd;

          return (
            <div key={strat.id} className="bg-[#090B0E]">
              <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-4 hover:bg-[#0F1318]/70 transition-colors">
                <div className="min-w-[260px] flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#64748B]">
                    <span className={strat.enabled ? 'text-[#10B981] font-medium' : 'text-[#64748B]'}>
                      {strat.enabled ? 'Active' : 'Disabled'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#94A3B8]">{strat.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>{strat.origin}</span>
                  </div>
                  <h2 className="text-sm font-semibold text-[#F1F5F9] mt-1">{strat.name}</h2>
                  <p className="text-xs text-[#94A3B8] mt-0.5 max-w-2xl">{strat.description}</p>
                </div>

                {/* Inline Tabular Performance Metrics */}
                <div className="grid grid-cols-4 gap-5 text-right text-xs tabular shrink-0">
                  <div>
                    <div className="text-[11px] text-[#64748B]">Session P&amp;L</div>
                    <div
                      className={`mt-0.5 font-medium ${
                        totalPnl >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                      }`}
                    >
                      {totalPnl >= 0 ? '+' : ''}${totalPnl.toFixed(2)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#64748B]">Win Rate</div>
                    <div className="mt-0.5 text-[#F1F5F9]">
                      {m.winRatePct.toFixed(1)}%{' '}
                      <span className="text-[#64748B]">({m.closedTrades})</span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#64748B]">Signals Pass/Blk</div>
                    <div className="mt-0.5 text-[#F1F5F9]">
                      <span className="text-[#10B981]">{m.signalsApproved}</span> /{' '}
                      <span className="text-[#F59E0B]">{m.signalsBlocked}</span>
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#64748B]">TripleBarrier</div>
                    <div className="mt-0.5 text-[#94A3B8]">
                      +{(strat.tripleBarrier.takeProfitPct * 100).toFixed(1)}% / -
                      {(strat.tripleBarrier.stopLossPct * 100).toFixed(1)}%
                    </div>
                  </div>
                </div>

                {/* Controls */}
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditor(strat)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border transition-colors whitespace-nowrap ${
                      isExpanded
                        ? 'border-[#22D3EE] text-[#22D3EE] bg-[#141920]'
                        : 'border-[#1E2530] text-[#94A3B8] hover:text-[#F1F5F9] bg-[#0F1318]'
                    }`}
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    Configure
                  </button>
                  <button
                    type="button"
                    onClick={() => void onUpdateStrategy(strat.id, { enabled: !strat.enabled })}
                    className={`px-3 py-1.5 text-xs font-medium border transition-colors whitespace-nowrap ${
                      strat.enabled
                        ? 'border-[#10B981]/50 bg-[#10B981]/10 text-[#10B981] hover:bg-[#10B981]/20'
                        : 'border-[#2A3441] bg-[#0F1318] text-[#94A3B8] hover:text-[#F1F5F9]'
                    }`}
                  >
                    {strat.enabled ? 'Enabled' : 'Enable'}
                  </button>
                </div>
              </div>

              {/* Expandable Hot-Reload Parameter & TripleBarrier Editor */}
              {isExpanded && (
                <div className="px-5 py-4 bg-[#0F1318] border-t border-[#1E2530]">
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    {/* Entry & Sizing Parameters */}
                    <div>
                      <h3 className="text-xs font-medium text-[#94A3B8] mb-3">
                        Controller Entry &amp; Kelly Sizing
                      </h3>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                        <label className="block">
                          <span className="text-[#64748B] block mb-1">Min Net Edge (%)</span>
                          <input
                            type="number"
                            step="0.1"
                            min="0.1"
                            max="25"
                            value={Number((draft.minEdgePct * 100).toFixed(2))}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) {
                                updateDraftField(strat.id, (s) => ({
                                  ...s,
                                  minEdgePct: Math.max(0.001, v / 100),
                                }));
                              }
                            }}
                            className="w-full px-2.5 py-1.5 bg-[#090B0E] border border-[#1E2530] focus:border-[#22D3EE] focus:outline-none tabular text-[#F1F5F9]"
                          />
                        </label>

                        <label className="block">
                          <span className="text-[#64748B] block mb-1">Max Alloc ($)</span>
                          <input
                            type="number"
                            step="25"
                            min="25"
                            max="5000"
                            value={draft.maxAllocationUsd}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) {
                                updateDraftField(strat.id, (s) => ({ ...s, maxAllocationUsd: v }));
                              }
                            }}
                            className="w-full px-2.5 py-1.5 bg-[#090B0E] border border-[#1E2530] focus:border-[#22D3EE] focus:outline-none tabular text-[#F1F5F9]"
                          />
                        </label>

                        <label className="block">
                          <span className="text-[#64748B] block mb-1">Kelly Fraction</span>
                          <input
                            type="number"
                            step="0.05"
                            min="0.05"
                            max="1"
                            value={draft.kellyMultiplier}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) {
                                updateDraftField(strat.id, (s) => ({ ...s, kellyMultiplier: v }));
                              }
                            }}
                            className="w-full px-2.5 py-1.5 bg-[#090B0E] border border-[#1E2530] focus:border-[#22D3EE] focus:outline-none tabular text-[#F1F5F9]"
                          />
                        </label>

                        <label className="block">
                          <span className="text-[#64748B] block mb-1">Max Spread (bps)</span>
                          <input
                            type="number"
                            step="10"
                            min="20"
                            max="1500"
                            value={draft.maxSpreadBps}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) {
                                updateDraftField(strat.id, (s) => ({ ...s, maxSpreadBps: v }));
                              }
                            }}
                            className="w-full px-2.5 py-1.5 bg-[#090B0E] border border-[#1E2530] focus:border-[#22D3EE] focus:outline-none tabular text-[#F1F5F9]"
                          />
                        </label>

                        <label className="block">
                          <span className="text-[#64748B] block mb-1">Cooldown (sec)</span>
                          <input
                            type="number"
                            step="1"
                            min="2"
                            max="300"
                            value={draft.cooldownSec}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) {
                                updateDraftField(strat.id, (s) => ({ ...s, cooldownSec: v }));
                              }
                            }}
                            className="w-full px-2.5 py-1.5 bg-[#090B0E] border border-[#1E2530] focus:border-[#22D3EE] focus:outline-none tabular text-[#F1F5F9]"
                          />
                        </label>
                      </div>
                    </div>

                    {/* Hummingbot TripleBarrierConfig */}
                    <div>
                      <h3 className="text-xs font-medium text-[#94A3B8] mb-3">
                        Hummingbot TripleBarrier Executor Bounds
                      </h3>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                        <label className="block">
                          <span className="text-[#64748B] block mb-1">Take Profit (%)</span>
                          <input
                            type="number"
                            step="0.2"
                            min="0.5"
                            max="50"
                            value={Number((draft.tripleBarrier.takeProfitPct * 100).toFixed(2))}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) {
                                updateDraftField(strat.id, (s) => ({
                                  ...s,
                                  tripleBarrier: { ...s.tripleBarrier, takeProfitPct: v / 100 },
                                }));
                              }
                            }}
                            className="w-full px-2.5 py-1.5 bg-[#090B0E] border border-[#1E2530] focus:border-[#10B981] focus:outline-none tabular text-[#10B981]"
                          />
                        </label>

                        <label className="block">
                          <span className="text-[#64748B] block mb-1">Stop Loss (%)</span>
                          <input
                            type="number"
                            step="0.2"
                            min="0.5"
                            max="50"
                            value={Number((draft.tripleBarrier.stopLossPct * 100).toFixed(2))}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) {
                                updateDraftField(strat.id, (s) => ({
                                  ...s,
                                  tripleBarrier: { ...s.tripleBarrier, stopLossPct: v / 100 },
                                }));
                              }
                            }}
                            className="w-full px-2.5 py-1.5 bg-[#090B0E] border border-[#1E2530] focus:border-[#EF4444] focus:outline-none tabular text-[#EF4444]"
                          />
                        </label>

                        <label className="block">
                          <span className="text-[#64748B] block mb-1">Time Barrier (sec)</span>
                          <input
                            type="number"
                            step="5"
                            min="15"
                            max="900"
                            value={draft.tripleBarrier.timeLimitSec}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) {
                                updateDraftField(strat.id, (s) => ({
                                  ...s,
                                  tripleBarrier: { ...s.tripleBarrier, timeLimitSec: v },
                                }));
                              }
                            }}
                            className="w-full px-2.5 py-1.5 bg-[#090B0E] border border-[#1E2530] focus:border-[#F59E0B] focus:outline-none tabular text-[#F59E0B]"
                          />
                        </label>

                        <label className="block">
                          <span className="text-[#64748B] block mb-1">Trail Activate (%)</span>
                          <input
                            type="number"
                            step="0.2"
                            min="0.3"
                            max="30"
                            value={Number((draft.tripleBarrier.trailingActivationPct * 100).toFixed(2))}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) {
                                updateDraftField(strat.id, (s) => ({
                                  ...s,
                                  tripleBarrier: { ...s.tripleBarrier, trailingActivationPct: v / 100 },
                                }));
                              }
                            }}
                            className="w-full px-2.5 py-1.5 bg-[#090B0E] border border-[#1E2530] focus:border-[#22D3EE] focus:outline-none tabular text-[#F1F5F9]"
                          />
                        </label>

                        <label className="block">
                          <span className="text-[#64748B] block mb-1">Trail Delta (%)</span>
                          <input
                            type="number"
                            step="0.1"
                            min="0.2"
                            max="20"
                            value={Number((draft.tripleBarrier.trailingDeltaPct * 100).toFixed(2))}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) {
                                updateDraftField(strat.id, (s) => ({
                                  ...s,
                                  tripleBarrier: { ...s.tripleBarrier, trailingDeltaPct: v / 100 },
                                }));
                              }
                            }}
                            className="w-full px-2.5 py-1.5 bg-[#090B0E] border border-[#1E2530] focus:border-[#22D3EE] focus:outline-none tabular text-[#F1F5F9]"
                          />
                        </label>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 pt-3 border-t border-[#1E2530] flex items-center justify-end gap-3">
                    {savedId === strat.id && (
                      <span className="inline-flex items-center gap-1 text-xs text-[#10B981]">
                        <Check className="w-3.5 h-3.5" />
                        Hot-reloaded live
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void saveDraft(strat.id)}
                      className="px-4 py-1.5 text-xs font-medium bg-[#22D3EE] text-[#090B0E] hover:bg-[#38BDF8] transition-colors whitespace-nowrap"
                    >
                      Apply Parameters Live
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </section>
    </div>
  );
}
