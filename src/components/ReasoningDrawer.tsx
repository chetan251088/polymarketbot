import { X } from 'lucide-react';
import type { DecisionTrace, PositionExecutorRecord } from '../shared/types.ts';

interface ReasoningDrawerProps {
  trace: DecisionTrace | null;
  executor?: PositionExecutorRecord | null;
  onClose: () => void;
  onForceExit?: (id: string) => void;
}

export function ReasoningDrawer({
  trace,
  executor,
  onClose,
  onForceExit,
}: ReasoningDrawerProps) {
  if (!trace) return null;

  const isExecuted = trace.outcome === 'EXECUTED';
  const modelPct = Math.max(0, Math.min(100, trace.inputs.modelProb * 100));
  const marketPct = Math.max(0, Math.min(100, trace.inputs.marketImpliedProb * 100));

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/60"
      role="dialog"
      aria-modal="true"
      aria-label="Trade Reasoning Inspector"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[540px] h-full bg-[#0F1318] border-l border-[#1E2530] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#1E2530]">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
              <span className={isExecuted ? 'text-[#10B981] font-medium' : 'text-[#F59E0B] font-medium'}>
                {isExecuted ? 'Executed' : 'Blocked by Gate'}
              </span>
              <span aria-hidden="true">·</span>
              <span>{trace.controllerName}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular text-[#64748B]">{trace.id}</span>
            </div>
            <h2 className="mt-1 text-base font-semibold text-[#F1F5F9] truncate">
              {trace.marketQuestion}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="p-2 text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#141920] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto divide-y divide-[#1E2530]">
          {/* Section 1: Decision Narrative */}
          <section className="px-5 py-4">
            <h3 className="text-xs font-medium text-[#94A3B8] mb-2">
              Execution Reasoning
            </h3>
            <p className="text-sm text-[#F1F5F9] leading-relaxed">{trace.summary}</p>
            {trace.exitSummary && (
              <p className="mt-2.5 pt-2.5 border-t border-[#1E2530] text-xs text-[#94A3B8] tabular">
                Exit outcome: <span className="text-[#F1F5F9]">{trace.exitSummary}</span>
              </p>
            )}
          </section>

          {/* Section 2: Model Probability vs Market Odds */}
          <section className="px-5 py-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-medium text-[#94A3B8]">
                Probability vs. Implied Odds Edge
              </h3>
              <span
                className={`text-xs font-medium tabular ${
                  trace.inputs.netEdgePct > 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                }`}
              >
                Net Edge {trace.inputs.netEdgePct >= 0 ? '+' : ''}
                {(trace.inputs.netEdgePct * 100).toFixed(2)}%
              </span>
            </div>

            <div className="space-y-2">
              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-[#94A3B8]">Fair Model Probability</span>
                  <span className="tabular text-[#10B981]">{modelPct.toFixed(1)}%</span>
                </div>
                <div className="h-1.5 bg-[#090B0E] overflow-hidden">
                  <div className="h-full bg-[#10B981]" style={{ width: `${modelPct}%` }} />
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-[#94A3B8]">Polymarket CLOB Implied Odds</span>
                  <span className="tabular text-[#22D3EE]">{marketPct.toFixed(1)}%</span>
                </div>
                <div className="h-1.5 bg-[#090B0E] overflow-hidden">
                  <div className="h-full bg-[#22D3EE]" style={{ width: `${marketPct}%` }} />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-x-6 gap-y-2 pt-2 text-xs">
              <div className="flex justify-between border-b border-[#1E2530]/60 pb-1">
                <span className="text-[#64748B]">Raw Edge</span>
                <span className="tabular text-[#F1F5F9]">
                  {(trace.inputs.rawEdgePct * 100).toFixed(2)}%
                </span>
              </div>
              <div className="flex justify-between border-b border-[#1E2530]/60 pb-1">
                <span className="text-[#64748B]">CLOB Spread</span>
                <span className="tabular text-[#F1F5F9]">{trace.inputs.spreadBps} bps</span>
              </div>
              <div className="flex justify-between border-b border-[#1E2530]/60 pb-1">
                <span className="text-[#64748B]">BTC Consensus</span>
                <span className="tabular text-[#F1F5F9]">
                  ${trace.inputs.btcSpot.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between border-b border-[#1E2530]/60 pb-1">
                <span className="text-[#64748B]">Spot Velocity</span>
                <span className="tabular text-[#F1F5F9]">
                  {trace.inputs.velocityPerSec >= 0 ? '+' : ''}$
                  {trace.inputs.velocityPerSec.toFixed(1)}/s
                </span>
              </div>
              <div className="flex justify-between border-b border-[#1E2530]/60 pb-1">
                <span className="text-[#64748B]">Order Flow Imbalance</span>
                <span className="tabular text-[#F1F5F9]">
                  {trace.inputs.ofiScore >= 0 ? '+' : ''}
                  {(trace.inputs.ofiScore * 100).toFixed(0)}%
                </span>
              </div>
              <div className="flex justify-between border-b border-[#1E2530]/60 pb-1">
                <span className="text-[#64748B]">VPIN Toxicity</span>
                <span className="tabular text-[#F1F5F9]">
                  {(trace.inputs.toxicityScore * 100).toFixed(0)}%
                </span>
              </div>
            </div>
          </section>

          {/* Section 3: Adaptive Kelly Sizing & TripleBarrier */}
          <section className="px-5 py-4">
            <h3 className="text-xs font-medium text-[#94A3B8] mb-3">
              Quarter-Kelly Position Sizing
            </h3>
            <div className="grid grid-cols-3 border border-[#1E2530] divide-x divide-[#1E2530] bg-[#090B0E]">
              <div className="p-3">
                <div className="text-[11px] text-[#64748B]">Kelly Fraction</div>
                <div className="mt-1 text-sm font-medium tabular text-[#F1F5F9]">
                  {(trace.sizing.kellyFraction * 100).toFixed(2)}%
                </div>
              </div>
              <div className="p-3">
                <div className="text-[11px] text-[#64748B]">Requested</div>
                <div className="mt-1 text-sm font-medium tabular text-[#94A3B8]">
                  ${trace.sizing.requestedUsd}
                </div>
              </div>
              <div className="p-3">
                <div className="text-[11px] text-[#64748B]">Approved Size</div>
                <div className="mt-1 text-sm font-medium tabular text-[#22D3EE]">
                  ${trace.sizing.approvedUsd}
                </div>
              </div>
            </div>

            {executor && (
              <div className="mt-4 pt-3 border-t border-[#1E2530]">
                <div className="flex items-center justify-between text-xs mb-2">
                  <span className="text-[#94A3B8]">Hummingbot TripleBarrier Bounds</span>
                  <span className="tabular text-[#F1F5F9]">{executor.status}</span>
                </div>
                <div className="grid grid-cols-4 gap-2 text-xs tabular">
                  <div className="bg-[#090B0E] border border-[#1E2530] p-2">
                    <div className="text-[10px] text-[#64748B]">Take Profit</div>
                    <div className="text-[#10B981] mt-0.5">
                      +{(executor.tripleBarrier.takeProfitPct * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div className="bg-[#090B0E] border border-[#1E2530] p-2">
                    <div className="text-[10px] text-[#64748B]">Stop Loss</div>
                    <div className="text-[#EF4444] mt-0.5">
                      -{(executor.tripleBarrier.stopLossPct * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div className="bg-[#090B0E] border border-[#1E2530] p-2">
                    <div className="text-[10px] text-[#64748B]">Trail Delta</div>
                    <div className="text-[#22D3EE] mt-0.5">
                      {(executor.tripleBarrier.trailingDeltaPct * 100).toFixed(1)}%
                    </div>
                  </div>
                  <div className="bg-[#090B0E] border border-[#1E2530] p-2">
                    <div className="text-[10px] text-[#64748B]">Time Limit</div>
                    <div className="text-[#F59E0B] mt-0.5">
                      {executor.tripleBarrier.timeLimitSec}s
                    </div>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* Section 4: Freqtrade Risk Gate Audit */}
          <section className="px-5 py-4">
            <h3 className="text-xs font-medium text-[#94A3B8] mb-3">
              Pre-Trade Risk Gate Verification
            </h3>
            <div className="divide-y divide-[#1E2530] border border-[#1E2530] bg-[#090B0E]">
              {trace.gates.map((g, i) => (
                <div key={i} className="px-3 py-2.5 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[#F1F5F9]">{g.gateName}</div>
                    <div className="text-[11px] text-[#64748B] mt-0.5">{g.detail}</div>
                  </div>
                  <span
                    className={`text-[11px] font-medium tabular shrink-0 ${
                      g.passed ? 'text-[#10B981]' : 'text-[#EF4444]'
                    }`}
                  >
                    {g.passed ? 'PASS' : 'FAIL'}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>

        {/* Footer Action */}
        <div className="px-5 py-3 border-t border-[#1E2530] bg-[#090B0E] flex items-center justify-between">
          <span className="text-[11px] text-[#64748B] tabular">
            {new Date(trace.timestamp).toLocaleTimeString([], { hour12: false })}
          </span>
          <div className="flex items-center gap-2">
            {executor && executor.status !== 'CLOSED' && onForceExit && (
              <button
                type="button"
                onClick={() => {
                  onForceExit(executor.id);
                  onClose();
                }}
                className="px-3 py-1.5 text-xs font-medium text-[#EF4444] border border-[#EF4444]/40 hover:bg-[#EF4444]/10 transition-colors whitespace-nowrap"
              >
                Force Exit Position
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 text-xs font-medium text-[#F1F5F9] bg-[#141920] border border-[#2A3441] hover:bg-[#1E2530] transition-colors whitespace-nowrap"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
