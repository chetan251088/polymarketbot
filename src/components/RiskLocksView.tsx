import { useEffect, useState } from 'react';
import { Unlock, Check } from 'lucide-react';
import type { EngineSnapshot, ProtectionRulesConfig } from '../shared/types.ts';

interface RiskLocksViewProps {
  snapshot: EngineSnapshot;
  onUpdateProtections: (patch: Partial<ProtectionRulesConfig>) => Promise<void>;
  onUnlock: (target: string) => Promise<void>;
}

export function RiskLocksView({
  snapshot,
  onUpdateProtections,
  onUnlock,
}: RiskLocksViewProps) {
  const [draft, setDraft] = useState<ProtectionRulesConfig>(() =>
    structuredClone(snapshot.protections),
  );
  const [saved, setSaved] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  const handleSave = async () => {
    await onUpdateProtections(draft);
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1800);
  };

  return (
    <div className="divide-y divide-[#1E2530]">
      <section className="px-5 py-4 bg-[#0F1318] flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-base font-semibold text-[#F1F5F9]">
            Freqtrade Protections &amp; Active Risk Locks
          </h1>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Automated circuit breakers protecting capital against stop-loss cascades, portfolio drawdowns, whipsaw re-entries, and toxic CLOB flow.
          </p>
        </div>

        <div className="flex items-center gap-3">
          {saved && (
            <span className="inline-flex items-center gap-1 text-xs text-[#10B981]">
              <Check className="w-3.5 h-3.5" />
              Protections updated
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleSave()}
            className="px-4 py-2 text-xs font-medium bg-[#22D3EE] text-[#090B0E] hover:bg-[#38BDF8] transition-colors whitespace-nowrap"
          >
            Save Protection Rules
          </button>
        </div>
      </section>

      {/* Active Locks Table */}
      <section className="bg-[#090B0E]">
        <div className="px-5 py-3 border-b border-[#1E2530] bg-[#0F1318] flex items-center justify-between">
          <h2 className="text-xs font-medium text-[#F1F5F9]">
            Active Protection Locks ({snapshot.locks.length})
          </h2>
          {snapshot.locks.length > 0 && (
            <button
              type="button"
              onClick={() => void onUnlock('*')}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs text-[#F59E0B] border border-[#F59E0B]/40 hover:bg-[#F59E0B]/10 transition-colors whitespace-nowrap"
            >
              <Unlock className="w-3 h-3" />
              Unlock All (*)
            </button>
          )}
        </div>

        {snapshot.locks.length === 0 ? (
          <div className="px-5 py-8 text-xs text-[#64748B]">
            No active global or per-market locks. CooldownPeriod and StoplossGuard locks appear here automatically when triggered and can also be inspected via Telegram <span className="tabular text-[#94A3B8]">/locks</span>.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#1E2530] text-[#64748B] text-left">
                  <th className="py-2 px-5 font-medium">Protection Rule</th>
                  <th className="py-2 px-3 font-medium">Scope</th>
                  <th className="py-2 px-3 font-medium">Reason</th>
                  <th className="py-2 px-3 font-medium text-right">Expires In</th>
                  <th className="py-2 px-5 font-medium text-right">Override</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2530]">
                {snapshot.locks.map((lock) => {
                  const rem = Math.max(0, Math.ceil((lock.expiresAt - now) / 1000));
                  return (
                    <tr key={lock.id} className="hover:bg-[#0F1318]/60">
                      <td className="py-2.5 px-5 font-medium text-[#F59E0B]">{lock.rule}</td>
                      <td className="py-2.5 px-3 text-[#F1F5F9]">{lock.scopeLabel}</td>
                      <td className="py-2.5 px-3 text-[#94A3B8]">{lock.reason}</td>
                      <td className="py-2.5 px-3 text-right tabular text-[#F1F5F9]">{rem}s</td>
                      <td className="py-2.5 px-5 text-right">
                        <button
                          type="button"
                          onClick={() => void onUnlock(lock.id)}
                          className="px-2.5 py-1 text-[11px] text-[#22D3EE] border border-[#22D3EE]/40 hover:bg-[#22D3EE]/10 transition-colors"
                        >
                          Unlock
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Composable Protection Rule Grid */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[#1E2530] bg-[#090B0E]">
        {/* StoplossGuard */}
        <div className="p-5 space-y-3 border-b border-[#1E2530]">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-[#F1F5F9]">StoplossGuard</h3>
              <p className="text-[11px] text-[#64748B]">Locks trading after repeated stop-loss hits</p>
            </div>
            <button
              type="button"
              onClick={() =>
                setDraft((d) => ({
                  ...d,
                  stoplossGuard: { ...d.stoplossGuard, enabled: !d.stoplossGuard.enabled },
                }))
              }
              className={`px-2.5 py-1 text-xs font-medium border ${
                draft.stoplossGuard.enabled
                  ? 'border-[#10B981]/50 text-[#10B981] bg-[#10B981]/10'
                  : 'border-[#2A3441] text-[#64748B]'
              }`}
            >
              {draft.stoplossGuard.enabled ? 'Enabled' : 'Off'}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs">
            <label>
              <span className="text-[#64748B] block mb-1">SL Trade Limit</span>
              <input
                type="number"
                min="1"
                max="20"
                value={draft.stoplossGuard.tradeLimit}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    stoplossGuard: { ...d.stoplossGuard, tradeLimit: Number(e.target.value) || 1 },
                  }))
                }
                className="w-full px-2.5 py-1.5 bg-[#0F1318] border border-[#1E2530] tabular text-[#F1F5F9]"
              />
            </label>
            <label>
              <span className="text-[#64748B] block mb-1">Lookback (sec)</span>
              <input
                type="number"
                min="60"
                max="7200"
                value={draft.stoplossGuard.lookbackSec}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    stoplossGuard: { ...d.stoplossGuard, lookbackSec: Number(e.target.value) || 60 },
                  }))
                }
                className="w-full px-2.5 py-1.5 bg-[#0F1318] border border-[#1E2530] tabular text-[#F1F5F9]"
              />
            </label>
            <label>
              <span className="text-[#64748B] block mb-1">Lock Duration (sec)</span>
              <input
                type="number"
                min="15"
                max="3600"
                value={draft.stoplossGuard.stopDurationSec}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    stoplossGuard: {
                      ...d.stoplossGuard,
                      stopDurationSec: Number(e.target.value) || 30,
                    },
                  }))
                }
                className="w-full px-2.5 py-1.5 bg-[#0F1318] border border-[#1E2530] tabular text-[#F1F5F9]"
              />
            </label>
            <label className="flex items-end pb-1.5 gap-2 text-[#94A3B8]">
              <input
                type="checkbox"
                checked={draft.stoplossGuard.onlyPerMarket}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    stoplossGuard: { ...d.stoplossGuard, onlyPerMarket: e.target.checked },
                  }))
                }
              />
              Per-market scope
            </label>
          </div>
        </div>

        {/* MaxDrawdown + CooldownPeriod */}
        <div className="p-5 space-y-4 border-b border-[#1E2530]">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-[#F1F5F9]">MaxDrawdown Guard</h3>
                <p className="text-[11px] text-[#64748B]">Freezes all entries on peak-to-trough drop</p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setDraft((d) => ({
                    ...d,
                    maxDrawdown: { ...d.maxDrawdown, enabled: !d.maxDrawdown.enabled },
                  }))
                }
                className={`px-2.5 py-1 text-xs font-medium border ${
                  draft.maxDrawdown.enabled
                    ? 'border-[#10B981]/50 text-[#10B981] bg-[#10B981]/10'
                    : 'border-[#2A3441] text-[#64748B]'
                }`}
              >
                {draft.maxDrawdown.enabled ? 'Enabled' : 'Off'}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label>
                <span className="text-[#64748B] block mb-1">Max Drawdown (%)</span>
                <input
                  type="number"
                  step="0.5"
                  min="0.5"
                  max="50"
                  value={draft.maxDrawdown.maxDrawdownPct}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      maxDrawdown: {
                        ...d.maxDrawdown,
                        maxDrawdownPct: Number(e.target.value) || 1,
                      },
                    }))
                  }
                  className="w-full px-2.5 py-1.5 bg-[#0F1318] border border-[#1E2530] tabular text-[#F1F5F9]"
                />
              </label>
              <label>
                <span className="text-[#64748B] block mb-1">Cooldown After Exit (sec)</span>
                <input
                  type="number"
                  min="0"
                  max="600"
                  value={draft.cooldownPeriod.cooldownSec}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      cooldownPeriod: {
                        ...d.cooldownPeriod,
                        cooldownSec: Number(e.target.value) || 0,
                      },
                    }))
                  }
                  className="w-full px-2.5 py-1.5 bg-[#0F1318] border border-[#1E2530] tabular text-[#F1F5F9]"
                />
              </label>
            </div>
          </div>

          <div className="pt-3 border-t border-[#1E2530] flex items-center justify-between text-xs">
            <span className="text-[#94A3B8]">Per-Market CooldownPeriod</span>
            <button
              type="button"
              onClick={() =>
                setDraft((d) => ({
                  ...d,
                  cooldownPeriod: { ...d.cooldownPeriod, enabled: !d.cooldownPeriod.enabled },
                }))
              }
              className={`px-2.5 py-1 text-xs font-medium border ${
                draft.cooldownPeriod.enabled
                  ? 'border-[#10B981]/50 text-[#10B981] bg-[#10B981]/10'
                  : 'border-[#2A3441] text-[#64748B]'
              }`}
            >
              {draft.cooldownPeriod.enabled ? 'Enabled' : 'Off'}
            </button>
          </div>
        </div>

        {/* ExposureCap & VPIN Toxicity Shield */}
        <div className="p-5 space-y-3 border-b border-[#1E2530]">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-[#F1F5F9]">Exposure &amp; Toxicity Shield</h3>
              <p className="text-[11px] text-[#64748B]">Hard notional caps + adverse selection guard</p>
            </div>
            <button
              type="button"
              onClick={() =>
                setDraft((d) => ({
                  ...d,
                  toxicityShield: { ...d.toxicityShield, enabled: !d.toxicityShield.enabled },
                }))
              }
              className={`px-2.5 py-1 text-xs font-medium border ${
                draft.toxicityShield.enabled
                  ? 'border-[#10B981]/50 text-[#10B981] bg-[#10B981]/10'
                  : 'border-[#2A3441] text-[#64748B]'
              }`}
            >
              {draft.toxicityShield.enabled ? 'Shield On' : 'Shield Off'}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <label>
              <span className="text-[#64748B] block mb-1">Max Exposure ($)</span>
              <input
                type="number"
                step="100"
                min="100"
                max="50000"
                value={draft.exposureCap.maxTotalExposureUsd}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    exposureCap: {
                      ...d.exposureCap,
                      maxTotalExposureUsd: Number(e.target.value) || 500,
                    },
                  }))
                }
                className="w-full px-2.5 py-1.5 bg-[#0F1318] border border-[#1E2530] tabular text-[#F1F5F9]"
              />
            </label>
            <label>
              <span className="text-[#64748B] block mb-1">Max Open Slots</span>
              <input
                type="number"
                min="1"
                max="25"
                value={draft.exposureCap.maxConcurrentPositions}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    exposureCap: {
                      ...d.exposureCap,
                      maxConcurrentPositions: Number(e.target.value) || 1,
                    },
                  }))
                }
                className="w-full px-2.5 py-1.5 bg-[#0F1318] border border-[#1E2530] tabular text-[#F1F5F9]"
              />
            </label>
            <label>
              <span className="text-[#64748B] block mb-1">Max Toxicity (0-1)</span>
              <input
                type="number"
                step="0.05"
                min="0.2"
                max="0.99"
                value={draft.toxicityShield.maxToxicityScore}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    toxicityShield: {
                      ...d.toxicityShield,
                      maxToxicityScore: Number(e.target.value) || 0.75,
                    },
                  }))
                }
                className="w-full px-2.5 py-1.5 bg-[#0F1318] border border-[#1E2530] tabular text-[#F1F5F9]"
              />
            </label>
            <label>
              <span className="text-[#64748B] block mb-1">Max Feed Δ (bps)</span>
              <input
                type="number"
                min="2"
                max="200"
                value={draft.toxicityShield.maxFeedDivergenceBps}
                onChange={(e) =>
                  setDraft((d) => ({
                    ...d,
                    toxicityShield: {
                      ...d.toxicityShield,
                      maxFeedDivergenceBps: Number(e.target.value) || 15,
                    },
                  }))
                }
                className="w-full px-2.5 py-1.5 bg-[#0F1318] border border-[#1E2530] tabular text-[#F1F5F9]"
              />
            </label>
          </div>
        </div>
      </section>
    </div>
  );
}
