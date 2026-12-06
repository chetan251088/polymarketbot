import { useState } from 'react';
import { Check, Flame, Shield, TrendingDown, TrendingUp, XCircle } from 'lucide-react';
import type { EngineSnapshot, PerpDeskConfig, PerpSymbol } from '../shared/types.ts';

interface ApexPerpsViewProps {
  snapshot: EngineSnapshot;
  onOpenPerp: (payload: {
    symbol: PerpSymbol;
    side: 'LONG' | 'SHORT';
    leverage: number;
    marginUsd: number;
  }) => Promise<void>;
  onClosePerp: (id: string) => Promise<void>;
  onFlattenPerps: () => Promise<void>;
  onUpdatePerpConfig: (patch: Partial<PerpDeskConfig>) => Promise<void>;
}

function fmt(v: number | null | undefined, digits: number, fallback = '—'): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(digits) : fallback;
}

export function ApexPerpsView({
  snapshot,
  onOpenPerp,
  onClosePerp,
  onFlattenPerps,
  onUpdatePerpConfig,
}: ApexPerpsViewProps) {
  const { apex, perpMarkets, perpLiquidations, perpPositions, perpClosedPositions, perpConfig, perpSummary } =
    snapshot;

  const [symbol, setSymbol] = useState<PerpSymbol>('BTC-PERP');
  const [leverage, setLeverage] = useState<number>(perpConfig.defaultLeverage);
  const [marginUsd, setMarginUsd] = useState<number>(perpConfig.defaultMarginUsd);
  const [submitting, setSubmitting] = useState<'LONG' | 'SHORT' | null>(null);
  const [ledgerTab, setLedgerTab] = useState<'open' | 'closed'>('open');
  const [draftCfg, setDraftCfg] = useState<PerpDeskConfig>(perpConfig);
  const [savedCfg, setSavedCfg] = useState(false);

  const activeMarket = perpMarkets.find((m) => m.symbol === symbol) ?? perpMarkets[0];
  const notionalUsd = Math.round(leverage * marginUsd);

  const submitOrder = async (side: 'LONG' | 'SHORT') => {
    setSubmitting(side);
    try {
      await onOpenPerp({ symbol, side, leverage, marginUsd });
    } finally {
      setSubmitting(null);
    }
  };

  const saveDeskConfig = async () => {
    await onUpdatePerpConfig({
      defaultLeverage: draftCfg.defaultLeverage,
      defaultMarginUsd: draftCfg.defaultMarginUsd,
      maxPerpNotionalUsd: draftCfg.maxPerpNotionalUsd,
      takeProfitRoePct: draftCfg.takeProfitRoePct,
      stopLossRoePct: draftCfg.stopLossRoePct,
      hedgeRatio: draftCfg.hedgeRatio,
    });
    setSavedCfg(true);
    window.setTimeout(() => setSavedCfg(false), 1800);
  };

  const regimeColor =
    apex.regime === 'LIQ_CASCADE'
      ? 'text-[#F59E0B]'
      : apex.regime === 'CHOP_SKIP'
        ? 'text-[#64748B]'
        : apex.bias === 'LONG'
          ? 'text-[#10B981]'
          : apex.bias === 'SHORT'
            ? 'text-[#EF4444]'
            : 'text-[#22D3EE]';

  return (
    <div className="divide-y divide-[#1E2530]">
      {/* Header & Cross-Venue Polymarket + Perpetuals Delta Strip */}
      <section className="px-5 py-4 bg-[#0F1318] flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-base font-semibold text-[#F1F5F9]">
            Apex 6-Factor Crypto Scalper &amp; Perpetuals Desk
          </h1>
          <p className="text-xs text-[#94A3B8] mt-0.5">
            Institutional lead-lag microstructure scalper fusing Binance USD-M Perpetuals (Basis, Taker CVD, Liquidations, Funding) with Polymarket binary delta hedging.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs tabular border border-[#1E2530] bg-[#090B0E] px-3.5 py-2">
          <div>
            <span className="text-[#64748B] mr-1.5">Poly BTC Δ</span>
            <span
              className={
                perpSummary.polymarketBtcDeltaUsd >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
              }
            >
              {perpSummary.polymarketBtcDeltaUsd >= 0 ? '+' : ''}$
              {perpSummary.polymarketBtcDeltaUsd.toLocaleString()}
            </span>
          </div>
          <span className="text-[#1E2530]" aria-hidden="true">|</span>
          <div>
            <span className="text-[#64748B] mr-1.5">Perp BTC Δ</span>
            <span className={perpSummary.perpBtcDeltaUsd >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}>
              {perpSummary.perpBtcDeltaUsd >= 0 ? '+' : ''}$
              {perpSummary.perpBtcDeltaUsd.toLocaleString()}
            </span>
          </div>
          <span className="text-[#1E2530]" aria-hidden="true">|</span>
          <div>
            <span className="text-[#64748B] mr-1.5">Net BTC Δ</span>
            <span className="text-[#22D3EE] font-medium">
              {perpSummary.netBtcDeltaUsd >= 0 ? '+' : ''}$
              {perpSummary.netBtcDeltaUsd.toLocaleString()}
            </span>
          </div>
          <span className="text-[#1E2530]" aria-hidden="true">|</span>
          <div>
            <span className="text-[#64748B] mr-1.5">Perp P&amp;L</span>
            <span
              className={
                perpSummary.perpRealizedPnlUsd + perpSummary.perpUnrealizedPnlUsd >= 0
                  ? 'text-[#10B981] font-medium'
                  : 'text-[#EF4444] font-medium'
              }
            >
              {perpSummary.perpRealizedPnlUsd + perpSummary.perpUnrealizedPnlUsd >= 0 ? '+' : ''}$
              {fmt(perpSummary.perpRealizedPnlUsd + perpSummary.perpUnrealizedPnlUsd, 2, '0.00')}
            </span>
          </div>
        </div>
      </section>

      {/* 4-Column Perpetual Markets + Apex Composite KPI Grid */}
      <section className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 divide-x divide-[#1E2530] bg-[#090B0E]">
        {perpMarkets.map((m) => (
          <button
            key={m.symbol}
            type="button"
            onClick={() => setSymbol(m.symbol)}
            className={`px-5 py-4 text-left transition-colors ${
              symbol === m.symbol ? 'bg-[#0F1318]' : 'hover:bg-[#0F1318]/50'
            }`}
          >
            <div className="flex items-center justify-between text-xs">
              <span className={symbol === m.symbol ? 'text-[#22D3EE] font-medium' : 'text-[#94A3B8]'}>
                {m.symbol}
              </span>
              <span
                className={`tabular text-[11px] ${
                  m.basisBps >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                }`}
              >
                {m.basisBps >= 0 ? '+' : ''}
                {fmt(m.basisBps, 2)} bps
              </span>
            </div>
            <div className="mt-1.5 text-xl font-semibold tabular text-[#F1F5F9]">
              ${m.markPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
            <div className="mt-1 text-[11px] text-[#64748B] tabular">
              Fund {fmt(m.fundingAprPct, 1)}% APR · Buy {fmt(m.takerBuyRatio * 100, 0)}%
            </div>
          </button>
        ))}

        <div className="px-5 py-4 bg-[#0F1318]/60">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[#94A3B8]">Apex Composite Signal</span>
            <span className={`font-medium ${regimeColor}`}>{apex.regime}</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-2.5 tabular">
            <span
              className={`text-xl font-semibold ${
                apex.compositeScore >= 22
                  ? 'text-[#10B981]'
                  : apex.compositeScore <= -22
                    ? 'text-[#EF4444]'
                    : 'text-[#F1F5F9]'
              }`}
            >
              {apex.compositeScore >= 0 ? '+' : ''}
              {fmt(apex.compositeScore, 1)}
            </span>
            <span className="text-xs text-[#22D3EE]">
              {apex.bias} · {apex.confidencePct}%
            </span>
          </div>
          <div className="mt-1 text-[11px] text-[#64748B] tabular">
            Target +{fmt(apex.expectedMoveBps, 1)} bps · Suggested {apex.suggestedLeverage}x
          </div>
        </div>
      </section>

      {/* Main 60 / 40 Workspace: Left 6-Factor Matrix + Perp Ledger | Right Execution Ticket + Auto-Hedge + Liq Tape */}
      <section className="grid grid-cols-1 xl:grid-cols-12 divide-y xl:divide-y-0 xl:divide-x divide-[#1E2530]">
        {/* Left 7 Columns */}
        <div className="xl:col-span-7 flex flex-col divide-y divide-[#1E2530] bg-[#090B0E]">
          {/* 6-Factor Apex Microstructure Matrix */}
          <div>
            <div className="px-5 py-3 border-b border-[#1E2530] bg-[#0F1318] flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-medium text-[#F1F5F9]">
                Apex 6-Factor Institutional Scalping Matrix
              </h2>
              <span className="text-[11px] tabular text-[#94A3B8]">
                {apex.actionable ? 'Entry Conviction Met' : 'Waiting for Clean Edge'}
              </span>
            </div>

            <div className="p-5 space-y-3">
              {apex.factors.map((f) => {
                const pos = f.score >= 0;
                const widthPct = Math.min(50, Math.abs(f.score) / 2);
                return (
                  <div key={f.id} className="grid grid-cols-12 items-center gap-3 text-xs">
                    <div className="col-span-4 min-w-0">
                      <div className="text-[#F1F5F9] font-medium truncate">{f.label}</div>
                      <div className="text-[11px] text-[#64748B] tabular">
                        Weight {Math.round(f.weight * 100)}%
                      </div>
                    </div>

                    {/* Bipolar -100 to +100 center-zero bar */}
                    <div className="col-span-4">
                      <div className="relative h-2 bg-[#141920] border border-[#1E2530]">
                        <div className="absolute inset-y-0 left-1/2 w-px bg-[#2A3441]" />
                        <div
                          className={`absolute inset-y-0 ${pos ? 'bg-[#10B981]' : 'bg-[#EF4444]'}`}
                          style={{
                            left: pos ? '50%' : `${50 - widthPct}%`,
                            width: `${widthPct}%`,
                          }}
                        />
                      </div>
                    </div>

                    <div className="col-span-4 text-right tabular">
                      <span
                        className={`font-medium ${
                          f.score > 12
                            ? 'text-[#10B981]'
                            : f.score < -12
                              ? 'text-[#EF4444]'
                              : 'text-[#94A3B8]'
                        }`}
                      >
                        {f.score >= 0 ? '+' : ''}
                        {f.score}
                      </span>
                      <div className="text-[11px] text-[#64748B] truncate">{f.reading}</div>
                    </div>
                  </div>
                );
              })}

              <div className="pt-3 border-t border-[#1E2530] text-xs text-[#94A3B8] leading-relaxed">
                {apex.summary}
              </div>
            </div>
          </div>

          {/* Open & Closed Leveraged Perpetual Positions Ledger */}
          <div className="flex-1">
            <div className="px-5 py-2.5 border-b border-[#1E2530] bg-[#0F1318] flex items-center justify-between gap-3">
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={() => setLedgerTab('open')}
                  className={`text-xs font-medium whitespace-nowrap ${
                    ledgerTab === 'open' ? 'text-[#F1F5F9]' : 'text-[#64748B] hover:text-[#94A3B8]'
                  }`}
                >
                  Open Perpetuals ({perpPositions.length})
                </button>
                <button
                  type="button"
                  onClick={() => setLedgerTab('closed')}
                  className={`text-xs font-medium whitespace-nowrap ${
                    ledgerTab === 'closed' ? 'text-[#F1F5F9]' : 'text-[#64748B] hover:text-[#94A3B8]'
                  }`}
                >
                  Closed Perp Ledger ({perpClosedPositions.length})
                </button>
              </div>
              <button
                type="button"
                disabled={perpPositions.length === 0}
                onClick={() => void onFlattenPerps()}
                className="px-2.5 py-1 text-[11px] font-medium border border-[#1E2530] bg-[#090B0E] text-[#94A3B8] hover:text-[#F1F5F9] disabled:opacity-40 whitespace-nowrap"
              >
                Flatten Perps
              </button>
            </div>

            {ledgerTab === 'open' ? (
              perpPositions.length === 0 ? (
                <div className="px-5 py-12 text-center text-xs text-[#64748B]">
                  No open leveraged perpetual positions right now. Apex Auto-Scalper enters automatically when 6-factor conviction exceeds ±30, or open a position manually on the right.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[#1E2530] text-[#64748B] text-left">
                        <th className="py-2 px-4 font-medium">Contract · Source</th>
                        <th className="py-2 px-3 font-medium">Side / Lev</th>
                        <th className="py-2 px-3 font-medium text-right">Entry / Mark</th>
                        <th className="py-2 px-3 font-medium text-right">TP / SL / Liq</th>
                        <th className="py-2 px-3 font-medium text-right">P&amp;L (ROE)</th>
                        <th className="py-2 px-4 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E2530]">
                      {perpPositions.map((p) => (
                        <tr key={p.id} className="hover:bg-[#0F1318]/60">
                          <td className="py-2.5 px-4">
                            <div className="font-medium text-[#F1F5F9]">{p.symbol}</div>
                            <div className="text-[11px] text-[#64748B]">
                              {p.source === 'APEX_AUTO'
                                ? 'Apex Auto-Scalp'
                                : p.source === 'POLY_HEDGE'
                                  ? 'Polymarket Δ-Hedge'
                                  : 'Operator Manual'}{' '}
                              · ${p.notionalUsd.toLocaleString()}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 tabular">
                            <span
                              className={
                                p.side === 'LONG' ? 'text-[#10B981] font-medium' : 'text-[#EF4444] font-medium'
                              }
                            >
                              {p.side} {p.leverage}x
                            </span>
                            <div className="text-[11px] text-[#64748B]">{p.status}</div>
                          </td>
                          <td className="py-2.5 px-3 text-right tabular">
                            <div className="text-[#94A3B8]">${fmt(p.entryPrice, 2)}</div>
                            <div className="text-[#F1F5F9]">${fmt(p.markPrice, 2)}</div>
                          </td>
                          <td className="py-2.5 px-3 text-right tabular text-[11px]">
                            <div className="text-[#10B981]">TP ${fmt(p.takeProfitPrice, 1)}</div>
                            <div className="text-[#F59E0B]">
                              SL ${fmt(p.trailingStopPrice ?? p.stopLossPrice, 1)} · Lq ${fmt(p.liquidationPrice, 0)}
                            </div>
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right tabular font-medium ${
                              p.unrealizedPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                            }`}
                          >
                            <div>
                              {p.unrealizedPnlUsd >= 0 ? '+' : ''}${fmt(p.unrealizedPnlUsd, 2)}
                            </div>
                            <div className="text-[11px]">
                              ({p.unrealizedRoePct >= 0 ? '+' : ''}
                              {fmt(p.unrealizedRoePct, 2)}%)
                            </div>
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => void onClosePerp(p.id)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] text-[#EF4444] border border-[#EF4444]/30 hover:bg-[#EF4444]/10 whitespace-nowrap"
                            >
                              <XCircle className="w-3 h-3" />
                              Close
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : perpClosedPositions.length === 0 ? (
              <div className="px-5 py-12 text-center text-xs text-[#64748B]">
                No closed perpetual trades yet this session.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#1E2530] text-[#64748B] text-left">
                      <th className="py-2 px-4 font-medium">Contract · Close Reason</th>
                      <th className="py-2 px-3 font-medium">Side / Lev</th>
                      <th className="py-2 px-3 font-medium text-right">Entry → Exit</th>
                      <th className="py-2 px-4 font-medium text-right">Realized P&amp;L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E2530]">
                    {perpClosedPositions.slice(0, 15).map((p) => {
                      const pnl = p.realizedPnlUsd ?? 0;
                      return (
                        <tr key={p.id} className="hover:bg-[#0F1318]/60">
                          <td className="py-2.5 px-4">
                            <div className="font-medium text-[#F1F5F9]">
                              {p.symbol} · {p.source}
                            </div>
                            <div className="text-[11px] text-[#64748B]">{p.closeReason}</div>
                          </td>
                          <td className="py-2.5 px-3 tabular text-[#94A3B8]">
                            {p.side} {p.leverage}x
                          </td>
                          <td className="py-2.5 px-3 text-right tabular text-[#94A3B8]">
                            ${fmt(p.entryPrice, 2)} → ${fmt(p.markPrice, 2)}
                          </td>
                          <td
                            className={`py-2.5 px-4 text-right tabular font-medium ${
                              pnl >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                            }`}
                          >
                            {pnl >= 0 ? '+' : ''}${fmt(pnl, 2)}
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

        {/* Right 5 Columns: Perpetual Execution Ticket + Auto-Hedge Config + Liquidation Tape */}
        <div className="xl:col-span-5 flex flex-col divide-y divide-[#1E2530] bg-[#090B0E]">
          {/* Manual Isolated Perpetual Order Ticket */}
          <div className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-medium text-[#F1F5F9]">
                Perpetual Order Ticket (Isolated Margin)
              </h2>
              <span className="text-xs tabular text-[#22D3EE]">
                {symbol} @ ${fmt(activeMarket?.markPrice, 2)}
              </span>
            </div>

            <div className="grid grid-cols-3 border border-[#1E2530] divide-x divide-[#1E2530] bg-[#0F1318]">
              {(['BTC-PERP', 'ETH-PERP', 'SOL-PERP'] as const).map((sym) => (
                <button
                  key={sym}
                  type="button"
                  onClick={() => setSymbol(sym)}
                  className={`py-2 text-xs font-medium transition-colors ${
                    symbol === sym
                      ? 'bg-[#141920] text-[#22D3EE]'
                      : 'text-[#64748B] hover:text-[#F1F5F9]'
                  }`}
                >
                  {sym}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="block">
                <span className="text-[#64748B] block mb-1">Leverage ({leverage}x)</span>
                <input
                  type="range"
                  min={1}
                  max={25}
                  value={leverage}
                  onChange={(e) => setLeverage(Number(e.target.value))}
                  className="w-full accent-[#22D3EE]"
                />
                <div className="flex justify-between text-[10px] text-[#64748B] tabular mt-0.5">
                  <span>1x</span>
                  <span>5x</span>
                  <span>10x</span>
                  <span>25x</span>
                </div>
              </label>

              <label className="block">
                <span className="text-[#64748B] block mb-1">Isolated Margin (USD)</span>
                <input
                  type="number"
                  min={25}
                  max={5000}
                  step={25}
                  value={marginUsd}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) setMarginUsd(v);
                  }}
                  className="w-full px-2.5 py-1.5 bg-[#0F1318] border border-[#1E2530] focus:border-[#22D3EE] focus:outline-none tabular text-[#F1F5F9]"
                />
              </label>
            </div>

            <div className="flex items-center justify-between text-[11px] tabular text-[#94A3B8] px-3 py-2 bg-[#0F1318] border border-[#1E2530]">
              <span>Notional: ${notionalUsd.toLocaleString()}</span>
              <span>TP +{fmt(perpConfig.takeProfitRoePct * 100, 1)}% ROE</span>
              <span>SL -{fmt(perpConfig.stopLossRoePct * 100, 1)}% ROE</span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={submitting !== null}
                onClick={() => void submitOrder('LONG')}
                className="flex items-center justify-center gap-1.5 py-2 text-xs font-semibold bg-[#10B981]/15 border border-[#10B981]/60 text-[#10B981] hover:bg-[#10B981]/25 disabled:opacity-40 transition-colors"
              >
                <TrendingUp className="w-3.5 h-3.5" />
                Open Long {leverage}x
              </button>
              <button
                type="button"
                disabled={submitting !== null}
                onClick={() => void submitOrder('SHORT')}
                className="flex items-center justify-center gap-1.5 py-2 text-xs font-semibold bg-[#EF4444]/15 border border-[#EF4444]/60 text-[#EF4444] hover:bg-[#EF4444]/25 disabled:opacity-40 transition-colors"
              >
                <TrendingDown className="w-3.5 h-3.5" />
                Open Short {leverage}x
              </button>
            </div>
          </div>

          {/* Autonomous Perpetual & Polymarket Delta-Hedge Controls */}
          <div className="p-5 space-y-3 bg-[#0F1318]/40">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-medium text-[#F1F5F9] flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5 text-[#22D3EE]" />
                Auto-Scalp &amp; Polymarket Delta-Hedge Engine
              </h2>
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <button
                type="button"
                onClick={() =>
                  void onUpdatePerpConfig({ autoScalpEnabled: !perpConfig.autoScalpEnabled })
                }
                className={`px-3 py-2 text-left border transition-colors ${
                  perpConfig.autoScalpEnabled
                    ? 'border-[#10B981]/60 bg-[#10B981]/10 text-[#10B981]'
                    : 'border-[#1E2530] bg-[#090B0E] text-[#94A3B8]'
                }`}
              >
                <div className="font-medium">Apex Auto-Scalp Perps</div>
                <div className="text-[11px] opacity-80">
                  {perpConfig.autoScalpEnabled ? 'Active (BTC-PERP)' : 'Paused'}
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  void onUpdatePerpConfig({
                    autoDeltaHedgeEnabled: !perpConfig.autoDeltaHedgeEnabled,
                  })
                }
                className={`px-3 py-2 text-left border transition-colors ${
                  perpConfig.autoDeltaHedgeEnabled
                    ? 'border-[#22D3EE]/60 bg-[#22D3EE]/10 text-[#22D3EE]'
                    : 'border-[#1E2530] bg-[#090B0E] text-[#94A3B8]'
                }`}
              >
                <div className="font-medium">Poly → Perp Δ-Hedge</div>
                <div className="text-[11px] opacity-80">
                  {perpConfig.autoDeltaHedgeEnabled
                    ? `Active (${Math.round(perpConfig.hedgeRatio * 100)}% ratio)`
                    : 'Disabled'}
                </div>
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2.5 text-xs">
              <label className="block">
                <span className="text-[#64748B] block mb-1">Hedge Ratio (%)</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(draftCfg.hedgeRatio * 100)}
                  onChange={(e) =>
                    setDraftCfg((c) => ({ ...c, hedgeRatio: Math.max(0, Math.min(1, Number(e.target.value) / 100)) }))
                  }
                  className="w-full px-2 py-1.5 bg-[#090B0E] border border-[#1E2530] tabular text-[#F1F5F9]"
                />
              </label>
              <label className="block">
                <span className="text-[#64748B] block mb-1">TP ROE (%)</span>
                <input
                  type="number"
                  min={1}
                  max={150}
                  step={0.5}
                  value={Number((draftCfg.takeProfitRoePct * 100).toFixed(1))}
                  onChange={(e) =>
                    setDraftCfg((c) => ({ ...c, takeProfitRoePct: Number(e.target.value) / 100 }))
                  }
                  className="w-full px-2 py-1.5 bg-[#090B0E] border border-[#1E2530] tabular text-[#10B981]"
                />
              </label>
              <label className="block">
                <span className="text-[#64748B] block mb-1">SL ROE (%)</span>
                <input
                  type="number"
                  min={1}
                  max={80}
                  step={0.5}
                  value={Number((draftCfg.stopLossRoePct * 100).toFixed(1))}
                  onChange={(e) =>
                    setDraftCfg((c) => ({ ...c, stopLossRoePct: Number(e.target.value) / 100 }))
                  }
                  className="w-full px-2 py-1.5 bg-[#090B0E] border border-[#1E2530] tabular text-[#EF4444]"
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-3">
              {savedCfg && (
                <span className="inline-flex items-center gap-1 text-xs text-[#10B981]">
                  <Check className="w-3.5 h-3.5" />
                  Applied live
                </span>
              )}
              <button
                type="button"
                onClick={() => void saveDeskConfig()}
                className="px-3.5 py-1.5 text-xs font-medium bg-[#22D3EE] text-[#090B0E] hover:bg-[#38BDF8] whitespace-nowrap"
              >
                Apply Desk Settings
              </button>
            </div>
          </div>

          {/* Live Liquidation Cascade Tape */}
          <div className="flex-1 flex flex-col">
            <div className="px-5 py-2.5 border-b border-[#1E2530] bg-[#0F1318] flex items-center justify-between">
              <h2 className="text-xs font-medium text-[#F1F5F9] flex items-center gap-1.5">
                <Flame className="w-3.5 h-3.5 text-[#F59E0B]" />
                Live Liquidation Cascade Tape
              </h2>
              <span className="text-[11px] tabular text-[#64748B]">
                30s S:${Math.round((perpMarkets[0]?.liqShortUsd30s ?? 0) / 1000)}k · L:$
                {Math.round((perpMarkets[0]?.liqLongUsd30s ?? 0) / 1000)}k
              </span>
            </div>

            <div className="divide-y divide-[#1E2530] max-h-[220px] overflow-y-auto">
              {perpLiquidations.length === 0 ? (
                <div className="px-5 py-8 text-center text-xs text-[#64748B]">
                  Listening for forced liquidation cascades on Binance USD-M Futures...
                </div>
              ) : (
                perpLiquidations.slice(0, 12).map((l) => (
                  <div
                    key={l.id}
                    className="px-5 py-2 flex items-center justify-between text-xs tabular"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={
                          l.side === 'SHORT_LIQ'
                            ? 'text-[#10B981] font-medium'
                            : 'text-[#EF4444] font-medium'
                        }
                      >
                        {l.side === 'SHORT_LIQ' ? 'SHORT LIQ' : 'LONG LIQ'}
                      </span>
                      <span className="text-[#94A3B8]">{l.symbol}</span>
                    </div>
                    <div className="text-[#F1F5F9]">${l.notionalUsd.toLocaleString()}</div>
                    <div className="text-[#64748B]">
                      @${fmt(l.price, 1)} ·{' '}
                      {new Date(l.timestamp).toLocaleTimeString([], { hour12: false })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
