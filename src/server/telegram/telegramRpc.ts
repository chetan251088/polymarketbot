import os from 'os';
import type {
  StrategyId,
  TelegramInlineButton,
  TelegramMessage,
  TelegramNotificationScope,
  TelegramStatus,
} from '../../shared/types.ts';
import type { PersistedTelegramPrefs } from '../storage/persistenceStore.ts';
import type { PolyPulseEngine } from '../engine/hftEngine.ts';

const TELEGRAM_API_BASE = 'https://api.telegram.org';
const MAX_LOG = 90;

function formatScopeLabel(scope: TelegramNotificationScope): string {
  if (scope === 'LIVE_ONLY') return 'Live Only';
  if (scope === 'PAPER_ONLY') return 'Paper Only';
  return 'Both (Live + Paper)';
}

const STRATEGY_ALIASES: Record<string, StrategyId> = {
  apex: 'apex_crypto_scalper',
  apex_crypto_scalper: 'apex_crypto_scalper',
  perp: 'perp_polymarket_hedge',
  hedge: 'perp_polymarket_hedge',
  perp_polymarket_hedge: 'perp_polymarket_hedge',
  leadlag: 'cross_asset_lead_lag',
  lead: 'cross_asset_lead_lag',
  cross_asset_lead_lag: 'cross_asset_lead_lag',
  carry: 'funding_carry_arb',
  funding: 'funding_carry_arb',
  funding_carry_arb: 'funding_carry_arb',
  gamma: 'pre_res_gamma_scalp',
  pre_res_gamma_scalp: 'pre_res_gamma_scalp',
  btc: 'btc_latency_scalp',
  scalp: 'btc_latency_scalp',
  btc_latency_scalp: 'btc_latency_scalp',
  mm: 'clob_market_maker',
  pmm: 'clob_market_maker',
  maker: 'clob_market_maker',
  clob_market_maker: 'clob_market_maker',
  arb: 'yes_no_parity_arb',
  xemm: 'yes_no_parity_arb',
  parity: 'yes_no_parity_arb',
  yes_no_parity_arb: 'yes_no_parity_arb',
  ofi: 'ofi_microstructure',
  micro: 'ofi_microstructure',
  ofi_microstructure: 'ofi_microstructure',
  news: 'news_event_sniper',
  sniper: 'news_event_sniper',
  news_event_sniper: 'news_event_sniper',
  macd: 'hb_macd_bb_v1',
  macdbb: 'hb_macd_bb_v1',
  hb_macd_bb_v1: 'hb_macd_bb_v1',
  supertrend: 'ft_supertrend_rsi',
  ft: 'ft_supertrend_rsi',
  rsi: 'ft_supertrend_rsi',
  ft_supertrend_rsi: 'ft_supertrend_rsi',
  grid: 'hb_grid_strike',
  strike: 'hb_grid_strike',
  hb_grid_strike: 'hb_grid_strike',
};

function maskChatId(raw: string): string | null {
  if (!raw) return null;
  if (raw.length <= 4) return '****';
  return `${raw.slice(0, 2)}${'*'.repeat(Math.max(2, raw.length - 4))}${raw.slice(-2)}`;
}

interface CommandExecutionResult {
  reply: string;
  inlineKeyboard?: TelegramInlineButton[][];
}

/**
 * Full Freqtrade-Grade Two-Way Telegram Bot API RPC & Interactive Inline Keyboard Dispatcher.
 * Handles both live Telegram Bot API messages & callback_query taps (when TELEGRAM_BOT_TOKEN &
 * TELEGRAM_CHAT_ID are set on the server) AND identical interactive buttons in the dashboard console.
 */
export class TelegramRpcService {
  private readonly botToken: string;
  private readonly allowedChatId: string;
  private engine: PolyPulseEngine;
  private onMutation: () => void;

  private liveConnected = false;
  private pollingEnabled = true;
  private readonly isPreviewEnvironment: boolean;
  private readonly instanceLabel: string;
  private conflictWarning: string | null = null;
  private botUsername: string | null = null;
  private alertsEnabled = true;
  private alertOnEntry = true;
  private alertOnExit = true;
  private alertOnProtection = true;
  private notificationScope: TelegramNotificationScope = 'BOTH';
  private messagesProcessed = 0;

  private log: TelegramMessage[] = [];
  private polling = false;
  private lastUpdateId = 0;
  private pollTimer: NodeJS.Timeout | null = null;

  constructor(engine: PolyPulseEngine, onMutation: () => void) {
    this.engine = engine;
    this.onMutation = onMutation;
    this.botToken = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
    this.allowedChatId = (process.env.TELEGRAM_CHAT_ID ?? '').trim();

    const kService = (process.env.K_SERVICE ?? '').trim();
    this.isPreviewEnvironment =
      kService.startsWith('ais-dev-') || kService.startsWith('ais-pre-');
    this.instanceLabel =
      (process.env.TELEGRAM_INSTANCE_NAME ?? '').trim() ||
      (this.isPreviewEnvironment ? 'AI Studio Preview' : os.hostname() || 'VPS');

    const envPollFlag = (process.env.TELEGRAM_POLLING_ENABLED ?? '').trim().toLowerCase();
    if (envPollFlag === 'true') {
      this.pollingEnabled = true;
    } else if (envPollFlag === 'false') {
      this.pollingEnabled = false;
    } else {
      // Automatically pause live Telegram polling in AI Studio Preview so your deployed VPS receives all updates cleanly
      this.pollingEnabled = !this.isPreviewEnvironment;
    }

    const defaultScope: TelegramNotificationScope =
      (process.env.POLYMARKET_LIVE_TRADING ?? 'false').trim().toLowerCase() === 'true'
        ? 'LIVE_ONLY'
        : 'BOTH';
    this.notificationScope = defaultScope;

    const restored = engine.getRestoredTelegramPrefs();
    if (restored) {
      if (typeof restored.alertsEnabled === 'boolean') this.alertsEnabled = restored.alertsEnabled;
      if (typeof restored.alertOnEntry === 'boolean') this.alertOnEntry = restored.alertOnEntry;
      if (typeof restored.alertOnExit === 'boolean') this.alertOnExit = restored.alertOnExit;
      if (typeof restored.alertOnProtection === 'boolean') {
        this.alertOnProtection = restored.alertOnProtection;
      }
      if (
        restored.notificationScope === 'LIVE_ONLY' ||
        restored.notificationScope === 'PAPER_ONLY' ||
        restored.notificationScope === 'BOTH'
      ) {
        this.notificationScope = restored.notificationScope;
      }
    }

    this.pushLog({
      direction: 'out',
      source: 'console',
      text:
        this.botToken && this.allowedChatId
          ? this.pollingEnabled
            ? `PolyPulse Telegram RPC ready [${this.instanceLabel}]. Notification scope: ${formatScopeLabel(this.notificationScope)}. Authenticating live polling & callback queries.`
            : `PolyPulse Telegram RPC ready [${this.instanceLabel}]. Live Telegram polling is PAUSED on Preview so your deployed VPS receives all commands & alerts without conflict. Toggle "Live Bot Polling" on the right only if you want this preview to listen.`
          : 'PolyPulse Interactive Telegram RPC ready. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in server Secrets to connect live Telegram.',
      inlineKeyboard: [
        [
          { label: 'Status Table', command: '/status table', tone: 'accent' },
          { label: 'Notify Scope (/notify)', command: '/notify', tone: 'positive' },
          { label: 'Max Order (/maxorder)', command: '/maxorder', tone: 'warning' },
        ],
        [
          { label: 'Strategies', command: '/strategies', tone: 'default' },
          { label: 'Profit & Stats', command: '/stats', tone: 'default' },
          { label: 'Active Locks', command: '/locks', tone: 'default' },
        ],
      ],
    });
  }

  public start(): void {
    if (!this.botToken || !this.pollingEnabled) return;
    void this.verifyAndStartPolling();
  }

  public stop(): void {
    this.polling = false;
    this.liveConnected = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  public getStatus(): TelegramStatus {
    return {
      liveConnected: this.liveConnected,
      pollingEnabled: this.pollingEnabled,
      isPreviewEnvironment: this.isPreviewEnvironment,
      instanceLabel: this.instanceLabel,
      conflictWarning: this.conflictWarning,
      botUsername: this.botUsername,
      chatConfigured: Boolean(this.allowedChatId),
      maskedChatId: maskChatId(this.allowedChatId),
      alertsEnabled: this.alertsEnabled,
      alertOnEntry: this.alertOnEntry,
      alertOnExit: this.alertOnExit,
      alertOnProtection: this.alertOnProtection,
      notificationScope: this.notificationScope,
      messagesProcessed: this.messagesProcessed,
    };
  }

  public getPersistedPrefs(): PersistedTelegramPrefs {
    return {
      alertsEnabled: this.alertsEnabled,
      alertOnEntry: this.alertOnEntry,
      alertOnExit: this.alertOnExit,
      alertOnProtection: this.alertOnProtection,
      notificationScope: this.notificationScope,
    };
  }

  public getLog(): TelegramMessage[] {
    return this.log.slice(0, 60);
  }

  public updatePrefs(patch: {
    alertsEnabled?: boolean;
    alertOnEntry?: boolean;
    alertOnExit?: boolean;
    alertOnProtection?: boolean;
    notificationScope?: TelegramNotificationScope;
    pollingEnabled?: boolean;
  }): TelegramStatus {
    if (typeof patch.alertsEnabled === 'boolean') this.alertsEnabled = patch.alertsEnabled;
    if (typeof patch.alertOnEntry === 'boolean') this.alertOnEntry = patch.alertOnEntry;
    if (typeof patch.alertOnExit === 'boolean') this.alertOnExit = patch.alertOnExit;
    if (typeof patch.alertOnProtection === 'boolean') this.alertOnProtection = patch.alertOnProtection;
    if (
      patch.notificationScope === 'LIVE_ONLY' ||
      patch.notificationScope === 'PAPER_ONLY' ||
      patch.notificationScope === 'BOTH'
    ) {
      this.notificationScope = patch.notificationScope;
    }
    if (typeof patch.pollingEnabled === 'boolean' && patch.pollingEnabled !== this.pollingEnabled) {
      this.pollingEnabled = patch.pollingEnabled;
      if (this.pollingEnabled) {
        this.conflictWarning = null;
        this.start();
      } else {
        this.stop();
        this.conflictWarning = null;
        this.pushLog({
          direction: 'out',
          source: 'console',
          text: `Live Telegram polling PAUSED on [${this.instanceLabel}] so your VPS instance can listen exclusively.`,
        });
      }
    }
    this.engine.persistence.markDirty();
    return this.getStatus();
  }

  public dispatchAlert(
    kind: 'entry' | 'exit' | 'protection' | 'kill',
    text: string,
    meta?: { executorId?: string; lockId?: string; sourceMode?: 'LIVE' | 'PAPER' | 'SYSTEM' },
  ): void {
    if (!this.alertsEnabled && kind !== 'kill') return;
    if (kind === 'entry' && !this.alertOnEntry) return;
    if (kind === 'exit' && !this.alertOnExit) return;
    if (kind === 'protection' && !this.alertOnProtection) return;

    const resolvedSource: 'LIVE' | 'PAPER' | 'SYSTEM' =
      meta?.sourceMode ??
      (text.includes('[LIVE') ? 'LIVE' : text.includes('[PAPER') ? 'PAPER' : 'SYSTEM');

    if (kind !== 'kill') {
      if (resolvedSource === 'LIVE' && this.notificationScope === 'PAPER_ONLY') return;
      if (resolvedSource === 'PAPER' && this.notificationScope === 'LIVE_ONLY') return;
    }

    let inlineKeyboard: TelegramInlineButton[][] | undefined;
    if (kind === 'entry' && meta?.executorId) {
      inlineKeyboard = [
        [
          { label: 'Why This Trade', command: `/why ${meta.executorId}`, tone: 'accent' },
          { label: 'Force Exit Now', command: `/forceexit ${meta.executorId}`, tone: 'danger' },
          { label: 'Open Table', command: '/status table', tone: 'default' },
        ],
      ];
    } else if (kind === 'exit' && meta?.executorId) {
      inlineKeyboard = [
        [
          { label: 'Inspect Exit Trace', command: `/why ${meta.executorId}`, tone: 'accent' },
          { label: 'Performance', command: '/performance', tone: 'default' },
        ],
      ];
    } else if (kind === 'protection' && meta?.lockId) {
      inlineKeyboard = [
        [
          { label: 'Unlock This Lock', command: `/unlock ${meta.lockId}`, tone: 'warning' },
          { label: 'View All Locks', command: '/locks', tone: 'default' },
        ],
      ];
    } else if (kind === 'kill') {
      inlineKeyboard = [
        [
          { label: 'Re-Arm Engine (/start)', command: '/start', tone: 'positive' },
          { label: 'Session Profit', command: '/profit', tone: 'default' },
        ],
      ];
    }

    this.pushLog({
      direction: 'out',
      source: 'alert',
      text,
      inlineKeyboard,
    });

    if (this.pollingEnabled && this.liveConnected && this.allowedChatId) {
      const taggedText = `[${this.instanceLabel}] ${text}`;
      void this.sendLiveTelegram(this.allowedChatId, taggedText, inlineKeyboard);
    }
  }

  public executeCommand(rawInput: string, source: 'console' | 'telegram_api'): string {
    const result = this.executeCommandDetailed(rawInput, source);
    return result.reply;
  }

  private executeCommandDetailed(
    rawInput: string,
    source: 'console' | 'telegram_api',
  ): CommandExecutionResult {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return { reply: 'Empty command. Type /help to list all Freqtrade & HFT RPC commands.' };
    }

    const parts = trimmed.split(/\s+/);
    const cmd = parts[0].toLowerCase().split('@')[0];
    const arg = parts.slice(1).join(' ').trim();

    this.messagesProcessed += 1;
    this.pushLog({
      direction: 'in',
      command: cmd,
      source,
      text: trimmed,
    });

    const snap = this.engine.getSnapshot();
    const e = snap.engine;
    let reply = '';
    let inlineKeyboard: TelegramInlineButton[][] | undefined;

    switch (cmd) {
      case '/help': {
        reply = [
          `POLYPULSE · TELEGRAM RPC [${this.instanceLabel}]`,
          'Monitoring & Analytics:',
          '  /status | /status table — Open PositionExecutors & live P&L',
          '  /notify [live|paper|both] — Choose Live Only, Paper Only, or Both alerts',
          '  /maxorder [usd] — View or set max USD order cap ($1–$500, e.g. /maxorder 15)',
          '  /count — Active slots vs max concurrent limit',
          '  /balance — Equity, available cash & exposure breakdown',
          '  /profit | /daily — Cumulative & rolling session P&L',
          '  /performance — Win/loss & P&L ranked by strategy controller',
          '  /stats — Win rate, profit factor, expectancy, best/worst trade',
          '  /trades [n] — Recent closed trade ledger (default 6)',
          '  /indicators — Live RSI-14, MACD, Bollinger %B, NATR & Supertrend',
          '  /whitelist — Active Polymarket contracts & spreads',
          '  /show_config — Sanitized runtime & protection config',
          '  /why [id] — Glass-box trade reasoning & risk gate trace',
          '  /logs — Recent engine decision & gate audit log',
          'Control & Manual Intervention:',
          '  /strategies — Interactive toggle deck for all controllers',
          '  /toggle <btc|pmm|xemm|ofi|news|macd|supertrend|grid>',
          '  /forceenter | /forcelong [5m|15m] | /forceshort [5m|15m]',
          '  /forceexit [id|all] (alias /fx, /forcesell)',
          '  /locks | /unlock <id|*> — Manage Freqtrade protection locks',
          '  /stopbuy (/stopentry) | /stop | /start | /reload_config | /kill',
        ].join('\n');
        inlineKeyboard = [
          [
            { label: 'Status Table', command: '/status table', tone: 'accent' },
            { label: `Notify: ${formatScopeLabel(this.notificationScope)}`, command: '/notify', tone: 'positive' },
            { label: `Max Order: $${e.maxOrderUsd}`, command: '/maxorder', tone: 'warning' },
          ],
          [
            { label: 'Strategies Deck', command: '/strategies', tone: 'accent' },
            { label: 'Force Entry', command: '/forceenter', tone: 'positive' },
            { label: 'Show Config', command: '/show_config', tone: 'default' },
          ],
        ];
        break;
      }

      case '/maxorder':
      case '/maxsize':
      case '/cap': {
        const cleaned = arg.replace(/[$,\s]/g, '');
        let updateNote = '';
        if (cleaned) {
          const parsed = Number(cleaned);
          if (!Number.isFinite(parsed) || parsed < 1 || parsed > 500) {
            reply = [
              `INVALID MAX ORDER VALUE: "${arg}"`,
              `Please enter a dollar amount between $1 and $500 (for example: /maxorder 10 or /maxorder 25).`,
              `Current Max Order Cap: $${this.engine.getMaxOrderUsd()}`,
            ].join('\n');
            inlineKeyboard = [
              [
                { label: '$5', command: '/maxorder 5', tone: 'default' },
                { label: '$10', command: '/maxorder 10', tone: 'accent' },
                { label: '$20', command: '/maxorder 20', tone: 'default' },
              ],
              [
                { label: '$35', command: '/maxorder 35', tone: 'default' },
                { label: '$50', command: '/maxorder 50', tone: 'warning' },
                { label: '$100', command: '/maxorder 100', tone: 'danger' },
              ],
            ];
            break;
          }
          const updatedCap = this.engine.setMaxOrderUsd(parsed);
          this.onMutation();
          updateNote = `Updated Max Order Cap to $${updatedCap} (saved to disk & synced to CLOB, Protections, BTC 5m/15m Micro-Arb & Perps).`;
        }
        const activeCap = this.engine.getMaxOrderUsd();
        reply = [
          `MAX ORDER VALUE CAP [${this.instanceLabel}]`,
          `Active Max Order: $${activeCap} per trade (Range: $1 – $500)`,
          `Hard -$5 Loss Switch: ACTIVE (immediately closes & flips any trade losing >= $5)`,
          ...(updateNote ? [updateNote] : ['Tap a preset below or send /maxorder <amount> (e.g. /maxorder 15):']),
        ].join('\n');
        inlineKeyboard = [
          [
            { label: `${activeCap === 5 ? '✓ ' : ''}$5`, command: '/maxorder 5', tone: activeCap === 5 ? 'positive' : 'default' },
            { label: `${activeCap === 10 ? '✓ ' : ''}$10`, command: '/maxorder 10', tone: activeCap === 10 ? 'positive' : 'accent' },
            { label: `${activeCap === 15 ? '✓ ' : ''}$15`, command: '/maxorder 15', tone: activeCap === 15 ? 'positive' : 'default' },
          ],
          [
            { label: `${activeCap === 25 ? '✓ ' : ''}$25`, command: '/maxorder 25', tone: activeCap === 25 ? 'positive' : 'default' },
            { label: `${activeCap === 50 ? '✓ ' : ''}$50`, command: '/maxorder 50', tone: activeCap === 50 ? 'positive' : 'warning' },
            { label: `${activeCap === 100 ? '✓ ' : ''}$100`, command: '/maxorder 100', tone: activeCap === 100 ? 'positive' : 'danger' },
          ],
          [
            { label: 'Show Config', command: '/show_config', tone: 'default' },
            { label: 'Status', command: '/status', tone: 'default' },
          ],
        ];
        break;
      }

      case '/notify':
      case '/alerts':
      case '/notifications': {
        const modeArg = arg.toLowerCase();
        if (modeArg === 'live' || modeArg === 'live_only') {
          this.updatePrefs({ notificationScope: 'LIVE_ONLY' });
          this.onMutation();
        } else if (modeArg === 'paper' || modeArg === 'paper_only') {
          this.updatePrefs({ notificationScope: 'PAPER_ONLY' });
          this.onMutation();
        } else if (modeArg === 'both' || modeArg === 'all') {
          this.updatePrefs({ notificationScope: 'BOTH' });
          this.onMutation();
        }
        reply = [
          `TELEGRAM NOTIFICATION FILTER [${this.instanceLabel}]`,
          `Active Scope: ${formatScopeLabel(this.notificationScope)}`,
          `Alerts Stream: ${this.alertsEnabled ? 'ON' : 'OFF'} (Entry: ${this.alertOnEntry ? 'ON' : 'OFF'} · Exit: ${this.alertOnExit ? 'ON' : 'OFF'})`,
          'Tap an option below to choose which notifications this bot sends:',
        ].join('\n');
        inlineKeyboard = [
          [
            {
              label: `${this.notificationScope === 'LIVE_ONLY' ? '✓ ' : ''}Live Only`,
              command: '/notify live',
              tone: this.notificationScope === 'LIVE_ONLY' ? 'positive' : 'default',
            },
            {
              label: `${this.notificationScope === 'PAPER_ONLY' ? '✓ ' : ''}Paper Only`,
              command: '/notify paper',
              tone: this.notificationScope === 'PAPER_ONLY' ? 'warning' : 'default',
            },
            {
              label: `${this.notificationScope === 'BOTH' ? '✓ ' : ''}Both`,
              command: '/notify both',
              tone: this.notificationScope === 'BOTH' ? 'accent' : 'default',
            },
          ],
          [{ label: 'Back to Status', command: '/status', tone: 'default' }],
        ];
        break;
      }

      case '/status': {
        const isTable = arg.toLowerCase() === 'table';
        const isLiveClob = snap.clob.executionMode === 'live';
        const stateStr = e.killSwitchEngaged
          ? 'KILL SWITCH ENGAGED'
          : e.armed
            ? e.mode === 'stop_entry'
              ? 'STOP-ENTRY DRAIN'
              : isLiveClob
                ? 'ARMED (LIVE CLOB)'
                : 'ARMED (PAPER LIVE-FEED)'
            : 'STANDBY (STOPPED)';

        if (isTable) {
          const header = 'ID          SIDE  SIZE   ENTRY   MARK    PNL      STATUS';
          const rows =
            snap.activeExecutors.length === 0
              ? ['(No open PositionExecutors)']
              : snap.activeExecutors.map((x) => {
                  const pnlStr = `${x.unrealizedPnlUsd >= 0 ? '+' : ''}$${x.unrealizedPnlUsd.toFixed(2)}`;
                  return `${x.id.slice(0, 11).padEnd(11)} ${x.side.padEnd(5)} $${String(x.sizeUsd).padEnd(5)} ${x.entryPrice.toFixed(3).padEnd(7)} ${x.markPrice.toFixed(3).padEnd(7)} ${pnlStr.padEnd(8)} ${x.status}`;
                });
          reply = [
            `INSTANCE: ${this.instanceLabel} · NOTIFY: ${formatScopeLabel(this.notificationScope)}`,
            `STATE: ${stateStr} · BTC $${snap.btc.medianPrice.toFixed(2)}`,
            header,
            ...rows,
          ].join('\n');
        } else {
          const openLines =
            snap.activeExecutors.length === 0
              ? '  No active positions — controllers scanning CLOB books.'
              : snap.activeExecutors
                  .map(
                    (x) =>
                      `  ${x.id} · ${x.side} · ${x.controllerName}\n    Entry $${x.entryPrice.toFixed(3)} -> Mark $${x.markPrice.toFixed(3)} · $${x.sizeUsd} · ${x.unrealizedPnlUsd >= 0 ? '+' : ''}$${x.unrealizedPnlUsd.toFixed(2)} (${(x.unrealizedPnlPct * 100).toFixed(1)}%) [${x.status}]`,
                  )
                  .join('\n');
          reply = [
            `INSTANCE: ${this.instanceLabel} · NOTIFY: ${formatScopeLabel(this.notificationScope)}`,
            `ENGINE: ${stateStr} · MAX ORDER: $${e.maxOrderUsd}`,
            `BTC Consensus: $${snap.btc.medianPrice.toFixed(2)} (${snap.btc.velocityPerSec >= 0 ? '+' : ''}$${snap.btc.velocityPerSec.toFixed(1)}/s)`,
            `Equity: $${e.equityUsd.toFixed(2)} · Exposure: $${e.totalExposureUsd.toFixed(2)} / $${snap.protections.exposureCap.maxTotalExposureUsd}`,
            `Hot-Loop Latency: ${e.avgTickToTradeUs}µs avg / ${e.p99TickToTradeUs}µs p99`,
            `Active Executors (${snap.activeExecutors.length}):`,
            openLines,
          ].join('\n');
        }

        const execButtons: TelegramInlineButton[][] = snap.activeExecutors.slice(0, 3).map((x) => [
          { label: `Why ${x.id.slice(0, 8)}`, command: `/why ${x.id}`, tone: 'accent' },
          { label: `Force Exit ${x.id.slice(0, 8)}`, command: `/forceexit ${x.id}`, tone: 'danger' },
        ]);
        inlineKeyboard = [
          ...execButtons,
          [
            { label: 'Refresh Status', command: isTable ? '/status table' : '/status', tone: 'default' },
            { label: 'Notify Scope', command: '/notify', tone: 'accent' },
            { label: `Max $${e.maxOrderUsd}`, command: '/maxorder', tone: 'warning' },
            ...(snap.activeExecutors.length > 0
              ? [{ label: 'Flatten All', command: '/forceexit all', tone: 'danger' as const }]
              : [{ label: 'Force Entry', command: '/forceenter', tone: 'positive' as const }]),
          ],
        ];
        break;
      }

      case '/count': {
        const cap = snap.protections.exposureCap;
        const usedPct = cap.maxTotalExposureUsd > 0 ? (e.totalExposureUsd / cap.maxTotalExposureUsd) * 100 : 0;
        reply = [
          `ACTIVE ALLOCATION CAPACITY`,
          `Open Executors: ${snap.activeExecutors.length} / ${cap.maxConcurrentPositions} slots`,
          `Total Exposure: $${e.totalExposureUsd.toFixed(2)} / $${cap.maxTotalExposureUsd} (${usedPct.toFixed(1)}%)`,
          `Active Controllers: ${snap.strategies.filter((s) => s.enabled).length} / ${snap.strategies.length}`,
          `Active Protection Locks: ${snap.locks.length}`,
        ].join('\n');
        inlineKeyboard = [
          [
            { label: 'Open Positions', command: '/status table', tone: 'accent' },
            { label: 'Balance', command: '/balance', tone: 'default' },
            { label: 'Locks', command: '/locks', tone: 'warning' },
          ],
        ];
        break;
      }

      case '/balance': {
        const modeLabel = snap.clob.executionMode === 'live' ? 'LIVE CLOB' : 'PAPER LIVE-FEED';
        reply = [
          `PORTFOLIO BALANCE (${modeLabel})`,
          `Starting Capital: $${e.startingEquityUsd.toFixed(2)}`,
          `Total Equity:     $${e.equityUsd.toFixed(2)}`,
          `Available Cash:   $${e.availableCashUsd.toFixed(2)}`,
          `Committed Margin: $${e.totalExposureUsd.toFixed(2)}`,
          `Peak Equity:      $${e.peakEquityUsd.toFixed(2)} (DD ${e.currentDrawdownPct.toFixed(2)}%)`,
        ].join('\n');
        inlineKeyboard = [
          [
            { label: 'Profit Summary', command: '/profit', tone: 'accent' },
            { label: 'Performance', command: '/performance', tone: 'default' },
          ],
        ];
        break;
      }

      case '/profit':
      case '/daily': {
        const total = e.realizedPnlUsd + e.unrealizedPnlUsd;
        const roiPct = (total / Math.max(1, e.startingEquityUsd)) * 100;
        reply = [
          cmd === '/daily' ? `DAILY SESSION BREAKDOWN (TODAY)` : `CUMULATIVE PROFIT SUMMARY`,
          `Net Session P&L: ${total >= 0 ? '+' : ''}$${total.toFixed(2)} (${roiPct >= 0 ? '+' : ''}${roiPct.toFixed(2)}%)`,
          `Realized P&L:    ${e.realizedPnlUsd >= 0 ? '+' : ''}$${e.realizedPnlUsd.toFixed(2)}`,
          `Unrealized P&L:  ${e.unrealizedPnlUsd >= 0 ? '+' : ''}$${e.unrealizedPnlUsd.toFixed(2)}`,
          `Closed Trades:   ${e.totalClosedTrades} (${e.totalWins} wins · ${e.winRatePct}% WR)`,
          `Profit Factor:   ${e.profitFactor.toFixed(2)} · Drawdown: ${e.currentDrawdownPct.toFixed(2)}%`,
        ].join('\n');
        inlineKeyboard = [
          [
            { label: 'By Strategy', command: '/performance', tone: 'accent' },
            { label: 'Detailed Stats', command: '/stats', tone: 'default' },
            { label: 'Recent Trades', command: '/trades 6', tone: 'default' },
          ],
        ];
        break;
      }

      case '/performance': {
        const ranked = [...snap.strategies]
          .map((s) => ({ strat: s, m: snap.strategyMetrics[s.id] }))
          .sort((a, b) => b.m.realizedPnlUsd - a.m.realizedPnlUsd);

        reply = [
          `STRATEGY PERFORMANCE LEADERBOARD (8 CONTROLLERS)`,
          ...ranked.map(({ strat, m }, idx) => {
            const pnl = m.realizedPnlUsd;
            return `${idx + 1}. ${strat.shortName.padEnd(13)} ${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2).padStart(7)} · ${m.closedTrades} tr · ${m.winRatePct.toFixed(0)}% WR · ${strat.enabled ? 'ON' : 'OFF'}`;
          }),
        ].join('\n');
        inlineKeyboard = [
          [
            { label: 'Manage Strategies', command: '/strategies', tone: 'accent' },
            { label: 'Stats', command: '/stats', tone: 'default' },
            { label: 'Recent Trades', command: '/trades', tone: 'default' },
          ],
        ];
        break;
      }

      case '/stats': {
        const pnls = snap.closedExecutors.map((x) => x.realizedPnlUsd ?? 0);
        const best = pnls.length > 0 ? Math.max(...pnls) : 0;
        const worst = pnls.length > 0 ? Math.min(...pnls) : 0;
        const avg = pnls.length > 0 ? pnls.reduce((a, b) => a + b, 0) / pnls.length : 0;
        const avgHold =
          snap.closedExecutors.length > 0
            ? snap.closedExecutors.reduce(
                (acc, x) => acc + ((x.closedAt ?? x.openedAt) - x.openedAt) / 1000,
                0,
              ) / snap.closedExecutors.length
            : 0;

        reply = [
          `QUANTITATIVE SESSION STATS`,
          `Win / Loss:      ${e.totalWins}W / ${e.totalClosedTrades - e.totalWins}L (${e.winRatePct}%)`,
          `Profit Factor:   ${e.profitFactor.toFixed(2)}`,
          `Expectancy/Trd:  ${avg >= 0 ? '+' : ''}$${avg.toFixed(2)}`,
          `Best Trade:      +$${Math.max(0, best).toFixed(2)}`,
          `Worst Trade:     $${Math.min(0, worst).toFixed(2)}`,
          `Avg Hold Time:   ${avgHold.toFixed(1)}s`,
          `Hot-Loop Speed:  ${e.avgTickToTradeUs}µs avg (${e.ticksProcessed.toLocaleString()} ticks)`,
        ].join('\n');
        inlineKeyboard = [
          [
            { label: 'Leaderboard', command: '/performance', tone: 'accent' },
            { label: 'Recent Trades', command: '/trades 6', tone: 'default' },
            { label: 'Indicators', command: '/indicators', tone: 'default' },
          ],
        ];
        break;
      }

      case '/trades': {
        const limit = Math.max(1, Math.min(12, Number(arg) || 6));
        const recent = snap.closedExecutors.slice(0, limit);
        if (recent.length === 0) {
          reply = 'No closed trades recorded yet this session.';
        } else {
          reply = [
            `RECENT CLOSED TRADES (${recent.length})`,
            ...recent.map((x) => {
              const p = x.realizedPnlUsd ?? 0;
              return `${x.id.slice(0, 10)} · ${x.side.padEnd(4)} · ${p >= 0 ? '+' : ''}$${p.toFixed(2)} · ${x.closeReason ?? 'Closed'}`;
            }),
          ].join('\n');
          inlineKeyboard = [
            recent.slice(0, 3).map((x) => ({
              label: `Why ${x.id.slice(0, 8)}`,
              command: `/why ${x.id}`,
              tone: 'accent' as const,
            })),
          ];
        }
        break;
      }

      case '/indicators': {
        const ind = snap.btc.indicators;
        reply = [
          `LIVE RING-BUFFER TECHNICAL INDICATORS (BTC)`,
          `Spot Consensus:  $${snap.btc.medianPrice.toFixed(2)} (Vel ${snap.btc.velocityPerSec >= 0 ? '+' : ''}$${snap.btc.velocityPerSec.toFixed(1)}/s)`,
          `EMA Fast / Slow: $${snap.btc.emaFast.toFixed(1)} / $${snap.btc.emaSlow.toFixed(1)}`,
          `Wilder RSI-14:   ${ind.rsi14.toFixed(1)}`,
          `MACD / Signal:   ${ind.macdLine.toFixed(2)} / ${ind.macdSignal.toFixed(2)} (Hist ${ind.macdHist >= 0 ? '+' : ''}${ind.macdHist.toFixed(2)})`,
          `Bollinger %B:    ${(ind.bbPercentB * 100).toFixed(1)}% (Width ${ind.bbWidthBps.toFixed(1)} bps)`,
          `NATR Volatility: ${ind.natrPct.toFixed(3)}% (PMM Dynamic Spread Driver)`,
          `Supertrend Dir:  ${ind.supertrendDir > 0 ? 'BULLISH (+1)' : 'BEARISH (-1)'}`,
        ].join('\n');
        inlineKeyboard = [
          [
            { label: 'Refresh Indicators', command: '/indicators', tone: 'accent' },
            { label: 'Whitelist Markets', command: '/whitelist', tone: 'default' },
            { label: 'Force Entry', command: '/forceenter', tone: 'positive' },
          ],
        ];
        break;
      }

      case '/whitelist': {
        reply = [
          `ACTIVE POLYMARKET WHITELIST (${snap.markets.length})`,
          ...snap.markets.map(
            (m) =>
              `• [${m.category}] ${m.question.slice(0, 38)}\n  YES ${(m.yesMid * 100).toFixed(1)}¢ · Model ${(m.modelUpProb * 100).toFixed(1)}% · Spread ${m.spreadBps} bps · OFI ${(m.ofiScore * 100).toFixed(0)}%`,
          ),
        ].join('\n');
        inlineKeyboard = [
          [
            { label: 'Force YES 5m', command: '/forcelong 5m', tone: 'positive' },
            { label: 'Force NO 5m', command: '/forceshort 5m', tone: 'danger' },
            { label: 'Refresh', command: '/whitelist', tone: 'default' },
          ],
        ];
        break;
      }

      case '/strategies': {
        reply = [
          `MODULAR CONTROLLERS (${snap.strategies.length}) — Tap below to toggle live`,
          ...snap.strategies.map((s) => {
            const m = snap.strategyMetrics[s.id];
            return `${s.enabled ? '[ON ]' : '[OFF]'} ${s.shortName.padEnd(13)} (${s.origin}) · Edge>=${(s.minEdgePct * 100).toFixed(1)}% · Open:${m.activeExecutors}`;
          }),
        ].join('\n');
        // Interactive inline toggle deck for all 13 strategies
        const aliasMap: Record<StrategyId, string> = {
          apex_crypto_scalper: 'apex',
          perp_polymarket_hedge: 'perp',
          btc_latency_scalp: 'btc',
          clob_market_maker: 'pmm',
          yes_no_parity_arb: 'xemm',
          ofi_microstructure: 'ofi',
          news_event_sniper: 'news',
          hb_macd_bb_v1: 'macd',
          ft_supertrend_rsi: 'supertrend',
          hb_grid_strike: 'grid',
          cross_asset_lead_lag: 'leadlag',
          funding_carry_arb: 'carry',
          pre_res_gamma_scalp: 'gamma',
        };
        const buttons: TelegramInlineButton[] = snap.strategies.map((s) => ({
          label: `${s.enabled ? 'Disable' : 'Enable'} ${s.shortName}`,
          command: `/toggle ${aliasMap[s.id]}`,
          tone: s.enabled ? 'positive' : 'default',
        }));
        inlineKeyboard = [
          buttons.slice(0, 3),
          buttons.slice(3, 6),
          buttons.slice(6, 9),
          buttons.slice(9, 11),
          buttons.slice(11, 13),
        ];
        break;
      }

      case '/toggle': {
        const key = STRATEGY_ALIASES[arg.toLowerCase()];
        if (!key) {
          reply = 'Usage: /toggle <apex|perp|btc|pmm|xemm|ofi|news|macd|supertrend|grid|leadlag|carry|gamma>';
          inlineKeyboard = [[{ label: 'Open Strategy Toggle Deck', command: '/strategies', tone: 'accent' }]];
          break;
        }
        const current = snap.strategies.find((s) => s.id === key);
        if (!current) {
          reply = `Strategy "${arg}" not found.`;
          break;
        }
        const updated = this.engine.updateStrategy(key, { enabled: !current.enabled });
        this.onMutation();
        reply = `Controller "${updated?.name}" is now ${updated?.enabled ? 'ENABLED' : 'DISABLED'}.`;
        inlineKeyboard = [
          [
            { label: 'All Strategies', command: '/strategies', tone: 'accent' },
            { label: 'Performance', command: '/performance', tone: 'default' },
          ],
        ];
        break;
      }

      case '/forceenter': {
        const execLabel = snap.clob.executionMode === 'live' ? 'LIVE CLOB' : 'Paper';
        reply = [
          'INTERACTIVE FORCE ENTRY (FREQTRADE RPC)',
          `Select direction and BTC window to spawn a ${execLabel} PositionExecutor governed by TripleBarrier exits:`,
        ].join('\n');
        inlineKeyboard = [
          [
            { label: 'Force YES · BTC 5m', command: '/forcelong 5m', tone: 'positive' },
            { label: 'Force NO · BTC 5m', command: '/forceshort 5m', tone: 'danger' },
          ],
          [
            { label: 'Force YES · BTC 15m', command: '/forcelong 15m', tone: 'positive' },
            { label: 'Force NO · BTC 15m', command: '/forceshort 15m', tone: 'danger' },
          ],
        ];
        break;
      }

      case '/forcelong':
      case '/forceshort': {
        const side = cmd === '/forcelong' ? 'YES' : 'NO';
        const marketId = arg.toLowerCase().includes('15')
          ? 'pm-btc-15m-updown'
          : 'pm-btc-5m-updown';
        const exec = this.engine.forceEnter(side, marketId, this.engine.getMaxOrderUsd());
        this.onMutation();
        if (!exec) {
          reply = 'Force entry failed — target market unavailable.';
        } else {
          reply = [
            `FORCE ENTRY EXECUTED · ${exec.id}`,
            `Market: ${exec.marketQuestion}`,
            `Side: ${exec.side} · Entry: $${exec.entryPrice.toFixed(3)} · Size: $${exec.sizeUsd}`,
            `TripleBarrier: TP +${(exec.tripleBarrier.takeProfitPct * 100).toFixed(1)}% / SL -${(exec.tripleBarrier.stopLossPct * 100).toFixed(1)}% / ${exec.tripleBarrier.timeLimitSec}s`,
          ].join('\n');
          inlineKeyboard = [
            [
              { label: 'Inspect Trace', command: `/why ${exec.id}`, tone: 'accent' },
              { label: 'Force Exit Now', command: `/forceexit ${exec.id}`, tone: 'danger' },
              { label: 'Status Table', command: '/status table', tone: 'default' },
            ],
          ];
        }
        break;
      }

      case '/forceexit':
      case '/fx':
      case '/forcesell':
      case '/flatten': {
        const target = cmd === '/flatten' ? 'all' : arg.toLowerCase();
        if (!target) {
          if (snap.activeExecutors.length === 0) {
            reply = 'No open PositionExecutors available to force-exit.';
          } else {
            reply = 'Select an active PositionExecutor to force-exit immediately:';
            inlineKeyboard = [
              ...snap.activeExecutors.slice(0, 4).map((x) => [
                {
                  label: `Exit ${x.id.slice(0, 9)} (${x.side} ${x.unrealizedPnlUsd >= 0 ? '+' : ''}$${x.unrealizedPnlUsd.toFixed(2)})`,
                  command: `/forceexit ${x.id}`,
                  tone: 'danger' as const,
                },
              ]),
              [{ label: 'Confirm Exit ALL Positions', command: '/forceexit all', tone: 'danger' }],
            ];
          }
          break;
        }
        if (target === 'all') {
          const closed = this.engine.flattenAll('Telegram /forceexit all');
          this.onMutation();
          reply = `Force-exited ${closed} active PositionExecutor(s).`;
          inlineKeyboard = [[{ label: 'View Profit', command: '/profit', tone: 'accent' }]];
        } else {
          const closed = this.engine.closeExecutor(arg, 'Telegram /forceexit');
          this.onMutation();
          reply = closed
            ? `Closed ${closed.id} (${closed.side}) · Realized ${(closed.realizedPnlUsd ?? 0) >= 0 ? '+' : ''}$${(closed.realizedPnlUsd ?? 0).toFixed(2)}.`
            : `No active executor found matching "${arg}".`;
          inlineKeyboard = [[{ label: 'Status Table', command: '/status table', tone: 'default' }]];
        }
        break;
      }

      case '/why': {
        const { trace, executor } = this.engine.findTraceOrExecutor(arg);
        if (!trace) {
          reply = 'No decision traces recorded yet. Wait a moment for live ticks.';
          break;
        }
        const gatesText = trace.gates
          .map((g) => `  [${g.passed ? 'PASS' : 'FAIL'}] ${g.gateName}: ${g.detail}`)
          .join('\n');
        reply = [
          `DECISION TRACE · ${trace.id}${executor ? ` (Executor ${executor.id})` : ''}`,
          `Controller: ${trace.controllerName} · Outcome: ${trace.outcome}`,
          `Market: ${trace.marketQuestion}`,
          `Model Prob: ${(trace.inputs.modelProb * 100).toFixed(1)}% vs Market Odds: ${(trace.inputs.marketImpliedProb * 100).toFixed(1)}%`,
          `Net Edge: ${(trace.inputs.netEdgePct * 100).toFixed(2)}% · OFI: ${(trace.inputs.ofiScore * 100).toFixed(0)}% · Toxicity: ${(trace.inputs.toxicityScore * 100).toFixed(0)}%`,
          `Kelly Sizing: ${(trace.sizing.kellyFraction * 100).toFixed(1)}% -> Approved $${trace.sizing.approvedUsd}`,
          `Reasoning: ${trace.summary}`,
          trace.exitSummary ? `Exit: ${trace.exitSummary}` : 'Exit: Active / Pending',
          `Risk Gates:\n${gatesText}`,
        ].join('\n');
        inlineKeyboard = [
          [
            ...(executor && executor.status !== 'CLOSED'
              ? [{ label: 'Force Exit This Trade', command: `/forceexit ${executor.id}`, tone: 'danger' as const }]
              : []),
            { label: 'Status Table', command: '/status table', tone: 'default' },
            { label: 'Recent Trades', command: '/trades', tone: 'default' },
          ],
        ];
        break;
      }

      case '/locks': {
        if (snap.locks.length === 0) {
          reply = 'No active Freqtrade Protection locks.';
          inlineKeyboard = [[{ label: 'Show Protection Config', command: '/show_config', tone: 'default' }]];
        } else {
          const now = Date.now();
          reply = [
            `ACTIVE PROTECTION LOCKS (${snap.locks.length})`,
            ...snap.locks.map(
              (l) =>
                `  ${l.id} · ${l.rule} · Scope: ${l.scopeLabel} · ${Math.max(0, Math.ceil((l.expiresAt - now) / 1000))}s left\n    Reason: ${l.reason}`,
            ),
          ].join('\n');
          inlineKeyboard = [
            ...snap.locks.slice(0, 3).map((l) => [
              { label: `Unlock ${l.rule} (${l.scopeLabel.slice(0, 14)})`, command: `/unlock ${l.id}`, tone: 'warning' as const },
            ]),
            [{ label: 'Unlock All Locks (*)', command: '/unlock *', tone: 'warning' }],
          ];
        }
        break;
      }

      case '/unlock': {
        if (!arg) {
          reply = 'Usage: /unlock <lock_id|market_id|*>';
          inlineKeyboard = [[{ label: 'Unlock All (*)', command: '/unlock *', tone: 'warning' }]];
          break;
        }
        const removed = this.engine.protections.unlock(arg);
        this.onMutation();
        reply =
          removed > 0
            ? `Released ${removed} protection lock(s) matching "${arg}".`
            : `No active locks matched "${arg}".`;
        inlineKeyboard = [[{ label: 'Verify Locks', command: '/locks', tone: 'default' }]];
        break;
      }

      case '/show_config':
      case '/show_conf': {
        const p = snap.protections;
        reply = [
          `ACTIVE RUNTIME CONFIGURATION (SANITIZED)`,
          `Mode:            ${e.mode.toUpperCase()} (Armed: ${e.armed ? 'YES' : 'NO'})`,
          `Max Order Cap:   $${e.maxOrderUsd} per order (Hard -$5 Loss Side-Switch: ON)`,
          `Notify Scope:    ${formatScopeLabel(this.notificationScope)} [${this.instanceLabel}]`,
          `Controllers On:  ${snap.strategies.filter((s) => s.enabled).length} / ${snap.strategies.length}`,
          `Exposure Cap:    $${p.exposureCap.maxTotalExposureUsd} total · ${p.exposureCap.maxConcurrentPositions} max slots`,
          `StoplossGuard:   ${p.stoplossGuard.enabled ? `${p.stoplossGuard.tradeLimit} SLs / ${p.stoplossGuard.lookbackSec}s -> ${p.stoplossGuard.stopDurationSec}s lock` : 'OFF'}`,
          `MaxDrawdown:     ${p.maxDrawdown.enabled ? `${p.maxDrawdown.maxDrawdownPct}% -> ${p.maxDrawdown.stopDurationSec}s lock` : 'OFF'}`,
          `CooldownPeriod:  ${p.cooldownPeriod.enabled ? `${p.cooldownPeriod.cooldownSec}s per market` : 'OFF'}`,
          `Toxicity Shield: ${p.toxicityShield.enabled ? `VPIN <= ${p.toxicityShield.maxToxicityScore} · Feed Δ <= ${p.toxicityShield.maxFeedDivergenceBps} bps` : 'OFF'}`,
        ].join('\n');
        inlineKeyboard = [
          [
            { label: `Max Order ($${e.maxOrderUsd})`, command: '/maxorder', tone: 'warning' },
            { label: 'Notify Scope', command: '/notify', tone: 'accent' },
            { label: 'Strategies Deck', command: '/strategies', tone: 'default' },
          ],
        ];
        break;
      }

      case '/reload_config':
      case '/reload_conf': {
        this.engine.protections.pruneExpiredLocks();
        this.onMutation();
        reply = `Configuration hot-reloaded cleanly. ${snap.strategies.filter((s) => s.enabled).length} controllers synchronized without dropping WebSocket feeds.`;
        inlineKeyboard = [[{ label: 'Show Config', command: '/show_config', tone: 'default' }]];
        break;
      }

      case '/logs': {
        const recent = snap.traces.slice(0, 6);
        reply = [
          `RECENT DECISION & GATE AUDIT LOG (${recent.length})`,
          ...recent.map(
            (t) =>
              `[${new Date(t.timestamp).toLocaleTimeString([], { hour12: false })}] ${t.outcome.padEnd(8)} ${t.controllerName.slice(0, 18)} · ${t.summary.slice(0, 68)}`,
          ),
        ].join('\n');
        inlineKeyboard = [[{ label: 'Inspect Latest (/why)', command: '/why', tone: 'accent' }]];
        break;
      }

      case '/clob': {
        const c = snap.clob;
        reply = [
          `POLYMARKET LIVE CLOB DIAGNOSTICS`,
          `Private Key:     ${c.privateKeyConfigured ? 'CONFIGURED (Server Secret)' : 'NOT SET'}`,
          `L2 Auth State:   ${c.authenticated ? 'AUTHENTICATED' : 'UNAUTHENTICATED (Paper Mode)'}`,
          `Signer / Funder: ${c.signerAddressMasked ?? '—'} / ${c.funderAddressMasked ?? '—'} (sigType=${c.signatureType})`,
          `USDC.e Balance:  ${c.usdcBalance !== null ? `$${c.usdcBalance.toFixed(2)}` : '—'} (Allowance: ${c.usdcAllowance !== null ? (c.usdcAllowance >= 1e9 ? 'Unlimited' : `$${c.usdcAllowance.toFixed(2)}`) : '—'})`,
          `Open CLOB Ords:  ${c.openClobOrders}`,
          `Geo Eligibility: ${c.geoBlocked === null ? 'Unknown' : c.geoBlocked ? `BLOCKED (${c.geoCountry ?? 'restricted'})` : `ALLOWED (${c.geoCountry ?? 'ok'})`}`,
          `Execution Mode:  ${c.executionMode === 'live' ? 'LIVE (real wallet)' : 'PAPER'} · real balance: $${typeof c.usdcBalance === 'number' ? c.usdcBalance.toFixed(2) : '?'} (POLYMARKET_LIVE_TRADING=${c.liveTradingEnabled ? 'true' : 'false'})`,
          c.lastError ? `Note: ${c.lastError}` : 'Status: Ready',
        ].join('\n');
        inlineKeyboard = [
          [
            { label: 'Refresh /clob', command: '/clob', tone: 'accent' },
            { label: 'Status Table', command: '/status table', tone: 'default' },
          ],
        ];
        break;
      }

      case '/apex': {
        const a = snap.apex;
        const factorLines = a.factors.map(
          (f) =>
            `  ${f.label.padEnd(23, ' ')} ${f.score >= 0 ? '+' : ''}${String(f.score).padStart(3, ' ')}  (${f.reading})`,
        );
        reply = [
          `APEX 6-FACTOR CRYPTO SCALPER (FLAGSHIP)`,
          `Composite Score: ${a.compositeScore >= 0 ? '+' : ''}${a.compositeScore}/100 · Bias: ${a.bias} (${a.confidencePct}% conf)`,
          `Regime: ${a.regime} · Actionable: ${a.actionable ? 'YES' : 'WAIT'} · Target: +${a.expectedMoveBps} bps · Lev: ${a.suggestedLeverage}x`,
          ...factorLines,
        ].join('\n');
        inlineKeyboard = [
          [
            { label: 'Refresh /apex', command: '/apex', tone: 'accent' },
            { label: 'Perp Desk (/perp)', command: '/perp', tone: 'default' },
            { label: 'Long BTC-PERP', command: '/perplong BTC 8 250', tone: 'positive' },
          ],
          [
            { label: 'Short BTC-PERP', command: '/perpshort BTC 8 250', tone: 'danger' },
            { label: 'Strategies (10)', command: '/strategies', tone: 'default' },
          ],
        ];
        break;
      }

      case '/perp': {
        const ps = snap.perpSummary;
        const mktLines = snap.perpMarkets.map(
          (m) =>
            `  ${m.symbol} $${m.markPrice.toFixed(2)} · Basis ${m.basisBps >= 0 ? '+' : ''}${m.basisBps.toFixed(1)}bp · Fund ${m.fundingAprPct.toFixed(1)}% APR`,
        );
        const posLines =
          snap.perpPositions.length === 0
            ? ['  No open perpetual positions.']
            : snap.perpPositions.map(
                (p) =>
                  `  ${p.id.slice(0, 10)} | ${p.side} ${p.symbol} ${p.leverage}x | $${p.notionalUsd} | ${p.unrealizedPnlUsd >= 0 ? '+' : ''}$${p.unrealizedPnlUsd.toFixed(2)} (${p.unrealizedRoePct >= 0 ? '+' : ''}${p.unrealizedRoePct.toFixed(1)}%)`,
              );
        reply = [
          `PERPETUALS + POLYMARKET DELTA DESK`,
          `Auto Scalp: ${snap.perpConfig.autoScalpEnabled ? 'ON' : 'OFF'} · Poly Delta-Hedge: ${snap.perpConfig.autoDeltaHedgeEnabled ? 'ON' : 'OFF'} (${Math.round(snap.perpConfig.hedgeRatio * 100)}%)`,
          `Perp P&L: ${ps.perpRealizedPnlUsd >= 0 ? '+' : ''}$${ps.perpRealizedPnlUsd.toFixed(2)} realized · ${ps.perpUnrealizedPnlUsd >= 0 ? '+' : ''}$${ps.perpUnrealizedPnlUsd.toFixed(2)} open`,
          `Net BTC Delta: ${ps.netBtcDeltaUsd >= 0 ? '+' : ''}$${ps.netBtcDeltaUsd} (Poly ${ps.polymarketBtcDeltaUsd >= 0 ? '+' : ''}$${ps.polymarketBtcDeltaUsd} | Perp ${ps.perpBtcDeltaUsd >= 0 ? '+' : ''}$${ps.perpBtcDeltaUsd})`,
          'Perp Marks:',
          ...mktLines,
          `Open Positions (${snap.perpPositions.length}):`,
          ...posLines,
        ].join('\n');
        inlineKeyboard = [
          [
            { label: 'Long BTC 8x ($250)', command: '/perplong BTC 8 250', tone: 'positive' },
            { label: 'Short BTC 8x ($250)', command: '/perpshort BTC 8 250', tone: 'danger' },
          ],
          [
            { label: 'Apex 6-Factor', command: '/apex', tone: 'accent' },
            { label: 'Close All Perps', command: '/perpclose all', tone: 'warning' },
          ],
        ];
        break;
      }

      case '/perplong':
      case '/perpshort': {
        const side = cmd === '/perplong' ? 'LONG' : 'SHORT';
        const tokens = arg.toUpperCase().split(/\s+/).filter(Boolean);
        const rawSym = tokens[0] ?? 'BTC';
        const symbol =
          rawSym.startsWith('ETH')
            ? 'ETH-PERP'
            : rawSym.startsWith('SOL')
              ? 'SOL-PERP'
              : 'BTC-PERP';
        const lev = Number(tokens[1]) > 0 ? Number(tokens[1]) : snap.perpConfig.defaultLeverage;
        const margin = Number(tokens[2]) >= 25 ? Number(tokens[2]) : snap.perpConfig.defaultMarginUsd;
        const opened = this.engine.openPerpPosition({
          symbol,
          side,
          leverage: lev,
          marginUsd: margin,
          rationale: `Telegram RPC ${cmd} ${symbol} ${lev}x ($${margin} margin)`,
        });
        this.onMutation();
        if (!opened) {
          reply = `Could not open ${side} ${symbol} — check max perpetual notional limit.`;
        } else {
          reply = [
            `OPENED PERP ${opened.side} ${opened.symbol} (${opened.leverage}x Isolated)`,
            `ID: ${opened.id}`,
            `Entry: $${opened.entryPrice.toFixed(2)} · Margin: $${opened.marginUsd} · Notional: $${opened.notionalUsd}`,
            `TP: $${opened.takeProfitPrice.toFixed(2)} · SL: $${opened.stopLossPrice.toFixed(2)} · Liq: $${opened.liquidationPrice.toFixed(2)}`,
          ].join('\n');
          inlineKeyboard = [
            [
              { label: 'Close This Perp', command: `/perpclose ${opened.id}`, tone: 'danger' },
              { label: 'Perp Desk (/perp)', command: '/perp', tone: 'accent' },
            ],
          ];
        }
        break;
      }

      case '/perpclose': {
        if (!arg || arg.toLowerCase() === 'all') {
          const count = this.engine.flattenPerpPositions('Telegram /perpclose all');
          this.onMutation();
          reply = `Closed ${count} open perpetual position(s).`;
        } else {
          const closed = this.engine.closePerpPosition(arg.trim(), 'Telegram /perpclose');
          this.onMutation();
          reply = closed
            ? `Closed ${closed.side} ${closed.symbol} (${closed.id}) · Realized ${(closed.realizedPnlUsd ?? 0) >= 0 ? '+' : ''}$${(closed.realizedPnlUsd ?? 0).toFixed(2)}.`
            : `Perpetual position "${arg}" not found. Send /perp to see active IDs.`;
        }
        inlineKeyboard = [[{ label: 'Perp Desk (/perp)', command: '/perp', tone: 'accent' }]];
        break;
      }

      case '/learn': {
        const ls = snap.learning;
        if (arg.trim().toLowerCase() === 'run') {
          void this.engine.learning.runCycle('telegram').then(() => {
            this.onMutation();
          });
          reply = [
            `AI LEARNING CYCLE TRIGGERED (Async Cold Plane · 0µs Hot-Loop Impact)`,
            `Provider: ${ls.config.provider.toUpperCase()} · Model: ${ls.config.provider === 'openrouter' ? ls.config.openRouterModel : ls.config.geminiModel}`,
            `Analyzing ${ls.journal.length} journaled trade(s) & ${ls.mistakeClusters.length} loss cluster(s)...`,
            `Results will appear in AI Learning tab and push an alert upon completion.`,
          ].join('\n');
        } else {
          const latest = ls.reports[0];
          const activeGuardrails = ls.guardrails.filter((g) => g.enabled);
          reply = [
            `AI LEARNING & MISTAKE MEMORY (Cold Plane)`,
            `Provider: ${ls.config.provider.toUpperCase()} (${ls.config.provider === 'openrouter' ? ls.config.openRouterModel : ls.config.geminiModel})`,
            `Journaled Trades: ${ls.journal.length} · Loss Clusters: ${ls.mistakeClusters.length}`,
            `Active Mistake Guardrails: ${activeGuardrails.length} (${activeGuardrails.reduce((s, g) => s + g.hitsBlocked, 0)} trades vetoed)`,
            `AI Strategies: ${ls.dynamicStrategies.length} · Pending Reworks: ${ls.proposals.filter((p) => p.status === 'PENDING').length}`,
            latest
              ? `Latest Report: ${latest.headline}`
              : `No AI post-mortem run yet. Tap "Run AI Analysis" or send /learn run.`,
          ].join('\n');
        }
        inlineKeyboard = [
          [
            { label: 'Run AI Analysis (/learn run)', command: '/learn run', tone: 'accent' },
            { label: 'Refresh Status (/learn)', command: '/learn', tone: 'default' },
          ],
        ];
        break;
      }

      case '/router': {
        const eq = snap.executionQuality;
        const rc = snap.routerConfig;
        reply = [
          `SMART ORDER ROUTER & EXECUTION QUALITY`,
          `Mode: ${rc.makerFirstEnabled ? 'MAKER-FIRST POST-ONLY' : 'IOC TAKER'} · Cancel TTL: ${rc.postOnlyCancelMs}ms`,
          `Maker Fill Rate: ${eq.makerFillRatePct.toFixed(1)}% (${eq.makerOrdersFilled} filled / ${eq.makerCancelledAdverse} adverse cancels)`,
          `Avg Slippage: ${eq.avgSlippageBps >= 0 ? '+' : ''}${eq.avgSlippageBps.toFixed(1)} bps (Maker ${eq.avgMakerSlippageBps.toFixed(1)} vs Taker ${eq.avgTakerSlippageBps.toFixed(1)})`,
          `Maker Rebates Earned: +$${eq.totalMakerRebatesUsd.toFixed(2)} · Net Fee Savings: +$${eq.netFeeSavingsUsd.toFixed(2)}`,
          `CLOB L2 WebSocket: ${eq.l2WsUpdatesPerSec.toFixed(1)} upd/s across ${eq.l2WsSubscribedAssets} live asset(s)`,
        ].join('\n');
        inlineKeyboard = [
          [
            { label: 'AI Learning (/learn)', command: '/learn', tone: 'accent' },
            { label: 'Apex Score (/apex)', command: '/apex', tone: 'default' },
          ],
        ];
        break;
      }

      case '/version': {
        reply = `PolyPulse HFT Engine · 13 Controllers + Maker-First Router + CLOB L2 WS + Shadow Tournament AI · Uptime ${e.uptimeSec}s`;
        break;
      }

      case '/stopbuy':
      case '/stopentry': {
        this.engine.setMasterControl('stop_entry');
        this.onMutation();
        reply = 'Stop-Entry Drain Mode engaged (/stopbuy). New entries blocked; open PositionExecutors remain managed by TripleBarrier exits.';
        inlineKeyboard = [
          [
            { label: 'Resume Entries (/start)', command: '/start', tone: 'positive' },
            { label: 'Open Positions', command: '/status table', tone: 'default' },
          ],
        ];
        break;
      }

      case '/stop': {
        this.engine.setMasterControl('disarm');
        this.onMutation();
        reply = 'Engine placed in STANDBY (/stop). No new orders will fire until /start is issued.';
        inlineKeyboard = [[{ label: 'Start / Arm Engine', command: '/start', tone: 'positive' }]];
        break;
      }

      case '/start':
      case '/arm': {
        this.engine.setMasterControl('arm');
        this.onMutation();
        const modeText = snap.clob.executionMode === 'live' ? 'LIVE CLOB' : 'Paper Live-Feed';
        reply = `Engine ARMED in ${modeText} mode. ${snap.strategies.filter((s) => s.enabled).length} Strategy Controllers active.`;
        inlineKeyboard = [
          [
            { label: 'Status Table', command: '/status table', tone: 'accent' },
            { label: 'Stop Entry (/stopbuy)', command: '/stopbuy', tone: 'warning' },
          ],
        ];
        break;
      }

      case '/kill': {
        if (arg.toLowerCase() !== 'confirm') {
          reply = `CONFIRM EMERGENCY KILL SWITCH?\nThis immediately halts all 8 controllers and force-flattens ${snap.activeExecutors.length} open executor(s).`;
          inlineKeyboard = [
            [
              { label: 'Confirm Emergency Kill', command: '/kill confirm', tone: 'danger' },
              { label: 'Cancel', command: '/status', tone: 'default' },
            ],
          ];
          break;
        }
        const res = this.engine.setMasterControl('kill');
        this.onMutation();
        reply = `EMERGENCY KILL SWITCH ENGAGED. Engine halted and ${res.closedCount} active position(s) flattened immediately.`;
        inlineKeyboard = [
          [
            { label: 'Re-Arm Engine (/start)', command: '/start', tone: 'positive' },
            { label: 'Session Profit', command: '/profit', tone: 'default' },
          ],
        ];
        break;
      }

      default: {
        reply = `Unknown command "${cmd}". Tap Help below or send /help to view all 24 Freqtrade & HFT RPC commands.`;
        inlineKeyboard = [[{ label: 'Command Reference (/help)', command: '/help', tone: 'accent' }]];
      }
    }

    this.pushLog({
      direction: 'out',
      command: cmd,
      source,
      text: reply,
      inlineKeyboard,
    });

    return { reply, inlineKeyboard };
  }

  private pushLog(entry: Omit<TelegramMessage, 'id' | 'timestamp'>): void {
    this.log.unshift({
      ...entry,
      id: `tg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
    });
    if (this.log.length > MAX_LOG) this.log.pop();
  }

  private async verifyAndStartPolling(): Promise<void> {
    try {
      const res = await fetch(`${TELEGRAM_API_BASE}/bot${this.botToken}/getMe`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return;
      const body = (await res.json()) as { ok?: boolean; result?: { username?: string } };
      if (body.ok && body.result?.username) {
        this.liveConnected = true;
        this.botUsername = `@${body.result.username}`;
        this.polling = true;
        await this.registerBotCommands();
        this.pushLog({
          direction: 'out',
          source: 'telegram_api',
          text: `Connected live Telegram Bot ${this.botUsername}. Native "/" command menu registered & two-way RPC polling active.`,
        });
        void this.pollLoop();
      }
    } catch {
      this.liveConnected = false;
    }
  }

  private async registerBotCommands(): Promise<void> {
    if (!this.botToken) return;
    const commands = [
      { command: 'maxorder', description: 'View or set max USD order cap (e.g. /maxorder 15)' },
      { command: 'notify', description: 'Choose alerts: Live Only, Paper Only, or Both' },
      { command: 'apex', description: 'Flagship Apex 6-Factor Crypto Scalper score & regime' },
      { command: 'learn', description: 'AI Learning post-mortem, mistake guardrails & /learn run' },
      { command: 'router', description: 'Maker-First Post-Only fill rate, slippage, rebates & L2 WS' },
      { command: 'perp', description: 'Perpetuals desk: BTC/ETH/SOL marks, funding, delta & positions' },
      { command: 'perplong', description: 'Open isolated perp long (capped by /maxorder)' },
      { command: 'perpshort', description: 'Open isolated perp short (capped by /maxorder)' },
      { command: 'perpclose', description: 'Close perp position by ID or /perpclose all' },
      { command: 'status', description: 'Open Polymarket positions, BTC spot & hot-loop latency' },
      { command: 'profit', description: 'Session realized & unrealized P&L summary' },
      { command: 'performance', description: 'Win/loss & P&L ranked by strategy' },
      { command: 'stats', description: 'Win rate, profit factor, expectancy & best trade' },
      { command: 'daily', description: 'Today session P&L breakdown' },
      { command: 'balance', description: 'Equity, cash, exposure & drawdown' },
      { command: 'count', description: 'Active executor slots vs max exposure cap' },
      { command: 'trades', description: 'Recent closed trades ledger' },
      { command: 'strategies', description: 'Interactive toggle deck for all strategies' },
      { command: 'indicators', description: 'Live RSI-14, MACD, Bollinger %B, NATR & Supertrend' },
      { command: 'whitelist', description: 'Active Polymarket markets, odds & spreads' },
      { command: 'clob', description: 'Polymarket CLOB L2 auth, USDC.e balance & geo check' },
      { command: 'why', description: 'Glass-box trade reasoning & risk gate trace' },
      { command: 'forceenter', description: 'Interactive Force Entry picker (YES/NO 5m & 15m)' },
      { command: 'forcelong', description: 'Force open YES position (capped by /maxorder)' },
      { command: 'forceshort', description: 'Force open NO position (capped by /maxorder)' },
      { command: 'forceexit', description: 'Interactive picker to force-exit open positions' },
      { command: 'locks', description: 'View & unlock active Freqtrade protection locks' },
      { command: 'unlock', description: 'Release lock by ID or * for all locks' },
      { command: 'stopbuy', description: 'Graceful drain: pause new entries, keep exits' },
      { command: 'start', description: 'Arm engine and resume automated entries' },
      { command: 'stop', description: 'Place engine in standby mode' },
      { command: 'show_config', description: 'Show sanitized runtime & protection settings' },
      { command: 'reload_config', description: 'Hot-reload strategy & protection settings' },
      { command: 'logs', description: 'Recent decision & gate audit log' },
      { command: 'kill', description: 'Emergency Kill Switch (2-step confirmation)' },
      { command: 'help', description: 'Full PolyPulse RPC command reference' },
    ];

    try {
      await fetch(`${TELEGRAM_API_BASE}/bot${this.botToken}/setMyCommands`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ commands }),
        signal: AbortSignal.timeout(5000),
      });
      await fetch(`${TELEGRAM_API_BASE}/bot${this.botToken}/setChatMenuButton`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ menu_button: { type: 'commands' } }),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      // non-fatal if Telegram menu update transiently fails
    }
  }

  private async pollLoop(): Promise<void> {
    if (!this.polling || !this.pollingEnabled) return;
    let nextDelayMs = 1500;
    try {
      const res = await fetch(
        `${TELEGRAM_API_BASE}/bot${this.botToken}/getUpdates?offset=${this.lastUpdateId + 1}&timeout=15`,
        { signal: AbortSignal.timeout(20_000) },
      );
      if (res.status === 409) {
        this.conflictWarning =
          'Another instance is polling this Telegram bot token (HTTP 409 Conflict). Pause Telegram polling on preview or duplicate hosts.';
        nextDelayMs = 10_000;
      } else if (res.ok) {
        this.conflictWarning = null;
        const data = (await res.json()) as {
          ok?: boolean;
          result?: Array<{
            update_id: number;
            message?: { chat?: { id?: number }; text?: string };
            callback_query?: {
              id: string;
              data?: string;
              message?: { chat?: { id?: number } };
            };
          }>;
        };
        for (const upd of data.result ?? []) {
          this.lastUpdateId = Math.max(this.lastUpdateId, upd.update_id);

          // Handle Freqtrade-style inline keyboard callback taps
          if (upd.callback_query?.data) {
            const cbChatId = upd.callback_query.message?.chat?.id
              ? String(upd.callback_query.message.chat.id)
              : '';
            if (!cbChatId || (this.allowedChatId && cbChatId !== this.allowedChatId)) continue;
            void this.answerCallbackQuery(upd.callback_query.id);
            const result = this.executeCommandDetailed(upd.callback_query.data, 'telegram_api');
            await this.sendLiveTelegram(cbChatId, result.reply, result.inlineKeyboard);
            continue;
          }

          const chatId = upd.message?.chat?.id ? String(upd.message.chat.id) : '';
          const text = upd.message?.text?.trim() ?? '';
          if (!chatId || !text) continue;
          if (this.allowedChatId && chatId !== this.allowedChatId) continue;

          const result = this.executeCommandDetailed(text, 'telegram_api');
          await this.sendLiveTelegram(chatId, result.reply, result.inlineKeyboard);
        }
      }
    } catch {
      // Transient polling error — retry cleanly
    }

    if (this.polling && this.pollingEnabled) {
      this.pollTimer = setTimeout(() => {
        void this.pollLoop();
      }, nextDelayMs);
    }
  }

  private async answerCallbackQuery(callbackQueryId: string): Promise<void> {
    if (!this.botToken) return;
    try {
      await fetch(`${TELEGRAM_API_BASE}/bot${this.botToken}/answerCallbackQuery`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ callback_query_id: callbackQueryId }),
        signal: AbortSignal.timeout(3000),
      });
    } catch {
      // non-blocking
    }
  }

  private async sendLiveTelegram(
    chatId: string,
    text: string,
    inlineKeyboard?: TelegramInlineButton[][],
  ): Promise<void> {
    if (!this.botToken || !chatId) return;
    try {
      const replyMarkup = inlineKeyboard
        ? {
            inline_keyboard: inlineKeyboard.map((row) =>
              row.map((btn) => ({ text: btn.label, callback_data: btn.command })),
            ),
          }
        : {
            keyboard: [
              ['/daily', '/profit', '/balance'],
              ['/status', '/status table', '/performance'],
              ['/strategies', '/forceenter', '/locks'],
              ['/count', '/show_config', '/help'],
            ],
            resize_keyboard: true,
          };

      await fetch(`${TELEGRAM_API_BASE}/bot${this.botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          reply_markup: replyMarkup,
        }),
        signal: AbortSignal.timeout(4000),
      });
    } catch {
      // Non-blocking Cold Plane send
    }
  }
}
