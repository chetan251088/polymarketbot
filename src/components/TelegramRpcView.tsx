import { useState } from 'react';
import { Send } from 'lucide-react';
import type { EngineSnapshot, TelegramInlineButton } from '../shared/types.ts';

interface TelegramRpcViewProps {
  snapshot: EngineSnapshot;
  onSendCommand: (cmd: string) => Promise<{ ok: boolean; reply: string }>;
  onUpdatePrefs: (patch: {
    alertsEnabled?: boolean;
    alertOnEntry?: boolean;
    alertOnExit?: boolean;
    alertOnProtection?: boolean;
  }) => Promise<void>;
}

type DeckCategory = 'monitor' | 'analytics' | 'execution' | 'controls';

const FREQTRADE_KEYBOARDS: Record<DeckCategory, Array<Array<{ label: string; cmd: string; danger?: boolean }>>> = {
  monitor: [
    [
      { label: '/apex', cmd: '/apex' },
      { label: '/perp', cmd: '/perp' },
      { label: '/status table', cmd: '/status table' },
      { label: '/balance', cmd: '/balance' },
    ],
    [
      { label: '/indicators', cmd: '/indicators' },
      { label: '/whitelist', cmd: '/whitelist' },
      { label: '/clob', cmd: '/clob' },
      { label: '/why', cmd: '/why' },
    ],
  ],
  analytics: [
    [
      { label: '/profit', cmd: '/profit' },
      { label: '/daily', cmd: '/daily' },
      { label: '/performance', cmd: '/performance' },
      { label: '/stats', cmd: '/stats' },
    ],
    [
      { label: '/trades 8', cmd: '/trades 8' },
      { label: '/show_config', cmd: '/show_config' },
      { label: '/version', cmd: '/version' },
      { label: '/help', cmd: '/help' },
    ],
  ],
  execution: [
    [
      { label: '/perplong BTC 8 250', cmd: '/perplong BTC 8 250' },
      { label: '/perpshort BTC 8 250', cmd: '/perpshort BTC 8 250' },
      { label: '/perpclose all', cmd: '/perpclose all', danger: true },
      { label: '/forceenter', cmd: '/forceenter' },
    ],
    [
      { label: '/strategies', cmd: '/strategies' },
      { label: '/forceexit all', cmd: '/forceexit all', danger: true },
      { label: '/locks', cmd: '/locks' },
      { label: '/unlock *', cmd: '/unlock *' },
    ],
  ],
  controls: [
    [
      { label: '/start', cmd: '/start' },
      { label: '/stopbuy', cmd: '/stopbuy' },
      { label: '/stop', cmd: '/stop' },
      { label: '/reload_config', cmd: '/reload_config' },
    ],
    [
      { label: '/toggle apex', cmd: '/toggle apex' },
      { label: '/toggle perp', cmd: '/toggle perp' },
      { label: '/toggle supertrend', cmd: '/toggle supertrend' },
      { label: '/kill', cmd: '/kill', danger: true },
    ],
  ],
};

function inlineButtonToneClass(tone?: TelegramInlineButton['tone']): string {
  switch (tone) {
    case 'accent':
      return 'border-[#22D3EE]/45 text-[#22D3EE] hover:bg-[#22D3EE]/12';
    case 'positive':
      return 'border-[#10B981]/45 text-[#10B981] hover:bg-[#10B981]/12';
    case 'warning':
      return 'border-[#F59E0B]/45 text-[#F59E0B] hover:bg-[#F59E0B]/12';
    case 'danger':
      return 'border-[#EF4444]/45 text-[#EF4444] hover:bg-[#EF4444]/12';
    default:
      return 'border-[#2A3441] text-[#F1F5F9] hover:border-[#22D3EE]/60 hover:bg-[#141920]';
  }
}

export function TelegramRpcView({
  snapshot,
  onSendCommand,
  onUpdatePrefs,
}: TelegramRpcViewProps) {
  const [input, setInput] = useState('');
  const [deck, setDeck] = useState<DeckCategory>('monitor');
  const [sending, setSending] = useState(false);

  const { telegram, telegramLog } = snapshot;

  const dispatch = async (cmd: string) => {
    if (!cmd.trim()) return;
    setSending(true);
    try {
      await onSendCommand(cmd.trim());
      setInput('');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="divide-y divide-[#1E2530]">
      <section className="px-5 py-4 bg-[#0F1318] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold text-[#F1F5F9]">
            Freqtrade-Grade Interactive Telegram RPC
          </h1>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Two-way Telegram Bot API command &amp; inline callback engine. Tap inline keyboards under any trade alert or message, or use the custom Freqtrade Reply Keyboard deck below.
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs tabular text-[#94A3B8]">
          <span>24 RPC Commands</span>
          <span aria-hidden="true">·</span>
          <span className="text-[#22D3EE]">Inline Callback Queries Active</span>
        </div>
      </section>

      <section className="grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-[#1E2530]">
        {/* Left 8 Cols: Interactive Two-Way Chat + Inline Keyboards + Freqtrade Reply Keyboard */}
        <div className="xl:col-span-8 bg-[#090B0E] flex flex-col min-h-[620px]">
          {/* Live Message & Inline Callback Transcript */}
          <div className="flex-1 overflow-y-auto max-h-[430px] p-4 space-y-3 flex flex-col-reverse">
            {telegramLog.map((msg) => (
              <div
                key={msg.id}
                className={`border px-3.5 py-2.5 text-xs ${
                  msg.direction === 'in'
                    ? 'border-[#22D3EE]/35 bg-[#141920] ml-10'
                    : msg.source === 'alert'
                      ? 'border-[#1E2530] bg-[#0F1318] mr-4'
                      : 'border-[#1E2530] bg-[#0F1318] mr-6'
                }`}
              >
                <div className="flex items-center justify-between text-[11px] text-[#64748B] mb-1">
                  <span className="font-medium text-[#94A3B8]">
                    {msg.direction === 'in'
                      ? msg.source === 'telegram_api'
                        ? 'Telegram User'
                        : 'Operator Console'
                      : msg.source === 'alert'
                        ? 'PolyPulse Live Alert'
                        : 'PolyPulse Bot Reply'}
                  </span>
                  <span className="tabular">
                    {new Date(msg.timestamp).toLocaleTimeString([], { hour12: false })}
                  </span>
                </div>

                <pre className="whitespace-pre-wrap font-mono text-[11.5px] leading-relaxed text-[#F1F5F9]">
                  {msg.text}
                </pre>

                {/* Interactive Telegram Inline Keyboard attached directly to message */}
                {msg.inlineKeyboard && msg.inlineKeyboard.length > 0 && (
                  <div className="mt-2.5 pt-2.5 border-t border-[#1E2530] space-y-1.5">
                    {msg.inlineKeyboard.map((row, rIdx) => (
                      <div key={rIdx} className="flex flex-wrap gap-1.5">
                        {row.map((btn, bIdx) => (
                          <button
                            key={`${rIdx}-${bIdx}`}
                            type="button"
                            disabled={sending}
                            onClick={() => void dispatch(btn.command)}
                            className={`flex-1 min-w-[115px] px-2.5 py-1.5 text-[11px] font-medium border bg-[#090B0E] transition-colors whitespace-nowrap ${inlineButtonToneClass(
                              btn.tone,
                            )}`}
                          >
                            {btn.label}
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Command Text Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void dispatch(input);
            }}
            className="p-3 border-t border-[#1E2530] bg-[#0F1318] flex items-center gap-2"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Type any Freqtrade command (/status table, /performance, /forceenter, /why, /toggle macd)..."
              className="flex-1 px-3 py-2 text-xs tabular bg-[#090B0E] border border-[#1E2530] focus:border-[#22D3EE] focus:outline-none text-[#F1F5F9]"
            />
            <button
              type="submit"
              disabled={sending || !input.trim()}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#22D3EE] text-[#090B0E] hover:bg-[#38BDF8] disabled:opacity-40 whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" />
              Send
            </button>
          </form>

          {/* Freqtrade Custom Reply Keyboard Deck */}
          <div className="border-t border-[#1E2530] bg-[#0F1318] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-[#94A3B8] font-medium">
                Freqtrade Reply Keyboard Deck
              </span>
              <div className="flex items-center border border-[#1E2530] bg-[#090B0E]">
                {(
                  [
                    ['monitor', 'Monitor'],
                    ['analytics', 'Analytics'],
                    ['execution', 'Execution'],
                    ['controls', 'Controls'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setDeck(key)}
                    className={`px-2.5 py-1 text-[11px] transition-colors whitespace-nowrap ${
                      deck === key
                        ? 'bg-[#141920] text-[#22D3EE]'
                        : 'text-[#64748B] hover:text-[#F1F5F9]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              {FREQTRADE_KEYBOARDS[deck].map((row, idx) => (
                <div key={idx} className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {row.map((item) => (
                    <button
                      key={item.cmd}
                      type="button"
                      disabled={sending}
                      onClick={() => void dispatch(item.cmd)}
                      className={`px-2.5 py-2 text-xs tabular border transition-colors whitespace-nowrap truncate ${
                        item.danger
                          ? 'border-[#EF4444]/40 bg-[#090B0E] text-[#EF4444] hover:bg-[#EF4444]/10'
                          : 'border-[#1E2530] bg-[#090B0E] text-[#F1F5F9] hover:border-[#22D3EE]/50 hover:text-[#22D3EE]'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Right 4 Cols: Live Bot API Bridge Status, Alert Controls & Reply Keyboard Blueprint */}
        <div className="xl:col-span-4 bg-[#090B0E] divide-y divide-[#1E2530]">
          <div className="p-5 space-y-3">
            <h2 className="text-xs font-medium text-[#94A3B8]">
              Live Telegram Bot API Bridge
            </h2>
            <div className="border border-[#1E2530] bg-[#0F1318] divide-y divide-[#1E2530] text-xs">
              <div className="px-3.5 py-2.5 flex justify-between">
                <span className="text-[#64748B]">Connection State</span>
                <span
                  className={
                    telegram.liveConnected
                      ? 'text-[#10B981] font-medium'
                      : 'text-[#F59E0B] font-medium'
                  }
                >
                  {telegram.liveConnected ? 'Live Polling + Callbacks' : 'Interactive Console Mode'}
                </span>
              </div>
              <div className="px-3.5 py-2.5 flex justify-between">
                <span className="text-[#64748B]">Bot Handle</span>
                <span className="tabular text-[#F1F5F9]">{telegram.botUsername ?? 'Not bound'}</span>
              </div>
              <div className="px-3.5 py-2.5 flex justify-between">
                <span className="text-[#64748B]">Authorized Chat ID</span>
                <span className="tabular text-[#F1F5F9]">
                  {telegram.maskedChatId ?? 'Unconfigured'}
                </span>
              </div>
              <div className="px-3.5 py-2.5 flex justify-between">
                <span className="text-[#64748B]">Commands &amp; Callbacks</span>
                <span className="tabular text-[#22D3EE]">{telegram.messagesProcessed}</span>
              </div>
            </div>
            <p className="text-[11px] text-[#64748B] leading-relaxed">
              Add <span className="tabular text-[#94A3B8]">TELEGRAM_BOT_TOKEN</span> and{' '}
              <span className="tabular text-[#94A3B8]">TELEGRAM_CHAT_ID</span> in your environment
              Secrets to mirror every interactive inline keyboard and two-step confirmation directly
              to your Telegram app.
            </p>
          </div>

          <div className="p-5 space-y-3">
            <h2 className="text-xs font-medium text-[#94A3B8]">
              Push Alert Subscriptions (Cold Plane)
            </h2>
            <div className="divide-y divide-[#1E2530] border border-[#1E2530] bg-[#0F1318] text-xs">
              {(
                [
                  ['alertsEnabled', 'Master Alert Stream', telegram.alertsEnabled],
                  ['alertOnEntry', 'Entry Alert + Quick Exit Buttons', telegram.alertOnEntry],
                  ['alertOnExit', 'Exit Alert + Reasoning Button', telegram.alertOnExit],
                  ['alertOnProtection', 'Protection Lock + Unlock Button', telegram.alertOnProtection],
                ] as const
              ).map(([key, label, value]) => (
                <div key={key} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-[#F1F5F9]">{label}</span>
                  <button
                    type="button"
                    onClick={() => void onUpdatePrefs({ [key]: !value })}
                    className={`px-2.5 py-1 text-[11px] font-medium border transition-colors ${
                      value
                        ? 'border-[#10B981]/50 text-[#10B981] bg-[#10B981]/10'
                        : 'border-[#2A3441] text-[#64748B]'
                    }`}
                  >
                    {value ? 'On' : 'Off'}
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="p-5 space-y-2.5">
            <h2 className="text-xs font-medium text-[#94A3B8]">
              Interactive Workflows Included
            </h2>
            <ul className="space-y-1.5 text-[11px] text-[#94A3B8] leading-relaxed">
              <li>
                <span className="text-[#F1F5F9] font-medium">Inline Trade Cards</span> — every opened position includes one-tap Why Trace &amp; Force Exit buttons.
              </li>
              <li>
                <span className="text-[#F1F5F9] font-medium">8-Strategy Toggle Deck</span> — tap <span className="tabular text-[#22D3EE]">/strategies</span> to switch any Hummingbot or Freqtrade controller live.
              </li>
              <li>
                <span className="text-[#F1F5F9] font-medium">Guided Force Entry &amp; Kill Confirm</span> — tap <span className="tabular text-[#22D3EE]">/forceenter</span> or <span className="tabular text-[#EF4444]">/kill</span> for inline pickers &amp; safety confirmation.
              </li>
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
