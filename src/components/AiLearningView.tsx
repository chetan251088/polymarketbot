import { useState } from 'react';
import {
  Brain,
  Check,
  Cpu,
  Database,
  Layers,
  Play,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Trophy,
  X,
} from 'lucide-react';
import type {
  AiProviderId,
  EngineSnapshot,
  StrategyReworkPatch,
  TradeJournalEntry,
} from '../shared/types.ts';

interface AiLearningViewProps {
  snapshot: EngineSnapshot;
  onUpdateConfig: (patch: {
    provider?: AiProviderId;
    openRouterModel?: string;
    autoLearnEveryNTrades?: number;
    autoApplyGuardrails?: boolean;
    autoApplyReworks?: boolean;
    ensembleCriticEnabled?: boolean;
    criticModel?: string;
    autoPromoteTournamentWinners?: boolean;
    tournamentMinShadowTrades?: number;
  }) => Promise<unknown>;
  onRunCycle: () => Promise<unknown>;
  onPromoteCluster: (clusterId: string) => Promise<unknown>;
  onToggleGuardrail: (id: string, enabled: boolean) => Promise<unknown>;
  onDeleteGuardrail: (id: string) => Promise<unknown>;
  onActProposal: (id: string, action: 'apply' | 'rollback' | 'dismiss') => Promise<unknown>;
  onUpdateDynamicStrategy: (
    id: string,
    patch: { enabled?: boolean; shadowOnly?: boolean },
  ) => Promise<unknown>;
  onDeleteDynamicStrategy: (id: string) => Promise<unknown>;
  onSaveJournalNote: (journalId: string, note: string) => Promise<unknown>;
  onFlushPersistence: () => Promise<unknown>;
}

function fmtUsd(v: number | null | undefined): string {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 0;
  return `${n >= 0 ? '+' : '-'}$${Math.abs(n).toFixed(2)}`;
}

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatPatchSummary(patch: StrategyReworkPatch): string[] {
  const rows: string[] = [];
  if (typeof patch.minEdgePct === 'number') {
    rows.push(`Min Edge -> ${(patch.minEdgePct * 100).toFixed(2)}%`);
  }
  if (typeof patch.cooldownSec === 'number') {
    rows.push(`Cooldown -> ${patch.cooldownSec}s`);
  }
  if (typeof patch.maxSpreadBps === 'number') {
    rows.push(`Max Spread -> ${patch.maxSpreadBps} bps`);
  }
  if (typeof patch.kellyMultiplier === 'number') {
    rows.push(`Kelly -> ${(patch.kellyMultiplier * 100).toFixed(0)}%`);
  }
  if (typeof patch.maxAllocationUsd === 'number') {
    rows.push(`Max Alloc -> $${patch.maxAllocationUsd}`);
  }
  if (patch.tripleBarrier) {
    const tb = patch.tripleBarrier;
    if (typeof tb.takeProfitPct === 'number') rows.push(`TP -> +${(tb.takeProfitPct * 100).toFixed(1)}%`);
    if (typeof tb.stopLossPct === 'number') rows.push(`SL -> -${(tb.stopLossPct * 100).toFixed(1)}%`);
    if (typeof tb.trailingActivationPct === 'number') {
      rows.push(`Trail Act -> +${(tb.trailingActivationPct * 100).toFixed(1)}%`);
    }
    if (typeof tb.trailingDeltaPct === 'number') {
      rows.push(`Trail Delta -> ${(tb.trailingDeltaPct * 100).toFixed(1)}%`);
    }
    if (typeof tb.timeLimitSec === 'number') rows.push(`Time Limit -> ${tb.timeLimitSec}s`);
  }
  return rows;
}

export function AiLearningView({
  snapshot,
  onUpdateConfig,
  onRunCycle,
  onPromoteCluster,
  onToggleGuardrail,
  onDeleteGuardrail,
  onActProposal,
  onUpdateDynamicStrategy,
  onDeleteDynamicStrategy,
  onSaveJournalNote,
  onFlushPersistence,
}: AiLearningViewProps) {
  const { learning, engine } = snapshot;
  const [customModel, setCustomModel] = useState(learning.config.openRouterModel);
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [savingDisk, setSavingDisk] = useState(false);
  const [journalFilter, setJournalFilter] = useState<'all' | 'losses' | 'wins'>('all');
  const [selectedReportIdx, setSelectedReportIdx] = useState(0);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const activeGuardrails = learning.guardrails.filter((g) => g.enabled);
  const totalBlockedByAi = learning.guardrails.reduce((s, g) => s + g.hitsBlocked, 0);
  const pendingProposals = learning.proposals.filter((p) => p.status === 'PENDING').length;
  const appliedProposals = learning.proposals.filter((p) => p.status === 'APPLIED').length;
  const liveAiStrats = learning.dynamicStrategies.filter((s) => s.enabled && !s.shadowOnly).length;
  const shadowAiStrats = learning.dynamicStrategies.filter((s) => s.enabled && s.shadowOnly).length;
  const totalLosses = learning.journal.filter((j) => j.pnlUsd < 0).length;

  const displayedReport = learning.reports[selectedReportIdx] ?? learning.reports[0] ?? null;

  const filteredJournal: TradeJournalEntry[] = learning.journal.filter((j) => {
    if (journalFilter === 'losses') return j.pnlUsd < 0;
    if (journalFilter === 'wins') return j.pnlUsd >= 0;
    return true;
  });

  const handleRunCycle = async () => {
    setActionError(null);
    setSubmitting(true);
    try {
      await onRunCycle();
      setSelectedReportIdx(0);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'AI learning cycle failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleApplyCustomModel = async () => {
    setActionError(null);
    try {
      await onUpdateConfig({ openRouterModel: customModel.trim() });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Invalid OpenRouter model slug');
    }
  };

  const handleSaveNote = async (journalId: string) => {
    try {
      await onSaveJournalNote(journalId, noteDraft);
      setEditingNoteId(null);
      setNoteDraft('');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to save operator note');
    }
  };

  const providerReady =
    learning.config.provider === 'openrouter'
      ? learning.status.openRouterConfigured
      : learning.status.geminiConfigured;

  return (
    <div className="divide-y divide-[#1E2530]">
      {/* Control Header + 3-Plane HFT Isolation Guarantee */}
      <section className="bg-[#0F1318] px-5 py-4 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Brain className="w-4 h-4 text-[#22D3EE]" />
              <h1 className="font-display text-sm font-semibold tracking-tight text-[#F1F5F9]">
                AI Self-Learning & Mistake-Memory Quant Lab
              </h1>
              <span className="px-2 py-0.5 text-[10px] font-mono uppercase tracking-wider border border-[#10B981]/40 bg-[#10B981]/10 text-[#10B981]">
                0µs Hot-Loop Blocking
              </span>
            </div>
            <p className="text-xs text-[#94A3B8] max-w-3xl">
              Strict 3-Plane Architecture: AI models run asynchronously on the Cold Plane over completed
              trade journals, decision traces, and loss clusters, then compile zero-eval atomic numeric
              guardrails, bounded strategy reworks (with 1-click rollback), and shadow-tested new
              strategies without ever slowing the sub-millisecond HFT execution loop.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={savingDisk}
              onClick={() => {
                setSavingDisk(true);
                void onFlushPersistence().finally(() => setSavingDisk(false));
              }}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-mono border border-[#1E2530] bg-[#090B0E] text-[#94A3B8] hover:text-[#F1F5F9] hover:border-[#22D3EE] transition-colors"
              title={`Durable atomic persistence: ${learning.persistence.filePath}`}
            >
              <Save className="w-3.5 h-3.5 text-[#10B981]" />
              {savingDisk ? 'Flushing...' : `Save Disk (${learning.persistence.saveCount})`}
            </button>
            <button
              type="button"
              disabled={learning.status.running || submitting}
              onClick={() => void handleRunCycle()}
              className="flex items-center gap-2 px-4 py-2 text-xs font-medium border border-[#22D3EE] bg-[#22D3EE]/15 text-[#22D3EE] hover:bg-[#22D3EE]/25 disabled:opacity-50 transition-colors"
            >
              <Play className="w-3.5 h-3.5" />
              {learning.status.stage === 'critiquing'
                ? 'Stage-2 Risk Critic Auditing...'
                : learning.status.running || submitting
                  ? 'Stage-1 Proposing on Cold Plane...'
                  : 'Run AI Post-Mortem & Evolve'}
            </button>
          </div>
        </div>

        {/* Provider & OpenRouter Model Control Bar */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-px bg-[#1E2530] border border-[#1E2530]">
          {/* Provider Toggle */}
          <div className="lg:col-span-3 bg-[#090B0E] p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#64748B]">
              <span>AI Provider</span>
              <span
                className={`font-mono ${
                  providerReady ? 'text-[#10B981]' : 'text-[#F59E0B]'
                }`}
              >
                {providerReady ? 'KEY READY' : 'SECRET MISSING'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => void onUpdateConfig({ provider: 'openrouter' })}
                className={`px-2.5 py-1.5 text-xs font-medium border transition-colors ${
                  learning.config.provider === 'openrouter'
                    ? 'border-[#22D3EE] bg-[#22D3EE]/15 text-[#F1F5F9]'
                    : 'border-[#1E2530] bg-[#0F1318] text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                OpenRouter
              </button>
              <button
                type="button"
                onClick={() => void onUpdateConfig({ provider: 'gemini' })}
                className={`px-2.5 py-1.5 text-xs font-medium border transition-colors ${
                  learning.config.provider === 'gemini'
                    ? 'border-[#22D3EE] bg-[#22D3EE]/15 text-[#F1F5F9]'
                    : 'border-[#1E2530] bg-[#0F1318] text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                Gemini Direct
              </button>
            </div>
            <p className="text-[11px] text-[#64748B]">
              {learning.config.provider === 'openrouter'
                ? learning.status.openRouterConfigured
                  ? 'OPENROUTER_API_KEY loaded from server Secrets.'
                  : 'Add OPENROUTER_API_KEY in Settings -> Secrets to run OpenRouter models.'
                : learning.status.geminiConfigured
                  ? `GEMINI_API_KEY ready (${learning.config.geminiModel}).`
                  : 'Add GEMINI_API_KEY in Settings -> Secrets.'}
            </p>
          </div>

          {/* Model Picker (Curated OpenRouter Catalog + Custom Slug) */}
          <div className="lg:col-span-5 bg-[#090B0E] p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#64748B]">
              <span>
                {learning.config.provider === 'openrouter'
                  ? 'OpenRouter Model (Curated or Custom Slug)'
                  : 'Direct Gemini Model'}
              </span>
              <span className="font-mono text-[#22D3EE]">
                {learning.config.provider === 'openrouter'
                  ? learning.config.openRouterModel
                  : learning.config.geminiModel}
              </span>
            </div>

            {learning.config.provider === 'openrouter' ? (
              <div className="space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  <select
                    aria-label="Select OpenRouter model"
                    value={
                      learning.availableOpenRouterModels.some(
                        (m) => m.id === learning.config.openRouterModel,
                      )
                        ? learning.config.openRouterModel
                        : '__custom__'
                    }
                    onChange={(e) => {
                      if (e.target.value !== '__custom__') {
                        setCustomModel(e.target.value);
                        void onUpdateConfig({ openRouterModel: e.target.value });
                      }
                    }}
                    className="bg-[#0F1318] border border-[#1E2530] px-2.5 py-1.5 text-xs text-[#F1F5F9] font-mono focus:outline-none focus:border-[#22D3EE]"
                  >
                    {learning.availableOpenRouterModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} · {m.tier}
                      </option>
                    ))}
                    <option value="__custom__">Custom OpenRouter Slug</option>
                  </select>

                  <div className="flex gap-1">
                    <input
                      type="text"
                      value={customModel}
                      onChange={(e) => setCustomModel(e.target.value)}
                      placeholder="provider/model-name"
                      className="flex-1 min-w-0 bg-[#0F1318] border border-[#1E2530] px-2.5 py-1.5 text-xs font-mono text-[#F1F5F9] focus:outline-none focus:border-[#22D3EE]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleApplyCustomModel()}
                      className="px-2.5 py-1.5 text-xs border border-[#1E2530] bg-[#141920] text-[#F1F5F9] hover:border-[#22D3EE]"
                    >
                      Set
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="px-2.5 py-1.5 border border-[#1E2530] bg-[#0F1318] text-xs font-mono text-[#94A3B8]">
                gemini-4-hydrogen (Server-side @google/genai JSON structured output)
              </div>
            )}
          </div>

          {/* Automation & Safety Governance */}
          <div className="lg:col-span-4 bg-[#090B0E] p-3 space-y-2">
            <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-[#64748B]">
              <span>Cold-Plane Auto-Learn & Promotion</span>
              <span className="font-mono text-[#94A3B8]">
                {learning.status.tradesSinceLastCycle} new trade(s)
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Auto-learn frequency"
                value={learning.config.autoLearnEveryNTrades}
                onChange={(e) =>
                  void onUpdateConfig({ autoLearnEveryNTrades: Number(e.target.value) })
                }
                className="bg-[#0F1318] border border-[#1E2530] px-2 py-1 text-xs font-mono text-[#F1F5F9] focus:outline-none focus:border-[#22D3EE]"
              >
                <option value={0}>Manual Trigger Only</option>
                <option value={5}>Auto-Learn Every 5 Trades</option>
                <option value={10}>Auto-Learn Every 10 Trades</option>
                <option value={20}>Auto-Learn Every 20 Trades</option>
              </select>

              <label className="flex items-center gap-1.5 text-xs text-[#94A3B8] cursor-pointer">
                <input
                  type="checkbox"
                  checked={learning.config.autoApplyGuardrails}
                  onChange={(e) =>
                    void onUpdateConfig({ autoApplyGuardrails: e.target.checked })
                  }
                  className="accent-[#22D3EE]"
                />
                Auto-Arm Guardrails
              </label>

              <label className="flex items-center gap-1.5 text-xs text-[#94A3B8] cursor-pointer">
                <input
                  type="checkbox"
                  checked={learning.config.autoApplyReworks}
                  onChange={(e) =>
                    void onUpdateConfig({ autoApplyReworks: e.target.checked })
                  }
                  className="accent-[#22D3EE]"
                />
                Auto-Apply Reworks
              </label>
            </div>
            <div className="flex items-center gap-3 text-[11px] font-mono text-[#64748B]">
              <span className="flex items-center gap-1">
                <Cpu className="w-3 h-3 text-[#10B981]" />
                Hot Tick: {engine.avgTickToTradeUs}µs
              </span>
              <span>AI Guardrail Eval: {learning.status.guardrailEvalUs}µs</span>
              <span>AI Hot Blocking: {learning.status.hotLoopBlockingUs}µs</span>
            </div>
          </div>
        </div>

        {/* Multi-Model Ensemble Risk Critic + Durable Disk Persistence Bar */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-px bg-[#1E2530] border border-[#1E2530]">
          <div className="lg:col-span-7 bg-[#090B0E] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs font-medium text-[#F1F5F9] cursor-pointer">
                <input
                  type="checkbox"
                  checked={learning.config.ensembleCriticEnabled}
                  onChange={(e) =>
                    void onUpdateConfig({ ensembleCriticEnabled: e.target.checked })
                  }
                  className="accent-[#22D3EE]"
                />
                Stage-2 Multi-Model Risk Critic
              </label>
              <select
                aria-label="Stage-2 Risk Critic model"
                disabled={!learning.config.ensembleCriticEnabled}
                value={learning.config.criticModel}
                onChange={(e) => void onUpdateConfig({ criticModel: e.target.value })}
                className="bg-[#0F1318] border border-[#1E2530] px-2 py-1 text-xs font-mono text-[#22D3EE] focus:outline-none focus:border-[#22D3EE] disabled:opacity-40"
              >
                {learning.availableOpenRouterModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    Critic: {m.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-3 text-[11px] font-mono text-[#94A3B8]">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={learning.config.autoPromoteTournamentWinners}
                  onChange={(e) =>
                    void onUpdateConfig({ autoPromoteTournamentWinners: e.target.checked })
                  }
                  className="accent-[#10B981]"
                />
                Auto-Promote Tournament Winners
              </label>
              <span className="text-[#64748B]">
                (Min {learning.config.tournamentMinShadowTrades} shadow trades)
              </span>
            </div>
          </div>

          <div className="lg:col-span-5 bg-[#090B0E] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
            <span className="flex items-center gap-1.5 text-[#94A3B8]">
              <Database className="w-3.5 h-3.5 text-[#10B981]" />
              <span className="text-[#F1F5F9]">{learning.persistence.filePath}</span>
            </span>
            <span className="text-[#64748B]">
              {learning.persistence.lastSavedAt
                ? `Saved ${fmtTime(learning.persistence.lastSavedAt)}`
                : 'Ready'}{' '}
              · Restored {learning.persistence.restoredJournalCount}J/
              {learning.persistence.restoredGuardrailsCount}G/
              {learning.persistence.restoredStrategiesCount}S
            </span>
          </div>
        </div>

        {/* Real Error Banner (Never Faked) */}
        {(actionError || learning.status.lastError) && (
          <div className="px-3.5 py-2.5 border border-[#EF4444]/40 bg-[#EF4444]/10 text-xs text-[#FCA5A5] flex items-center justify-between gap-3">
            <span>{actionError ?? learning.status.lastError}</span>
            {actionError && (
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="text-[#FCA5A5] hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
      </section>

      {/* 4-Column Institutional Learning KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-[#1E2530] bg-[#0F1318]">
        <div className="p-4">
          <div className="text-[11px] uppercase tracking-wider text-[#64748B]">
            Trades Journaled (Data Points)
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-[#F1F5F9] tabular-nums">
            {learning.journal.length}
          </div>
          <div className="mt-1 text-xs font-mono text-[#94A3B8]">
            {totalLosses} losses · {learning.mistakeClusters.length} failure cluster(s)
          </div>
        </div>

        <div className="p-4">
          <div className="text-[11px] uppercase tracking-wider text-[#64748B]">
            Active Mistake Guardrails
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-[#22D3EE] tabular-nums">
            {activeGuardrails.length}
            <span className="text-xs text-[#64748B] font-normal">
              {' '}
              / {learning.guardrails.length}
            </span>
          </div>
          <div className="mt-1 text-xs font-mono text-[#10B981]">
            {totalBlockedByAi} repeat mistakes vetoed live
          </div>
        </div>

        <div className="p-4">
          <div className="text-[11px] uppercase tracking-wider text-[#64748B]">
            Strategy Rework Proposals
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-[#F1F5F9] tabular-nums">
            {appliedProposals}
            <span className="text-xs text-[#64748B] font-normal"> applied</span>
          </div>
          <div className="mt-1 text-xs font-mono text-[#F59E0B]">
            {pendingProposals} awaiting review · 1-click rollback
          </div>
        </div>

        <div className="p-4">
          <div className="text-[11px] uppercase tracking-wider text-[#64748B]">
            AI-Created Strategies (Zero-Eval)
          </div>
          <div className="mt-1 font-mono text-xl font-semibold text-[#F1F5F9] tabular-nums">
            {learning.dynamicStrategies.length}
          </div>
          <div className="mt-1 text-xs font-mono text-[#94A3B8]">
            {shadowAiStrats} shadow sandbox · {liveAiStrats} promoted live
          </div>
        </div>
      </section>

      {/* Main Split Workspace */}
      <section className="grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-[#1E2530]">
        {/* LEFT COLUMN (7/12): AI Post-Mortem + Strategy Reworks + AI-Created Strategies */}
        <div className="xl:col-span-7 divide-y divide-[#1E2530]">
          {/* 1. Latest AI Post-Mortem & Mistake Patterns */}
          <div className="p-5 bg-[#090B0E] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#22D3EE]" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#F1F5F9]">
                  AI Post-Mortem & Root-Cause Diagnosis
                </h2>
              </div>
              {learning.reports.length > 1 && (
                <select
                  aria-label="Select AI post-mortem report"
                  value={selectedReportIdx}
                  onChange={(e) => setSelectedReportIdx(Number(e.target.value))}
                  className="bg-[#0F1318] border border-[#1E2530] px-2 py-1 text-[11px] font-mono text-[#94A3B8]"
                >
                  {learning.reports.map((r, idx) => (
                    <option key={r.id} value={idx}>
                      {fmtTime(r.timestamp)} · {r.provider.toUpperCase()} ({r.model})
                    </option>
                  ))}
                </select>
              )}
            </div>

            {!displayedReport ? (
              <div className="border border-[#1E2530] bg-[#0F1318] p-4 space-y-2">
                <div className="text-xs font-medium text-[#F1F5F9]">
                  Ready to analyze live Polymarket & Perpetuals telemetry
                </div>
                <p className="text-xs text-[#94A3B8] leading-relaxed">
                  Click <span className="text-[#22D3EE] font-medium">Run AI Post-Mortem & Evolve</span>{' '}
                  above (or send <span className="font-mono text-[#F1F5F9]">/learn run</span> in Telegram)
                  to dispatch an asynchronous Cold-Plane audit via{' '}
                  <span className="font-mono text-[#F1F5F9]">
                    {learning.config.provider === 'openrouter'
                      ? learning.config.openRouterModel
                      : learning.config.geminiModel}
                  </span>
                  . The AI inspects every closed trade, entry microstructure reading, gate rejection, and
                  operator note to synthesize anti-repeat guardrails, parameter reworks, and new
                  shadow-mode strategies.
                </p>
              </div>
            ) : (
              <div className="border border-[#1E2530] bg-[#0F1318] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2530] pb-2.5">
                  <div className="text-sm font-semibold text-[#F1F5F9]">
                    {displayedReport.headline}
                  </div>
                  <div className="text-[11px] font-mono text-[#94A3B8]">
                    {displayedReport.provider.toUpperCase()} · {displayedReport.model} ·{' '}
                    {(displayedReport.latencyMs / 1000).toFixed(1)}s ·{' '}
                    {displayedReport.tradesAnalyzed} trades
                  </div>
                </div>

                <p className="text-xs text-[#CBD5E1] leading-relaxed">
                  {displayedReport.rootCauseAnalysis}
                </p>

                {displayedReport.criticModel && (
                  <div className="border border-[#22D3EE]/30 bg-[#22D3EE]/5 px-3 py-2 text-[11px] font-mono text-[#CBD5E1] flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong className="text-[#22D3EE]">
                        Stage-2 Risk Critic ({displayedReport.criticModel}):
                      </strong>{' '}
                      Adversarial overfitting &amp; win-blocking audit complete.
                    </span>
                    <span className="text-[#F59E0B]">
                      {displayedReport.criticRejectedCount ?? 0} weak rule(s) vetoed
                    </span>
                  </div>
                )}

                {displayedReport.mistakePatterns.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    <div className="text-[11px] uppercase tracking-wider text-[#F59E0B] font-medium">
                      Identified Mistake Patterns to Eliminate
                    </div>
                    <ul className="space-y-1">
                      {displayedReport.mistakePatterns.map((pat, i) => (
                        <li
                          key={i}
                          className="text-xs text-[#94A3B8] flex items-start gap-2 font-mono"
                        >
                          <span className="text-[#EF4444]">›</span>
                          <span>{pat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 2. AI Strategy Rework Proposals (Bounded + 1-Click Rollback) */}
          <div className="p-5 bg-[#090B0E] space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-[#22D3EE]" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#F1F5F9]">
                  Strategy Parameter Reworks ({learning.proposals.length})
                </h2>
              </div>
              <span className="text-[11px] text-[#64748B]">
                Risk-bounded patches · Instant rollback snapshot
              </span>
            </div>

            {learning.proposals.length === 0 ? (
              <div className="border border-[#1E2530] bg-[#0F1318] p-4 text-xs text-[#64748B]">
                No strategy rework proposals yet. Run an AI learning cycle to optimize TripleBarrier
                exits, edge thresholds, cooldowns, and Kelly multipliers based on realized trade data.
              </div>
            ) : (
              <div className="space-y-2.5">
                {learning.proposals.map((prop) => {
                  const diffs = formatPatchSummary(prop.patch);
                  return (
                    <div
                      key={prop.id}
                      className="border border-[#1E2530] bg-[#0F1318] p-3.5 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-[#F1F5F9]">
                            {prop.strategyName}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-mono uppercase border ${
                              prop.status === 'APPLIED'
                                ? 'border-[#10B981]/50 text-[#10B981] bg-[#10B981]/10'
                                : prop.status === 'ROLLED_BACK'
                                  ? 'border-[#F59E0B]/50 text-[#F59E0B] bg-[#F59E0B]/10'
                                  : prop.status === 'DISMISSED'
                                    ? 'border-[#2A3441] text-[#64748B]'
                                    : 'border-[#22D3EE]/50 text-[#22D3EE] bg-[#22D3EE]/10'
                            }`}
                          >
                            {prop.status}
                          </span>
                          {prop.criticVerdict && (
                            <span
                              title={prop.criticNote ?? ''}
                              className={`px-1.5 py-0.5 text-[10px] font-mono uppercase border ${
                                prop.criticVerdict === 'APPROVED'
                                  ? 'border-[#10B981]/40 text-[#10B981]'
                                  : 'border-[#F59E0B]/40 text-[#F59E0B]'
                              }`}
                            >
                              CRITIC {prop.criticVerdict}
                              {typeof prop.criticScore === 'number' ? ` ${prop.criticScore}` : ''}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-[#94A3B8]">
                          Evidence: {prop.evidenceCount} trade(s) · Est Replay:{' '}
                          <span className="text-[#10B981]">
                            {fmtUsd(prop.estimatedPnlDeltaUsd)}
                          </span>
                        </div>
                      </div>

                      <p className="text-xs text-[#94A3B8]">{prop.rationale}</p>
                      {prop.criticNote && (
                        <p className="text-[11px] font-mono text-[#22D3EE]">
                          Critic Audit: {prop.criticNote}
                        </p>
                      )}

                      <div className="flex flex-wrap gap-1.5">
                        {diffs.map((d, i) => (
                          <span
                            key={i}
                            className="px-2 py-0.5 text-[11px] font-mono border border-[#1E2530] bg-[#090B0E] text-[#22D3EE]"
                          >
                            {d}
                          </span>
                        ))}
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        {prop.status === 'PENDING' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void onActProposal(prop.id, 'apply')}
                              className="flex items-center gap-1 px-2.5 py-1 text-xs border border-[#10B981]/60 bg-[#10B981]/10 text-[#10B981] hover:bg-[#10B981]/20"
                            >
                              <Check className="w-3 h-3" />
                              Apply to Hot Engine
                            </button>
                            <button
                              type="button"
                              onClick={() => void onActProposal(prop.id, 'dismiss')}
                              className="px-2.5 py-1 text-xs border border-[#1E2530] text-[#94A3B8] hover:text-[#F1F5F9]"
                            >
                              Dismiss
                            </button>
                          </>
                        )}
                        {prop.status === 'APPLIED' && prop.previousConfig && (
                          <button
                            type="button"
                            onClick={() => void onActProposal(prop.id, 'rollback')}
                            className="flex items-center gap-1 px-2.5 py-1 text-xs border border-[#F59E0B]/60 bg-[#F59E0B]/10 text-[#F59E0B] hover:bg-[#F59E0B]/20"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Rollback Previous Config
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3. Walk-Forward Shadow Tournament (AI-Created Declarative Strategies) */}
          <div className="p-5 bg-[#090B0E] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Trophy className="w-4 h-4 text-[#22D3EE]" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#F1F5F9]">
                  Walk-Forward Shadow Tournament ({learning.dynamicStrategies.length})
                </h2>
              </div>
              <span className="text-[11px] text-[#64748B]">
                Zero eval() · Live Sharpe &amp; Drawdown scoring · Auto-graduates winners
              </span>
            </div>

            {learning.dynamicStrategies.length === 0 ? (
              <div className="border border-[#1E2530] bg-[#0F1318] p-4 text-xs text-[#64748B]">
                No AI-created tournament contenders yet. Every learning cycle synthesizes pure-numeric
                factor strategies (&lt;10µs hot-loop eval) that compete in the Walk-Forward Shadow
                Tournament and auto-promote once they beat Sharpe &ge; 1.1 &amp; WR &ge; 55%.
              </div>
            ) : (
              <div className="space-y-2.5">
                {learning.dynamicStrategies.map((st) => {
                  const shadowTotal = st.stats.shadowWins + st.stats.shadowLosses;
                  const shadowWr =
                    shadowTotal > 0 ? ((st.stats.shadowWins / shadowTotal) * 100).toFixed(0) : '—';
                  const statusTone =
                    st.tournamentStatus === 'PROMOTED_LIVE'
                      ? 'border-[#10B981]/50 text-[#10B981] bg-[#10B981]/10'
                      : st.tournamentStatus === 'READY_TO_PROMOTE'
                        ? 'border-[#22D3EE]/60 text-[#22D3EE] bg-[#22D3EE]/10'
                        : st.tournamentStatus === 'ELIMINATED'
                          ? 'border-[#EF4444]/50 text-[#EF4444] bg-[#EF4444]/10'
                          : 'border-[#F59E0B]/50 text-[#F59E0B] bg-[#F59E0B]/10';
                  return (
                    <div
                      key={st.id}
                      className="border border-[#1E2530] bg-[#0F1318] p-3.5 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold text-[#F1F5F9]">{st.name}</span>
                          <span
                            className={`px-1.5 py-0.5 text-[10px] font-mono uppercase border ${statusTone}`}
                          >
                            {st.tournamentStatus === 'QUALIFYING'
                              ? `QUALIFYING ${shadowTotal}/${learning.config.tournamentMinShadowTrades}`
                              : st.tournamentStatus.replace(/_/g, ' ')}
                          </span>
                          <span className="px-1.5 py-0.5 text-[10px] font-mono border border-[#1E2530] text-[#94A3B8]">
                            {st.sideLogic}
                          </span>
                          {st.criticVerdict && (
                            <span
                              title={st.criticNote ?? ''}
                              className="px-1.5 py-0.5 text-[10px] font-mono border border-[#10B981]/40 text-[#10B981]"
                            >
                              CRITIC {st.criticVerdict}
                              {typeof st.criticScore === 'number' ? ` ${st.criticScore}` : ''}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void onUpdateDynamicStrategy(st.id, { shadowOnly: !st.shadowOnly })
                            }
                            className={`px-2 py-1 text-[11px] border ${
                              st.shadowOnly
                                ? 'border-[#10B981]/60 bg-[#10B981]/10 text-[#10B981] hover:bg-[#10B981]/20'
                                : 'border-[#F59E0B]/60 bg-[#F59E0B]/10 text-[#F59E0B]'
                            }`}
                          >
                            {st.shadowOnly ? 'Promote to Live' : 'Demote to Shadow'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void onUpdateDynamicStrategy(st.id, { enabled: !st.enabled })
                            }
                            className="px-2 py-1 text-[11px] border border-[#1E2530] text-[#94A3B8] hover:text-[#F1F5F9]"
                          >
                            {st.enabled ? 'Pause' : 'Resume'}
                          </button>
                          <button
                            type="button"
                            aria-label="Delete AI strategy"
                            onClick={() => void onDeleteDynamicStrategy(st.id)}
                            className="p-1 border border-[#1E2530] text-[#64748B] hover:text-[#EF4444]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <p className="text-xs text-[#94A3B8]">{st.thesis}</p>

                      {/* Transparent Declarative Factor Rules */}
                      <div className="flex flex-wrap gap-1.5">
                        {st.rules.map((r, idx) => (
                          <span
                            key={idx}
                            className="px-2 py-0.5 text-[11px] font-mono border border-[#1E2530] bg-[#090B0E] text-[#CBD5E1]"
                          >
                            {r.metric} {r.op} {r.threshold}
                          </span>
                        ))}
                        <span className="px-2 py-0.5 text-[11px] font-mono border border-[#1E2530] bg-[#090B0E] text-[#64748B]">
                          TP +{(st.tripleBarrier.takeProfitPct * 100).toFixed(1)}% / SL -
                          {(st.tripleBarrier.stopLossPct * 100).toFixed(1)}%
                        </span>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1.5 border-t border-[#1E2530] text-[11px] font-mono">
                        <div>
                          <span className="text-[#64748B]">Shadow: </span>
                          <span
                            className={
                              st.stats.shadowPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                            }
                          >
                            {fmtUsd(st.stats.shadowPnlUsd)} ({shadowWr}% WR)
                          </span>
                        </div>
                        <div>
                          <span className="text-[#64748B]">Sharpe: </span>
                          <span
                            className={
                              st.stats.shadowSharpe >= 1.1
                                ? 'text-[#10B981]'
                                : st.stats.shadowSharpe < 0
                                  ? 'text-[#EF4444]'
                                  : 'text-[#F1F5F9]'
                            }
                          >
                            {st.stats.shadowSharpe.toFixed(2)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#64748B]">Max DD: </span>
                          <span className="text-[#F59E0B]">
                            -${st.stats.shadowMaxDrawdownUsd.toFixed(2)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#64748B]">Live Paper: </span>
                          <span
                            className={
                              st.stats.livePnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                            }
                          >
                            {fmtUsd(st.stats.livePnlUsd)} ({st.stats.liveTrades}T)
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN (5/12): Active Mistake Guardrails + Loss Clusters + Trade Journal */}
        <div className="xl:col-span-5 divide-y divide-[#1E2530]">
          {/* 1. Active Hot-Loop Mistake Memory Guardrails */}
          <div className="p-5 bg-[#090B0E] space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#10B981]" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#F1F5F9]">
                  Hot-Loop Mistake Guardrails ({activeGuardrails.length} Active)
                </h2>
              </div>
              <span className="text-[11px] font-mono text-[#64748B]">
                Eval {learning.status.guardrailEvalUs}µs
              </span>
            </div>

            {learning.guardrails.length === 0 ? (
              <div className="border border-[#1E2530] bg-[#0F1318] p-3.5 text-xs text-[#64748B]">
                No anti-repeat guardrails armed yet. Promote any loss cluster below or run an AI
                cycle to arm atomic hot-loop veto rules.
              </div>
            ) : (
              <div className="space-y-2">
                {learning.guardrails.map((g) => (
                  <div
                    key={g.id}
                    className="border border-[#1E2530] bg-[#0F1318] p-3 space-y-2"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold text-[#F1F5F9]">{g.name}</span>
                          <span className="px-1.5 py-0.5 text-[10px] font-mono border border-[#1E2530] text-[#94A3B8]">
                            {g.source}
                          </span>
                          {g.criticVerdict && (
                            <span
                              title={g.criticNote ?? ''}
                              className={`px-1.5 py-0.5 text-[10px] font-mono border ${
                                g.criticVerdict === 'APPROVED'
                                  ? 'border-[#10B981]/40 text-[#10B981]'
                                  : 'border-[#F59E0B]/40 text-[#F59E0B]'
                              }`}
                            >
                              CRITIC {g.criticVerdict}
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-[#94A3B8] mt-0.5">{g.description}</p>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void onToggleGuardrail(g.id, !g.enabled)}
                          className={`px-2 py-0.5 text-[11px] font-mono border ${
                            g.enabled
                              ? 'border-[#10B981]/60 bg-[#10B981]/10 text-[#10B981]'
                              : 'border-[#2A3441] text-[#64748B]'
                          }`}
                        >
                          {g.enabled ? 'ARMED' : 'OFF'}
                        </button>
                        <button
                          type="button"
                          aria-label="Delete guardrail"
                          onClick={() => void onDeleteGuardrail(g.id)}
                          className="p-1 border border-[#1E2530] text-[#64748B] hover:text-[#EF4444]"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono pt-1 border-t border-[#1E2530]">
                      <span className="text-[#22D3EE]">
                        VETO IF {g.metric} {g.op} {g.threshold} ({g.strategyScope})
                      </span>
                      <span className="text-[#94A3B8]">
                        Live Blocked: <strong className="text-[#F1F5F9]">{g.hitsBlocked}</strong> ·
                        Replay:{' '}
                        <span
                          className={
                            g.estimatedPnlImpactUsd >= 0 ? 'text-[#10B981]' : 'text-[#F59E0B]'
                          }
                        >
                          {g.replayLossesAvoided}L/{g.replayWinsBlocked}W (
                          {fmtUsd(g.estimatedPnlImpactUsd)})
                        </span>
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 2. Deterministic Quantitative Mistake Clusters */}
          <div className="p-5 bg-[#090B0E] space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-[#F59E0B]" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-[#F1F5F9]">
                  Detected Loss Clusters (Live Quant Telemetry)
                </h2>
              </div>
              <span className="text-[11px] text-[#64748B]">Deterministic · Zero LLM cost</span>
            </div>

            {learning.mistakeClusters.length === 0 ? (
              <div className="border border-[#1E2530] bg-[#0F1318] p-3.5 text-xs text-[#64748B]">
                No losing trade clusters recorded yet in this session. As Polymarket & Perpetual
                trades close, any recurring failure modes automatically cluster here.
              </div>
            ) : (
              <div className="space-y-2">
                {learning.mistakeClusters.map((cl) => (
                  <div
                    key={cl.id}
                    className="border border-[#1E2530] bg-[#0F1318] p-3 flex items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-medium text-[#F1F5F9] truncate">
                          {cl.label}
                        </span>
                        <span className="text-[11px] font-mono text-[#EF4444]">
                          {fmtUsd(cl.totalLossUsd)} ({cl.lossCount}L)
                        </span>
                      </div>
                      <div className="text-[11px] font-mono text-[#64748B]">
                        Regime {cl.dominantRegime} · Avg Tox {cl.avgToxicity.toFixed(2)} · Spread{' '}
                        {cl.avgSpreadBps}bps · Hold {cl.avgHoldSec}s
                      </div>
                      <div className="text-[11px] font-mono text-[#22D3EE]">
                        Suggested Guard: {cl.suggestedMetric} {cl.suggestedOp}{' '}
                        {cl.suggestedThreshold}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void onPromoteCluster(cl.id)}
                      className="shrink-0 px-2.5 py-1.5 text-[11px] font-medium border border-[#F59E0B]/60 bg-[#F59E0B]/10 text-[#F59E0B] hover:bg-[#F59E0B]/20"
                    >
                      Arm Guardrail
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 3. Structured Trade Journal (Polymarket + Perpetuals + Operator Notes) */}
          <div className="p-5 bg-[#090B0E] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[#F1F5F9]">
                Trade Journal & Data Points ({filteredJournal.length})
              </h2>
              <div className="flex items-center gap-1 text-[11px]">
                {(['all', 'losses', 'wins'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setJournalFilter(tab)}
                    className={`px-2 py-0.5 uppercase font-mono border ${
                      journalFilter === tab
                        ? 'border-[#22D3EE] text-[#22D3EE] bg-[#22D3EE]/10'
                        : 'border-[#1E2530] text-[#64748B] hover:text-[#F1F5F9]'
                    }`}
                  >
                    {tab}
                  </button>
                ))}
              </div>
            </div>

            {filteredJournal.length === 0 ? (
              <div className="border border-[#1E2530] bg-[#0F1318] p-4 text-xs text-[#64748B]">
                Waiting for closed Polymarket or Perpetual trades to populate journal data points.
              </div>
            ) : (
              <div className="space-y-2 max-h-[480px] overflow-y-auto pr-1">
                {filteredJournal.slice(0, 25).map((j) => (
                  <div
                    key={j.id}
                    className="border border-[#1E2530] bg-[#0F1318] p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-mono border ${
                            j.venue === 'perp'
                              ? 'border-[#22D3EE]/40 text-[#22D3EE]'
                              : 'border-[#2A3441] text-[#94A3B8]'
                          }`}
                        >
                          {j.venue.toUpperCase()}
                        </span>
                        <span className="text-xs font-medium text-[#F1F5F9] truncate">
                          {j.strategyName} · {j.side}
                        </span>
                      </div>
                      <span
                        className={`text-xs font-mono font-semibold tabular-nums ${
                          j.pnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                        }`}
                      >
                        {fmtUsd(j.pnlUsd)} ({j.pnlPct >= 0 ? '+' : ''}
                        {j.pnlPct.toFixed(1)}%)
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] font-mono text-[#64748B]">
                      <span>
                        {j.outcomeTag} · {j.holdSec}s · {j.closeReason}
                      </span>
                      <span>{fmtTime(j.timestamp)}</span>
                    </div>

                    <div className="text-[10px] font-mono text-[#94A3B8] bg-[#090B0E] border border-[#1E2530] px-2 py-1 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Apex {j.entrySnapshot.apexScore >= 0 ? '+' : ''}
                        {j.entrySnapshot.apexScore.toFixed(0)} ({j.entrySnapshot.apexRegime}) · Tox{' '}
                        {j.entrySnapshot.toxicityScore.toFixed(2)} · Sprd {j.entrySnapshot.spreadBps}
                        bps · OFI {(j.entrySnapshot.ofiScore * 100).toFixed(0)}% · RSI{' '}
                        {j.entrySnapshot.rsi14.toFixed(0)}
                      </span>
                      {j.execution && (
                        <span
                          className={
                            j.execution.orderType === 'MAKER_POST_ONLY'
                              ? 'text-[#10B981]'
                              : 'text-[#F59E0B]'
                          }
                        >
                          {j.execution.orderType === 'MAKER_POST_ONLY' ? 'MAKER' : 'IOC'}{' '}
                          {j.execution.slippageBps >= 0 ? '+' : ''}
                          {j.execution.slippageBps.toFixed(1)}bps · {j.execution.executionLatencyUs}µs
                          {j.execution.feeOrRebateUsd !== 0
                            ? ` · ${j.execution.feeOrRebateUsd >= 0 ? '+' : '-'}$${Math.abs(j.execution.feeOrRebateUsd).toFixed(3)}`
                            : ''}
                        </span>
                      )}
                    </div>

                    {editingNoteId === j.id ? (
                      <div className="flex gap-1.5 pt-1">
                        <input
                          type="text"
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          placeholder="Add trade lesson for next AI audit..."
                          maxLength={280}
                          className="flex-1 bg-[#090B0E] border border-[#22D3EE] px-2 py-1 text-xs text-[#F1F5F9] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => void handleSaveNote(j.id)}
                          className="px-2 py-1 text-[11px] border border-[#10B981] text-[#10B981]"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingNoteId(null)}
                          className="px-2 py-1 text-[11px] border border-[#1E2530] text-[#94A3B8]"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <span className="text-[11px] text-[#94A3B8] italic truncate">
                          {j.operatorNote ? `Note: "${j.operatorNote}"` : 'No operator journal note'}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNoteId(j.id);
                            setNoteDraft(j.operatorNote);
                          }}
                          className="text-[11px] text-[#22D3EE] hover:underline shrink-0"
                        >
                          {j.operatorNote ? 'Edit Note' : '+ Add Lesson'}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
