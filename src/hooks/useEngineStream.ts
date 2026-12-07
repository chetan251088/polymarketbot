import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  EngineSnapshot,
  MicroArbConfig,
  PerpDeskConfig,
  PerpSymbol,
  ProtectionRulesConfig,
  StrategyControllerConfig,
  StrategyId,
  TelegramNotificationScope,
} from '../shared/types.ts';

export type ConnectionState = 'connecting' | 'connected' | 'reconnecting';

export function useEngineStream() {
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [error, setError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<number | null>(null);

  const fetchInitialState = useCallback(async () => {
    try {
      const res = await fetch('/api/state');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as EngineSnapshot;
      setSnapshot(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach HFT engine');
    }
  }, []);

  useEffect(() => {
    let active = true;
    void fetchInitialState();

    const connect = () => {
      if (!active) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!active) return;
        setConnection('connected');
        setError(null);
      };

      ws.onmessage = (event) => {
        if (!active) return;
        try {
          const parsed = JSON.parse(event.data as string) as {
            type?: string;
            data?: EngineSnapshot;
          };
          if (parsed.type === 'snapshot' && parsed.data) {
            setSnapshot(parsed.data);
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (!active) return;
        setConnection('reconnecting');
        reconnectTimer.current = window.setTimeout(connect, 2000);
      };

      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      active = false;
      if (reconnectTimer.current !== null) {
        window.clearTimeout(reconnectTimer.current);
      }
      wsRef.current?.close();
    };
  }, [fetchInitialState]);

  const setMasterControl = useCallback(
    async (action: 'arm' | 'disarm' | 'stop_entry' | 'kill' | 'reset_kill') => {
      const res = await fetch('/api/engine/master', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (!res.ok) throw new Error('Master control update failed');
      return res.json();
    },
    [],
  );

  const updateStrategy = useCallback(
    async (
      id: StrategyId,
      patch: Partial<Omit<StrategyControllerConfig, 'id' | 'tripleBarrier'>> & {
        tripleBarrier?: Partial<StrategyControllerConfig['tripleBarrier']>;
      },
    ) => {
      const res = await fetch(`/api/strategies/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error('Failed to update strategy parameters');
      return res.json();
    },
    [],
  );

  const forceCloseExecutor = useCallback(async (id: string) => {
    const res = await fetch(`/api/executors/${encodeURIComponent(id)}/close`, {
      method: 'POST',
    });
    if (!res.ok) throw new Error('Failed to close executor');
    return res.json();
  }, []);

  const flattenAll = useCallback(async () => {
    const res = await fetch('/api/executors/flatten', { method: 'POST' });
    if (!res.ok) throw new Error('Failed to flatten positions');
    return res.json();
  }, []);

  const updateProtections = useCallback(async (patch: Partial<ProtectionRulesConfig>) => {
    const res = await fetch('/api/protections', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw new Error('Failed to update protection rules');
    return res.json();
  }, []);

  const unlockLock = useCallback(async (target: string) => {
    const res = await fetch(`/api/locks/${encodeURIComponent(target)}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error('Failed to unlock protection');
    return res.json();
  }, []);

  const sendTelegramCommand = useCallback(async (command: string) => {
    const res = await fetch('/api/telegram/command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command }),
    });
    if (!res.ok) throw new Error('Telegram command failed');
    return (await res.json()) as { ok: boolean; reply: string };
  }, []);

  const updateTelegramPrefs = useCallback(
    async (patch: {
      alertsEnabled?: boolean;
      alertOnEntry?: boolean;
      alertOnExit?: boolean;
      alertOnProtection?: boolean;
      notificationScope?: TelegramNotificationScope;
      pollingEnabled?: boolean;
    }) => {
      const res = await fetch('/api/telegram/prefs', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error('Failed to update Telegram preferences');
      return res.json();
    },
    [],
  );

  const injectCatalyst = useCallback(async (headline: string, sentiment: 'bullish' | 'bearish') => {
    const res = await fetch('/api/catalysts/inject', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ headline, sentiment }),
    });
    if (!res.ok) throw new Error('Failed to inject catalyst');
    return res.json();
  }, []);

  const openPerpOrder = useCallback(
    async (payload: {
      symbol: PerpSymbol;
      side: 'LONG' | 'SHORT';
      leverage: number;
      marginUsd: number;
    }) => {
      const res = await fetch('/api/perp/order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error('Failed to open perpetual position');
      return res.json();
    },
    [],
  );

  const closePerpPosition = useCallback(async (id: string) => {
    const res = await fetch(`/api/perp/${encodeURIComponent(id)}/close`, { method: 'POST' });
    if (!res.ok) throw new Error('Failed to close perpetual position');
    return res.json();
  }, []);

  const flattenPerpPositions = useCallback(async () => {
    const res = await fetch('/api/perp/flatten', { method: 'POST' });
    if (!res.ok) throw new Error('Failed to flatten perpetual positions');
    return res.json();
  }, []);

  const updatePerpConfig = useCallback(async (patch: Partial<PerpDeskConfig>) => {
    const res = await fetch('/api/perp/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw new Error('Failed to update perpetual config');
    return res.json();
  }, []);

  const updateLearningConfig = useCallback(
    async (patch: {
      provider?: 'openrouter' | 'gemini';
      openRouterModel?: string;
      ensembleCriticEnabled?: boolean;
      criticModel?: string;
      autoLearnEveryNTrades?: number;
      autoApplyGuardrails?: boolean;
      autoApplyReworks?: boolean;
      autoPromoteTournamentWinners?: boolean;
      tournamentMinShadowTrades?: number;
    }) => {
      const res = await fetch('/api/learning/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const body = (await res.json()) as { ok: boolean; error?: string };
      if (!res.ok) throw new Error(body.error ?? 'Failed to update AI learning config');
      return body;
    },
    [],
  );

  const updateRouterConfig = useCallback(
    async (patch: {
      makerFirstEnabled?: boolean;
      postOnlyCancelMs?: number;
      urgencyEdgeThresholdPct?: number;
      makerRebateBps?: number;
      takerFeeBps?: number;
      adverseSpotMoveCancelBps?: number;
    }) => {
      const res = await fetch('/api/router/config', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error('Failed to update Smart Order Router settings');
      return res.json();
    },
    [],
  );

  const flushPersistence = useCallback(async () => {
    const res = await fetch('/api/persistence/flush', { method: 'POST' });
    if (!res.ok) throw new Error('Failed to persist memory snapshot');
    return res.json();
  }, []);

  const updateMicroArbConfig = useCallback(async (patch: Partial<MicroArbConfig>) => {
    const res = await fetch('/api/micro-arb/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw new Error('Failed to update BTC 5m Micro-Arb settings');
    return res.json();
  }, []);

  const triggerFlip5m = useCallback(
    async (payload?: { targetSide?: 'YES' | 'NO'; sizeUsd?: number; reason?: string }) => {
      const res = await fetch('/api/micro-arb/flip', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
      });
      if (!res.ok) throw new Error('Failed to trigger atomic 5m reversal');
      return res.json();
    },
    [],
  );

  const runAiLearningCycle = useCallback(async () => {
    const res = await fetch('/api/learning/run', { method: 'POST' });
    const body = (await res.json()) as { ok: boolean; error?: string };
    if (!res.ok || !body.ok) {
      throw new Error(body.error ?? 'AI learning cycle failed');
    }
    return body;
  }, []);

  const promoteMistakeCluster = useCallback(async (clusterId: string) => {
    const res = await fetch(`/api/learning/clusters/${encodeURIComponent(clusterId)}/promote`, {
      method: 'POST',
    });
    if (!res.ok) throw new Error('Failed to promote mistake cluster');
    return res.json();
  }, []);

  const toggleGuardrail = useCallback(async (id: string, enabled: boolean) => {
    const res = await fetch(`/api/learning/guardrails/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    if (!res.ok) throw new Error('Failed to toggle guardrail');
    return res.json();
  }, []);

  const deleteGuardrail = useCallback(async (id: string) => {
    const res = await fetch(`/api/learning/guardrails/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error('Failed to delete guardrail');
    return res.json();
  }, []);

  const actOnProposal = useCallback(
    async (id: string, action: 'apply' | 'rollback' | 'dismiss') => {
      const res = await fetch(`/api/learning/proposals/${encodeURIComponent(id)}/${action}`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error(`Failed to ${action} proposal`);
      return res.json();
    },
    [],
  );

  const updateDynamicStrategy = useCallback(
    async (id: string, patch: { enabled?: boolean; shadowOnly?: boolean }) => {
      const res = await fetch(`/api/learning/strategies/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error('Failed to update AI strategy');
      return res.json();
    },
    [],
  );

  const deleteDynamicStrategy = useCallback(async (id: string) => {
    const res = await fetch(`/api/learning/strategies/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw new Error('Failed to delete AI strategy');
    return res.json();
  }, []);

  const saveJournalNote = useCallback(async (journalId: string, note: string) => {
    const res = await fetch(`/api/learning/journal/${encodeURIComponent(journalId)}/note`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note }),
    });
    if (!res.ok) throw new Error('Failed to save operator note');
    return res.json();
  }, []);

  return {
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
    updateRouterConfig,
    flushPersistence,
    updateMicroArbConfig,
    triggerFlip5m,
    runAiLearningCycle,
    promoteMistakeCluster,
    toggleGuardrail,
    deleteGuardrail,
    actOnProposal,
    updateDynamicStrategy,
    deleteDynamicStrategy,
    saveJournalNote,
  };
}
