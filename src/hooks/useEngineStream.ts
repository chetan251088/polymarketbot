import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  EngineSnapshot,
  ProtectionRulesConfig,
  StrategyControllerConfig,
  StrategyId,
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
  };
}
