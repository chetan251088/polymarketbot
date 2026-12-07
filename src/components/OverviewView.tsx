import { useState } from 'react';
import { ShieldAlert, Power, PauseCircle, XCircle, ArrowUpRight } from 'lucide-react';
import type {
  DecisionTrace,
  EngineSnapshot,
  PositionExecutorRecord,
} from '../shared/types.ts';
import { LiveAlphaChart } from './LiveAlphaChart.tsx';

interface OverviewViewProps {
  snapshot: EngineSnapshot;
  onMasterAction: (action: 'arm' | 'disarm' | 'stop_entry' | 'kill' | 'reset_kill') => Promise<void>;
  onForceExit: (id: string) => Promise<void>;
  onFlattenAll: () => Promise<void>;
  onInspectTrace: (trace: DecisionTrace, executor?: PositionExecutorRecord) => void;
}

export function OverviewView({
  snapshot,
  onMasterAction,
  onForceExit,
  onFlattenAll,
  onInspectTrace,
}: OverviewViewProps) {
  const [selectedMarketId, setSelectedMarketId] = useState<string>('pm-btc-5m-updown');
  const [executorTab, setExecutorTab] = useState<'active' | 'closed'>('active');
  const [traceFilter, setTraceFilter] = useState<'all' | 'EXECUTED' | 'BLOCKED'>('all');
  const [confirmKill, setConfirmKill] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const { engine, btc, markets, activeExecutors, closedExecutors, traces } = snapshot;
  const selectedMarket =
    markets.find((m) => m.id === selectedMarketId) ?? markets[0];

  const totalSessionPnl = engine.realizedPnlUsd + engine.unrealizedPnlUsd;
  const filteredTraces =
    traceFilter === 'all' ? traces : traces.filter((t) => t.outcome === traceFilter);

  const runMaster = async (action: 'arm' | 'disarm' | 'stop_entry' | 'kill' | 'reset_kill') => {
    setBusyAction(action);
    try {
      await onMasterAction(action);
      setConfirmKill(false);
    } finally {
      setBusyAction(null);
    }
  };

  const inspectExecutor = (exec: PositionExecutorRecord) => {
    const trace = traces.find((t) => t.id === exec.traceId);
    if (trace) {
      onInspectTrace(trace, exec);
    }
  };

  return (
    <div className="divide-y divide-[#1E2530]">
      {/* Master Control Switch & BTC Consensus Command Strip */}
      <section className="px-5 py-3.5 bg-[#0F1318] flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center border border-[#1E2530] bg-[#090B0E]">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runMaster('arm')}
              className={`px-3 py-1.5 text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 ${
                engine.armed && engine.mode === 'paper' && !engine.killSwitchEngaged
                  ? 'bg-[#10B981]/15 text-[#10B981]'
                  : 'text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              <Power className="w-3.5 h-3.5" />
              Arm Engine
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runMaster('stop_entry')}
              className={`px-3 py-1.5 text-xs font-medium flex items-center gap-1.5 border-l border-[#1E2530] transition-colors whitespace-nowrap shrink-0 ${
                engine.mode === 'stop_entry'
                  ? 'bg-[#F59E0B]/15 text-[#F59E0B]'
                  : 'text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              <PauseCircle className="w-3.5 h-3.5" />
              Drain Entries
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void runMaster('disarm')}
              className={`px-3 py-1.5 text-xs font-medium border-l border-[#1E2530] transition-colors whitespace-nowrap shrink-0 ${
                !engine.armed && !engine.killSwitchEngaged
                  ? 'bg-[#1E2530] text-[#F1F5F9]'
                  : 'text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              Standby
            </button>
          </div>

          <button
            type="button"
            disabled={activeExecutors.length === 0}
            onClick={() => void onFlattenAll()}
            className="px-3 py-1.5 text-xs font-medium border border-[#1E2530] bg-[#090B0E] text-[#94A3B8] hover:text-[#F1F5F9] hover:border-[#2A3441] disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
          >
            Flatten All ({activeExecutors.length})
          </button>

          {!confirmKill ? (
            <button
              type="button"
              onClick={() => setConfirmKill(true)}
              className={`px-3 py-1.5 text-xs font-medium flex items-center gap-1.5 border transition-colors whitespace-nowrap shrink-0 ${
                engine.killSwitchEngaged
                  ? 'bg-[#EF4444]/20 border-[#EF4444] text-[#EF4444]'
                  : 'border-[#EF4444]/40 text-[#EF4444] hover:bg-[#EF4444]/10'
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              {engine.killSwitchEngaged ? 'Kill Engaged' : 'Emergency Kill'}
            </button>
          ) : (
            <div className="flex items-center gap-1.5 border border-[#EF4444] bg-[#EF4444]/10 px-2.5 py-1">
              <span className="text-xs text-[#EF4444] font-medium whitespace-nowrap">
                Halt &amp; flatten all?
              </span>
              <button
                type="button"
                onClick={() => void runMaster('kill')}
                className="px-2 py-0.5 text-[11px] font-semibold bg-[#EF4444] text-white whitespace-nowrap"
              >
                Confirm Kill
              </button>
              <button
                type="button"
                onClick={() => setConfirmKill(false)}
                className="px-1.5 py-0.5 text-[11px] text-[#94A3B8] hover:text-[#F1F5F9]"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        {/* Live BTC Multi-Exchange Consensus Anchor */}
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <div>
            <span className="text-[#64748B] mr-1.5">BTC Median</span>
            <span className="tabular font-medium text-[#F1F5F9]">
              ${btc.medianPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
          <span className="text-[#1E2530]" aria-hidden="true">|</span>
          <div>
            <span className="text-[#64748B] mr-1.5">Velocity</span>
            <span
              className={`tabular font-medium ${
                btc.velocityPerSec >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
              }`}
            >
              {btc.velocityPerSec >= 0 ? '+' : ''}${btc.velocityPerSec.toFixed(1)}/s
            </span>
          </div>
          <span className="text-[#1E2530]" aria-hidden="true">|</span>
          <div>
            <span className="text-[#64748B] mr-1.5">5m Beat</span>
            <span className="tabular text-[#F59E0B]">
              ${btc.referencePrice5m.toFixed(1)} ({btc.window5mRemainingSec}s)
            </span>
          </div>
          <span className="text-[#1E2530]" aria-hidden="true">|</span>
          <div>
            <span className="text-[#64748B] mr-1.5">Feed Δ</span>
            <span className="tabular text-[#94A3B8]">{btc.feedSpreadBps.toFixed(1)} bps</span>
          </div>
        </div>
      </section>

      {/* 4-Column Slim Institutional KPI Grid */}
      <section className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-[#1E2530] bg-[#090B0E]">
        <div className="px-5 py-4">
          <div className="flex items-center justify-between gap-2 text-xs text-[#64748B]">
            <span>
              {snapshot.clob.executionMode === 'live'
                ? 'Live Wallet Equity · Net P&L'
                : 'Paper Bankroll · Net P&L'}
            </span>
            <span
              className={`text-[10px] font-mono uppercase tracking-wider ${
                snapshot.clob.executionMode === 'live' ? 'text-[#10B981]' : 'text-[#F59E0B]'
              }`}
            >
              {snapshot.clob.executionMode === 'live' ? 'LIVE CLOB' : 'PAPER'}
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="text-xl font-semibold tabular text-[#F1F5F9]">
              ${engine.equityUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
            <span
              className={`text-xs font-medium tabular ${
                totalSessionPnl >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
              }`}
            >
              {totalSessionPnl >= 0 ? '+' : ''}${totalSessionPnl.toFixed(2)}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-[#64748B] tabular">
            Realized {engine.realizedPnlUsd >= 0 ? '+' : ''}${engine.realizedPnlUsd.toFixed(2)} · Open{' '}
            {engine.unrealizedPnlUsd >= 0 ? '+' : ''}${engine.unrealizedPnlUsd.toFixed(2)}
          </div>
          {snapshot.clob.privateKeyConfigured && (
            <div className="mt-1 text-[10px] font-mono text-[#94A3B8] truncate" title={snapshot.clob.lastError ?? undefined}>
              Wallet USDC.e:{' '}
              <span className="text-[#22D3EE]">
                ${(snapshot.clob.usdcBalance ?? 0).toFixed(2)}
              </span>{' '}
              · sigType {snapshot.clob.signatureType}
              {snapshot.clob.geoBlocked && snapshot.clob.liveTradingEnabled ? (
                <span className="text-[#F59E0B]"> · Geo-blocked ({snapshot.clob.geoCountry ?? 'region'})</span>
              ) : null}
            </div>
          )}
        </div>

        <div className="px-5 py-4">
          <div className="text-xs text-[#64748B]">Win Rate · Profit Factor</div>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="text-xl font-semibold tabular text-[#F1F5F9]">
              {engine.winRatePct.toFixed(1)}%
            </span>
            <span className="text-xs tabular text-[#22D3EE]">
              PF {engine.profitFactor.toFixed(2)}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-[#64748B] tabular">
            {engine.totalWins} wins / {engine.totalClosedTrades} closed · DD {engine.currentDrawdownPct.toFixed(2)}%
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="text-xs text-[#64748B]">Active Exposure · Slots</div>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="text-xl font-semibold tabular text-[#F1F5F9]">
              ${engine.totalExposureUsd.toFixed(0)}
            </span>
            <span className="text-xs tabular text-[#94A3B8]">
              / ${snapshot.protections.exposureCap.maxTotalExposureUsd}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-[#64748B] tabular">
            {activeExecutors.length} active executors · {snapshot.locks.length} protection locks
          </div>
        </div>

        <div className="px-5 py-4">
          <div className="text-xs text-[#64748B]">Hot-Loop Tick-to-Trade</div>
          <div className="mt-1.5 flex items-baseline gap-2.5">
            <span className="text-xl font-semibold tabular text-[#22D3EE]">
              {engine.avgTickToTradeUs}µs
            </span>
            <span className="text-xs tabular text-[#94A3B8]">
              p99 {engine.p99TickToTradeUs}µs
            </span>
          </div>
          <div className="mt-1 text-[11px] text-[#64748B] tabular">
            {engine.ticksProcessed.toLocaleString()} ticks evaluated · {snapshot.strategies.filter((s) => s.enabled).length}/{snapshot.strategies.length} controllers on
          </div>
        </div>
      </section>

      {/* Primary 60 / 40 Split Execution Workspace */}
      <section className="grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-[#1E2530]">
        {/* Left 7 Columns: Market Selector + Alpha Chart + PositionExecutors Table */}
        <div className="xl:col-span-7 flex flex-col min-w-0">
          {/* Market Contract Strip */}
          <div className="flex items-center overflow-x-auto border-b border-[#1E2530] bg-[#090B0E]">
            {markets.map((m) => {
              const active = m.id === selectedMarket?.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setSelectedMarketId(m.id)}
                  className={`px-3.5 py-2.5 text-left border-r border-[#1E2530] transition-colors shrink-0 ${
                    active
                      ? 'bg-[#0F1318] text-[#F1F5F9]'
                      : 'text-[#64748B] hover:text-[#94A3B8] hover:bg-[#0F1318]/50'
                  }`}
                >
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className={active ? 'text-[#22D3EE] font-medium' : 'text-[#94A3B8]'}>
                      {m.category}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular">{(m.yesMid * 100).toFixed(1)}¢</span>
                  </div>
                  <div className="text-xs truncate max-w-[170px] mt-0.5">{m.question}</div>
                </button>
              );
            })}
          </div>

          {selectedMarket && (
            <LiveAlphaChart market={selectedMarket} activeExecutors={activeExecutors} />
          )}

          {/* Active / Closed PositionExecutors Table */}
          <div className="flex-1 bg-[#090B0E]">
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-[#1E2530] bg-[#0F1318]">
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={() => setExecutorTab('active')}
                  className={`text-xs font-medium transition-colors whitespace-nowrap ${
                    executorTab === 'active'
                      ? 'text-[#F1F5F9]'
                      : 'text-[#64748B] hover:text-[#94A3B8]'
                  }`}
                >
                  Active PositionExecutors ({activeExecutors.length})
                </button>
                <button
                  type="button"
                  onClick={() => setExecutorTab('closed')}
                  className={`text-xs font-medium transition-colors whitespace-nowrap ${
                    executorTab === 'closed'
                      ? 'text-[#F1F5F9]'
                      : 'text-[#64748B] hover:text-[#94A3B8]'
                  }`}
                >
                  Closed Ledger ({closedExecutors.length})
                </button>
              </div>
              <span className="text-[11px] text-[#64748B]">
                Click any row for trade reasoning
              </span>
            </div>

            {executorTab === 'active' ? (
              activeExecutors.length === 0 ? (
                <div className="px-5 py-12 text-center text-xs text-[#64748B]">
                  No active PositionExecutors right now. Controllers are scanning live CLOB odds and BTC spot velocity for net edge above threshold.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[#1E2530] text-[#64748B] text-left">
                        <th className="py-2 px-4 font-medium">Controller · Contract</th>
                        <th className="py-2 px-3 font-medium">Side</th>
                        <th className="py-2 px-3 font-medium text-right">Entry / Mark</th>
                        <th className="py-2 px-3 font-medium text-right">Size</th>
                        <th className="py-2 px-3 font-medium text-right">Unrealized</th>
                        <th className="py-2 px-3 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E2530]">
                      {activeExecutors.map((exec) => (
                        <tr
                          key={exec.id}
                          onClick={() => inspectExecutor(exec)}
                          className="hover:bg-[#0F1318] cursor-pointer transition-colors"
                        >
                          <td className="py-2.5 px-4 max-w-[230px]">
                            <div className="font-medium text-[#F1F5F9] truncate">
                              {exec.controllerName}
                            </div>
                            <div className="text-[11px] text-[#64748B] truncate">
                              {exec.marketQuestion} · {exec.closingPending ? 'SELLING' : exec.status}
                              {typeof exec.liveWinProb === 'number' && (
                                <span
                                  className={
                                    exec.tradeHealth === 'WINNING'
                                      ? ' text-[#10B981]'
                                      : exec.tradeHealth === 'DANGER_FLIP'
                                        ? ' text-[#EF4444]'
                                        : ' text-[#F59E0B]'
                                  }
                                >
                                  {' '}
                                  · Odds {(exec.liveWinProb * 100).toFixed(0)}%
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 tabular">
                            <span
                              className={
                                exec.side === 'YES'
                                  ? 'text-[#10B981]'
                                  : exec.side === 'NO'
                                    ? 'text-[#EF4444]'
                                    : 'text-[#22D3EE]'
                              }
                            >
                              {exec.side}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right tabular text-[#94A3B8]">
                            ${exec.entryPrice.toFixed(3)} /{' '}
                            <span className="text-[#F1F5F9]">${exec.markPrice.toFixed(3)}</span>
                          </td>
                          <td className="py-2.5 px-3 text-right tabular text-[#F1F5F9]">
                            ${exec.sizeUsd}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right tabular font-medium ${
                              exec.unrealizedPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                            }`}
                          >
                            {exec.unrealizedPnlUsd >= 0 ? '+' : ''}$
                            {exec.unrealizedPnlUsd.toFixed(2)} (
                            {(exec.unrealizedPnlPct * 100).toFixed(1)}%)
                          </td>
                          <td
                            className="py-2.5 px-3 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              disabled={Boolean(exec.closingPending)}
                              onClick={() => void onForceExit(exec.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-[#EF4444] border border-[#EF4444]/30 hover:bg-[#EF4444]/10 disabled:opacity-50 transition-colors whitespace-nowrap"
                            >
                              <XCircle className="w-3 h-3" />
                              {exec.closingPending ? 'Selling' : 'Exit'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : closedExecutors.length === 0 ? (
              <div className="px-5 py-12 text-center text-xs text-[#64748B]">
                No closed trades yet this session. Completed PositionExecutors and TripleBarrier exit triggers will appear here.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#1E2530] text-[#64748B] text-left">
                      <th className="py-2 px-4 font-medium">Controller · Exit Trigger</th>
                      <th className="py-2 px-3 font-medium">Side</th>
                      <th className="py-2 px-3 font-medium text-right">Entry / Exit</th>
                      <th className="py-2 px-3 font-medium text-right">Realized P&amp;L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E2530]">
                    {closedExecutors.slice(0, 14).map((exec) => {
                      const pnl = exec.realizedPnlUsd ?? 0;
                      return (
                        <tr
                          key={exec.id}
                          onClick={() => inspectExecutor(exec)}
                          className="hover:bg-[#0F1318] cursor-pointer transition-colors"
                        >
                          <td className="py-2.5 px-4 max-w-[270px]">
                            <div className="font-medium text-[#F1F5F9] truncate">
                              {exec.controllerName}
                            </div>
                            <div className="text-[11px] text-[#64748B] truncate">
                              {exec.closeReason}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 tabular text-[#94A3B8]">{exec.side}</td>
                          <td className="py-2.5 px-3 text-right tabular text-[#94A3B8]">
                            ${exec.entryPrice.toFixed(3)} → ${exec.markPrice.toFixed(3)}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right tabular font-medium ${
                              pnl >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                            }`}
                          >
                            {pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Right 5 Columns: Live Trade Reasoning & Gate Audit Stream */}
        <div className="xl:col-span-5 flex flex-col bg-[#090B0E] min-w-0">
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-[#1E2530] bg-[#0F1318]">
            <h2 className="text-xs font-medium text-[#F1F5F9]">
              Live Trade Reasoning Stream
            </h2>
            <div className="flex items-center border border-[#1E2530] bg-[#090B0E]">
              {(['all', 'EXECUTED', 'BLOCKED'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setTraceFilter(f)}
                  className={`px-2 py-1 text-[11px] transition-colors whitespace-nowrap ${
                    traceFilter === f
                      ? 'bg-[#141920] text-[#22D3EE]'
                      : 'text-[#64748B] hover:text-[#F1F5F9]'
                  }`}
                >
                  {f === 'all' ? 'All' : f === 'EXECUTED' ? 'Executed' : 'Blocked'}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto max-h-[620px] divide-y divide-[#1E2530]">
            {filteredTraces.length === 0 ? (
              <div className="px-5 py-12 text-center text-xs text-[#64748B]">
                Waiting for controllers to emit signals against live market feeds...
              </div>
            ) : (
              filteredTraces.slice(0, 30).map((trace) => {
                const isExec = trace.outcome === 'EXECUTED';
                const linkedExec =
                  activeExecutors.find((e) => e.traceId === trace.id) ??
                  closedExecutors.find((e) => e.traceId === trace.id);
                return (
                  <button
                    key={trace.id}
                    type="button"
                    onClick={() => onInspectTrace(trace, linkedExec)}
                    className="w-full text-left px-4 py-3 hover:bg-[#0F1318] transition-colors group"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`font-medium ${
                            isExec ? 'text-[#10B981]' : 'text-[#F59E0B]'
                          }`}
                        >
                          {isExec ? trace.action.replace('_', ' ') : 'Blocked'}
                        </span>
                        <span className="text-[#64748B]" aria-hidden="true">·</span>
                        <span className="text-[#94A3B8] truncate">{trace.controllerName}</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 tabular text-[#64748B]">
                        <span>
                          {new Date(trace.timestamp).toLocaleTimeString([], { hour12: false })}
                        </span>
                        <ArrowUpRight className="w-3 h-3 opacity-0 group-hover:opacity-100 text-[#22D3EE] transition-opacity" />
                      </div>
                    </div>

                    <p className="mt-1 text-xs text-[#F1F5F9] leading-relaxed line-clamp-2">
                      {trace.summary}
                    </p>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[#64748B] tabular">
                      <span>
                        Edge{' '}
                        <span className={trace.inputs.netEdgePct > 0 ? 'text-[#10B981]' : 'text-[#94A3B8]'}>
                          {(trace.inputs.netEdgePct * 100).toFixed(2)}%
                        </span>
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        Model {(trace.inputs.modelProb * 100).toFixed(0)}% vs{' '}
                        {(trace.inputs.marketImpliedProb * 100).toFixed(0)}%
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>OFI {(trace.inputs.ofiScore * 100).toFixed(0)}%</span>
                      {isExec && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#22D3EE]">${trace.sizing.approvedUsd}</span>
                        </>
                      )}
                    </div>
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
