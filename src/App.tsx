import { useState } from 'react';
import { AiLearningView } from './components/AiLearningView.tsx';
import { ApexPerpsView } from './components/ApexPerpsView.tsx';
import { BehindScenesView } from './components/BehindScenesView.tsx';
import { OverviewView } from './components/OverviewView.tsx';
import { ReasoningDrawer } from './components/ReasoningDrawer.tsx';
import { RiskLocksView } from './components/RiskLocksView.tsx';
import { StrategiesView } from './components/StrategiesView.tsx';
import { TelegramRpcView } from './components/TelegramRpcView.tsx';
import { useEngineStream } from './hooks/useEngineStream.ts';
import type { DecisionTrace, PositionExecutorRecord } from './shared/types.ts';

type NavTab =
  | 'overview'
  | 'apex_perps'
  | 'ai_learning'
  | 'strategies'
  | 'behind_scenes'
  | 'risk'
  | 'telegram';

const NAV_ITEMS: Array<{ id: NavTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'apex_perps', label: 'Apex & Perps' },
  { id: 'ai_learning', label: 'AI Learning' },
  { id: 'strategies', label: 'Strategies' },
  { id: 'behind_scenes', label: 'Pipeline' },
  { id: 'risk', label: 'Risk & Locks' },
  { id: 'telegram', label: 'Telegram' },
];

export default function App() {
  const {
    snapshot,
    connection,
    error,
    setMasterControl,
    updateStrategy,
    forceCloseExecutor,
    flattenAll,
    updateProtections,
    unlockLock,
    sendTelegramCommand,
    updateTelegramPrefs,
    injectCatalyst,
    openPerpOrder,
    closePerpPosition,
    flattenPerpPositions,
    updatePerpConfig,
    updateLearningConfig,
    runAiLearningCycle,
    promoteMistakeCluster,
    toggleGuardrail,
    deleteGuardrail,
    actOnProposal,
    updateDynamicStrategy,
    deleteDynamicStrategy,
    saveJournalNote,
    updateRouterConfig,
    flushPersistence,
    updateMicroArbConfig,
    triggerFlip5m,
  } = useEngineStream();

  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [inspectedTrace, setInspectedTrace] = useState<DecisionTrace | null>(null);
  const [inspectedExecutor, setInspectedExecutor] = useState<PositionExecutorRecord | null>(null);

  const handleInspectTrace = (trace: DecisionTrace, executor?: PositionExecutorRecord) => {
    setInspectedTrace(trace);
    setInspectedExecutor(executor ?? null);
  };

  const handlePrimaryMasterToggle = async () => {
    if (!snapshot) return;
    if (snapshot.engine.killSwitchEngaged || !snapshot.engine.armed) {
      await setMasterControl('arm');
    } else {
      await setMasterControl('disarm');
    }
  };

  const masterLabel = !snapshot
    ? 'Connecting...'
    : snapshot.engine.killSwitchEngaged
      ? 'Kill Active · Re-Arm'
      : snapshot.engine.armed
        ? snapshot.engine.mode === 'stop_entry'
          ? 'Draining · Standby'
          : 'Engine Armed'
        : 'Standby · Arm';

  const masterClass = !snapshot
    ? 'border-[#2A3441] text-[#94A3B8]'
    : snapshot.engine.killSwitchEngaged
      ? 'border-[#EF4444] bg-[#EF4444]/15 text-[#EF4444]'
      : snapshot.engine.armed
        ? snapshot.engine.mode === 'stop_entry'
          ? 'border-[#F59E0B]/60 bg-[#F59E0B]/10 text-[#F59E0B]'
          : 'border-[#10B981]/60 bg-[#10B981]/10 text-[#10B981]'
        : 'border-[#2A3441] bg-[#141920] text-[#F1F5F9]';

  return (
    <div className="min-h-screen bg-[#090B0E] text-[#F1F5F9] flex flex-col">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 h-14 px-5 bg-[#090B0E]/95 backdrop-blur-sm border-b border-[#1E2530] flex items-center justify-between gap-8">
        {/* Zone 1: Single-line Brand Wordmark */}
        <button
          type="button"
          onClick={() => setActiveTab('overview')}
          className="font-display text-base font-semibold tracking-tight text-[#F1F5F9] whitespace-nowrap shrink-0"
        >
          PolyPulse
        </button>

        {/* Zone 2: Concise Single-Line Navigation Links */}
        <nav
          aria-label="Primary workspace navigation"
          className="hidden md:flex items-center gap-6 text-xs font-medium"
        >
          {NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`relative h-14 flex items-center transition-colors whitespace-nowrap shrink-0 ${
                  active ? 'text-[#F1F5F9]' : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                {item.label}
                {active && (
                  <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[#22D3EE]" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Master Switch Action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            disabled={!snapshot}
            onClick={() => void handlePrimaryMasterToggle()}
            className={`px-3.5 py-1.5 text-xs font-medium border transition-colors whitespace-nowrap shrink-0 ${masterClass}`}
          >
            {masterLabel}
          </button>
        </div>
      </header>

      {/* Mobile Nav Strip */}
      <nav
        aria-label="Mobile workspace navigation"
        className="flex md:hidden items-center overflow-x-auto border-b border-[#1E2530] bg-[#0F1318] px-3 gap-4 text-xs font-medium"
      >
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveTab(item.id)}
            className={`py-2.5 whitespace-nowrap shrink-0 border-b-2 ${
              activeTab === item.id
                ? 'border-[#22D3EE] text-[#F1F5F9]'
                : 'border-transparent text-[#94A3B8]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {/* Connection warning banner if WebSocket drops */}
      {(error || connection === 'reconnecting') && (
        <div className="px-5 py-2 bg-[#F59E0B]/10 border-b border-[#F59E0B]/30 text-xs text-[#F59E0B]">
          {error ? `Engine connection error: ${error}` : 'Reconnecting live WebSocket stream...'}
        </div>
      )}

      {/* Main Institutional Viewport */}
      <main className="flex-1 w-full max-w-[1600px] mx-auto border-x border-[#1E2530]">
        {!snapshot ? (
          <div className="p-8 space-y-4">
            <div className="h-12 bg-[#0F1318] border border-[#1E2530] animate-pulse" />
            <div className="grid grid-cols-4 gap-4">
              <div className="h-24 bg-[#0F1318] border border-[#1E2530] animate-pulse" />
              <div className="h-24 bg-[#0F1318] border border-[#1E2530] animate-pulse" />
              <div className="h-24 bg-[#0F1318] border border-[#1E2530] animate-pulse" />
              <div className="h-24 bg-[#0F1318] border border-[#1E2530] animate-pulse" />
            </div>
            <div className="h-72 bg-[#0F1318] border border-[#1E2530] animate-pulse" />
          </div>
        ) : (
          <>
            {activeTab === 'overview' && (
              <OverviewView
                snapshot={snapshot}
                onMasterAction={setMasterControl}
                onForceExit={forceCloseExecutor}
                onFlattenAll={flattenAll}
                onInspectTrace={handleInspectTrace}
              />
            )}
            {activeTab === 'apex_perps' && (
              <ApexPerpsView
                snapshot={snapshot}
                onOpenPerp={openPerpOrder}
                onClosePerp={closePerpPosition}
                onFlattenPerps={flattenPerpPositions}
                onUpdatePerpConfig={updatePerpConfig}
              />
            )}
            {activeTab === 'ai_learning' && (
              <AiLearningView
                snapshot={snapshot}
                onUpdateConfig={updateLearningConfig}
                onRunCycle={runAiLearningCycle}
                onPromoteCluster={promoteMistakeCluster}
                onToggleGuardrail={toggleGuardrail}
                onDeleteGuardrail={deleteGuardrail}
                onActProposal={actOnProposal}
                onUpdateDynamicStrategy={updateDynamicStrategy}
                onDeleteDynamicStrategy={deleteDynamicStrategy}
                onSaveJournalNote={saveJournalNote}
                onFlushPersistence={flushPersistence}
              />
            )}
            {activeTab === 'strategies' && (
              <StrategiesView snapshot={snapshot} onUpdateStrategy={updateStrategy} />
            )}
            {activeTab === 'behind_scenes' && (
              <BehindScenesView
                snapshot={snapshot}
                onInspectTrace={handleInspectTrace}
                onInjectCatalyst={injectCatalyst}
                onUpdateRouterConfig={updateRouterConfig}
                onUpdateMicroArbConfig={updateMicroArbConfig}
                onTriggerFlip5m={triggerFlip5m}
              />
            )}
            {activeTab === 'risk' && (
              <RiskLocksView
                snapshot={snapshot}
                onUpdateProtections={updateProtections}
                onUnlock={unlockLock}
              />
            )}
            {activeTab === 'telegram' && (
              <TelegramRpcView
                snapshot={snapshot}
                onSendCommand={sendTelegramCommand}
                onUpdatePrefs={updateTelegramPrefs}
              />
            )}
          </>
        )}
      </main>

      {/* Glass-Box Trade Reasoning Drawer */}
      <ReasoningDrawer
        trace={inspectedTrace}
        executor={inspectedExecutor}
        onClose={() => {
          setInspectedTrace(null);
          setInspectedExecutor(null);
        }}
        onForceExit={(id) => {
          void forceCloseExecutor(id);
        }}
      />
    </div>
  );
}
