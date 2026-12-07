import fs from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';
import type {
  AiDynamicStrategy,
  LearningConfig,
  LearningCycleReport,
  MicroArbConfig,
  MistakeGuardrailRule,
  PersistenceStatus,
  SmartOrderRouterConfig,
  StrategyControllerConfig,
  StrategyReworkProposal,
  TelegramNotificationScope,
  TradeJournalEntry,
} from '../../shared/types.ts';

export interface PersistedTelegramPrefs {
  alertsEnabled?: boolean;
  alertOnEntry?: boolean;
  alertOnExit?: boolean;
  alertOnProtection?: boolean;
  notificationScope?: TelegramNotificationScope;
}

export interface PersistedMemorySnapshot {
  version: 2;
  savedAt: number;
  learningConfig?: Partial<LearningConfig>;
  routerConfig?: Partial<SmartOrderRouterConfig>;
  microArbConfig?: Partial<MicroArbConfig>;
  telegramPrefs?: PersistedTelegramPrefs;
  maxOrderUsd?: number;
  strategies?: StrategyControllerConfig[];
  journal: TradeJournalEntry[];
  guardrails: MistakeGuardrailRule[];
  proposals: StrategyReworkProposal[];
  dynamicStrategies: AiDynamicStrategy[];
  reports: LearningCycleReport[];
}

/**
 * Durable Cold-Plane Persistence Store (Atomic Async Write-and-Rename).
 *
 * Persists Trade Journal, Mistake Guardrails, AI Strategy Reworks, Shadow Tournament Strategies,
 * and Router/Strategy tuning across server restarts with strictly 0us Hot-Loop blocking.
 */
export class PersistenceStore {
  private readonly dataDir: string;
  private readonly filePath: string;
  private readonly tmpPath: string;

  private loadedFromDisk = false;
  private restoredJournalCount = 0;
  private restoredGuardrailsCount = 0;
  private restoredStrategiesCount = 0;
  private lastSavedAt: number | null = null;
  private saveCount = 0;

  private dirty = false;
  private writing = false;
  private flushTimer: NodeJS.Timeout | null = null;
  private snapshotProvider: (() => PersistedMemorySnapshot) | null = null;

  constructor() {
    this.dataDir = path.resolve(process.cwd(), 'data');
    this.filePath = path.join(this.dataDir, 'polypulse-memory.json');
    this.tmpPath = path.join(this.dataDir, 'polypulse-memory.json.tmp');
  }

  public loadSync(): PersistedMemorySnapshot | null {
    try {
      if (!fs.existsSync(this.filePath)) return null;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedMemorySnapshot>;
      if (!parsed || typeof parsed !== 'object') return null;

      const snapshot: PersistedMemorySnapshot = {
        version: 2,
        savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now(),
        learningConfig: parsed.learningConfig,
        routerConfig: parsed.routerConfig,
        microArbConfig: parsed.microArbConfig,
        telegramPrefs: parsed.telegramPrefs,
        maxOrderUsd:
          typeof parsed.maxOrderUsd === 'number' && Number.isFinite(parsed.maxOrderUsd)
            ? parsed.maxOrderUsd
            : undefined,
        strategies: Array.isArray(parsed.strategies) ? parsed.strategies : undefined,
        journal: Array.isArray(parsed.journal) ? parsed.journal.slice(0, 500) : [],
        guardrails: Array.isArray(parsed.guardrails) ? parsed.guardrails.slice(0, 32) : [],
        proposals: Array.isArray(parsed.proposals) ? parsed.proposals.slice(0, 32) : [],
        dynamicStrategies: Array.isArray(parsed.dynamicStrategies)
          ? parsed.dynamicStrategies.slice(0, 16)
          : [],
        reports: Array.isArray(parsed.reports) ? parsed.reports.slice(0, 20) : [],
      };

      this.loadedFromDisk = true;
      this.restoredJournalCount = snapshot.journal.length;
      this.restoredGuardrailsCount = snapshot.guardrails.length;
      this.restoredStrategiesCount = snapshot.dynamicStrategies.length;
      this.lastSavedAt = snapshot.savedAt;
      return snapshot;
    } catch {
      return null;
    }
  }

  public start(provider: () => PersistedMemorySnapshot): void {
    this.snapshotProvider = provider;
    // Background Cold-Plane flush every 5 seconds ONLY when dirty
    this.flushTimer = setInterval(() => {
      if (this.dirty && !this.writing) {
        void this.flushAsync();
      }
    }, 5000);
  }

  public markDirty(): void {
    this.dirty = true;
  }

  public async flushAsync(): Promise<void> {
    if (!this.snapshotProvider || this.writing) return;
    this.writing = true;
    this.dirty = false;
    try {
      const payload = this.snapshotProvider();
      await fsPromises.mkdir(this.dataDir, { recursive: true });
      await fsPromises.writeFile(this.tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      await fsPromises.rename(this.tmpPath, this.filePath);
      this.lastSavedAt = payload.savedAt;
      this.saveCount += 1;
    } catch {
      this.dirty = true;
    } finally {
      this.writing = false;
    }
  }

  public flushSyncAndStop(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.snapshotProvider) return;
    try {
      const payload = this.snapshotProvider();
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(this.tmpPath, this.filePath);
      this.lastSavedAt = payload.savedAt;
      this.saveCount += 1;
    } catch {
      // ignore shutdown flush failure
    }
  }

  public getStatus(): PersistenceStatus {
    return {
      enabled: true,
      filePath: 'data/polypulse-memory.json',
      loadedFromDisk: this.loadedFromDisk,
      restoredJournalCount: this.restoredJournalCount,
      restoredGuardrailsCount: this.restoredGuardrailsCount,
      restoredStrategiesCount: this.restoredStrategiesCount,
      lastSavedAt: this.lastSavedAt,
      saveCount: this.saveCount,
    };
  }
}
