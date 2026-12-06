import { useMemo, useState } from 'react';
import type { PolymarketContract, PositionExecutorRecord } from '../shared/types.ts';

interface LiveAlphaChartProps {
  market: PolymarketContract;
  activeExecutors: PositionExecutorRecord[];
}

export function LiveAlphaChart({ market, activeExecutors }: LiveAlphaChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [viewSeries, setViewSeries] = useState<'odds' | 'btc'>('odds');

  const points = useMemo(
    () =>
      market.history.filter(
        (p) =>
          Number.isFinite(p.yesMid) &&
          Number.isFinite(p.modelUpProb) &&
          Number.isFinite(p.btcPrice) &&
          Number.isFinite(p.priceToBeat),
      ),
    [market.history],
  );
  const width = 760;
  const height = 232;
  const padL = 48;
  const padR = 16;
  const padT = 16;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const isBtcWindow = market.priceToBeat > 0;
  const effectiveSeries = isBtcWindow ? viewSeries : 'odds';

  const chartData = useMemo(() => {
    if (points.length < 2) {
      return null;
    }

    if (effectiveSeries === 'odds') {
      const safeMid = Number.isFinite(market.yesMid) ? market.yesMid : 0.5;
      const vals = points.flatMap((p) => [p.yesMid, p.modelUpProb]);
      const rawMin = Math.min(...vals, safeMid);
      const rawMax = Math.max(...vals, safeMid);
      const minY = Math.max(0.02, rawMin - 0.04);
      const maxY = Math.min(0.98, rawMax + 0.04);
      const span = Math.max(0.04, maxY - minY);

      const toX = (i: number) => padL + (i / (points.length - 1)) * plotW;
      const toY = (v: number) => padT + (1 - (v - minY) / span) * plotH;

      const marketPath = points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(p.yesMid).toFixed(1)}`)
        .join(' ');
      const modelPath = points
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(p.modelUpProb).toFixed(1)}`)
        .join(' ');
      const areaPath = `${marketPath} L ${toX(points.length - 1).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${padL} ${(padT + plotH).toFixed(1)} Z`;

      const yTicks = [minY, minY + span * 0.33, minY + span * 0.66, maxY];

      return {
        minY,
        maxY,
        toX,
        toY,
        primaryPath: marketPath,
        secondaryPath: modelPath,
        areaPath,
        refY: toY(0.5),
        refLabel: '50.0% Parity',
        yTicks,
        formatY: (v: number) => `${(v * 100).toFixed(1)}%`,
      };
    }

    // BTC Spot vs Price-to-Beat series
    const vals = points.flatMap((p) => [p.btcPrice, p.priceToBeat]);
    const rawMin = Math.min(...vals);
    const rawMax = Math.max(...vals);
    const pad = Math.max(12, (rawMax - rawMin) * 0.18);
    const minY = rawMin - pad;
    const maxY = rawMax + pad;
    const span = Math.max(1, maxY - minY);

    const toX = (i: number) => padL + (i / (points.length - 1)) * plotW;
    const toY = (v: number) => padT + (1 - (v - minY) / span) * plotH;

    const spotPath = points
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(i).toFixed(1)} ${toY(p.btcPrice).toFixed(1)}`)
      .join(' ');
    const areaPath = `${spotPath} L ${toX(points.length - 1).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${padL} ${(padT + plotH).toFixed(1)} Z`;
    const yTicks = [minY, minY + span * 0.33, minY + span * 0.66, maxY];

    return {
      minY,
      maxY,
      toX,
      toY,
      primaryPath: spotPath,
      secondaryPath: null as string | null,
      areaPath,
      refY: toY(market.priceToBeat),
      refLabel: `Beat $${market.priceToBeat.toFixed(1)}`,
      yTicks,
      formatY: (v: number) => `$${v.toFixed(0)}`,
    };
  }, [points, effectiveSeries, market.yesMid, market.priceToBeat, plotH, plotW]);

  const hoveredPoint = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : null;
  const activeForMarket = activeExecutors.filter((e) => e.marketId === market.id);

  return (
    <div className="bg-[#0F1318] border-b border-[#1E2530]">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-[#1E2530]">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
            <span className="text-[#F1F5F9] font-medium truncate max-w-[340px]">
              {market.question}
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular text-[#22D3EE]">
              YES {(market.yesMid * 100).toFixed(1)}¢
            </span>
            <span aria-hidden="true">/</span>
            <span className="tabular text-[#94A3B8]">
              Model {(market.modelUpProb * 100).toFixed(1)}%
            </span>
            {market.priceToBeat > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular text-[#F59E0B]">
                  {market.secondsRemaining}s left
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-4">
          <div className="hidden sm:flex items-center gap-3 text-[11px] text-[#94A3B8]">
            {effectiveSeries === 'odds' ? (
              <>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-3 h-[2px] bg-[#22D3EE]" />
                  CLOB YES Mid
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-3 h-[2px] bg-[#10B981] border-t border-dashed" />
                  Fair Model Prob
                </span>
              </>
            ) : (
              <>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-3 h-[2px] bg-[#22D3EE]" />
                  BTC Consensus
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-3 h-[2px] bg-[#F59E0B]" />
                  Price to Beat
                </span>
              </>
            )}
          </div>

          {isBtcWindow && (
            <div className="flex items-center border border-[#1E2530] bg-[#090B0E]">
              <button
                type="button"
                onClick={() => setViewSeries('odds')}
                className={`px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  effectiveSeries === 'odds'
                    ? 'bg-[#141920] text-[#22D3EE]'
                    : 'text-[#64748B] hover:text-[#F1F5F9]'
                }`}
              >
                Odds vs Model
              </button>
              <button
                type="button"
                onClick={() => setViewSeries('btc')}
                className={`px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                  effectiveSeries === 'btc'
                    ? 'bg-[#141920] text-[#22D3EE]'
                    : 'text-[#64748B] hover:text-[#F1F5F9]'
                }`}
              >
                BTC vs Beat
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="relative px-2 py-2">
        {!chartData ? (
          <div className="h-[232px] flex items-center justify-center text-xs text-[#64748B] tabular">
            Accumulating live market ticks into ring buffer...
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-[232px] select-none"
            onMouseLeave={() => setHoverIdx(null)}
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = ((e.clientX - rect.left) / rect.width) * width;
              const frac = Math.max(0, Math.min(1, (relX - padL) / plotW));
              setHoverIdx(Math.round(frac * (points.length - 1)));
            }}
          >
            <defs>
              <linearGradient id="alphaFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#22D3EE" stopOpacity="0.14" />
                <stop offset="100%" stopColor="#22D3EE" stopOpacity="0" />
              </linearGradient>
            </defs>

            {/* Horizontal grid lines */}
            {chartData.yTicks.map((t, i) => {
              const y = chartData.toY(t);
              return (
                <g key={i}>
                  <line
                    x1={padL}
                    x2={width - padR}
                    y1={y}
                    y2={y}
                    stroke="#1E2530"
                    strokeWidth="1"
                  />
                  <text
                    x={padL - 6}
                    y={y + 3}
                    textAnchor="end"
                    fill="#64748B"
                    fontSize="10"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {chartData.formatY(t)}
                  </text>
                </g>
              );
            })}

            {/* Reference Line (50% parity or Price to Beat) */}
            {chartData.refY >= padT && chartData.refY <= padT + plotH && (
              <g>
                <line
                  x1={padL}
                  x2={width - padR}
                  y1={chartData.refY}
                  y2={chartData.refY}
                  stroke="#F59E0B"
                  strokeWidth="1"
                  strokeDasharray="4 4"
                  opacity="0.7"
                />
                <text
                  x={width - padR - 4}
                  y={chartData.refY - 5}
                  textAnchor="end"
                  fill="#F59E0B"
                  fontSize="10"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {chartData.refLabel}
                </text>
              </g>
            )}

            {/* Active TripleBarrier entry overlay for YES positions in odds view */}
            {effectiveSeries === 'odds' &&
              activeForMarket.slice(0, 2).map((exec) => {
                if (exec.side !== 'YES') return null;
                const yEntry = chartData.toY(exec.entryPrice);
                if (yEntry < padT || yEntry > padT + plotH) return null;
                return (
                  <g key={exec.id}>
                    <line
                      x1={padL}
                      x2={width - padR}
                      y1={yEntry}
                      y2={yEntry}
                      stroke="#10B981"
                      strokeWidth="1"
                      strokeDasharray="2 3"
                    />
                    <text
                      x={padL + 6}
                      y={yEntry - 4}
                      fill="#10B981"
                      fontSize="9.5"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      Entry YES {(exec.entryPrice * 100).toFixed(1)}¢
                    </text>
                  </g>
                );
              })}

            {/* Fill & primary path */}
            <path d={chartData.areaPath} fill="url(#alphaFill)" />
            {chartData.secondaryPath && (
              <path
                d={chartData.secondaryPath}
                fill="none"
                stroke="#10B981"
                strokeWidth="1.5"
                strokeDasharray="3 3"
              />
            )}
            <path
              d={chartData.primaryPath}
              fill="none"
              stroke="#22D3EE"
              strokeWidth="1.75"
            />

            {/* Hover crosshair */}
            {hoverIdx !== null && hoveredPoint && (
              <g>
                <line
                  x1={chartData.toX(hoverIdx)}
                  x2={chartData.toX(hoverIdx)}
                  y1={padT}
                  y2={padT + plotH}
                  stroke="#64748B"
                  strokeWidth="1"
                  strokeDasharray="2 2"
                />
                <circle
                  cx={chartData.toX(hoverIdx)}
                  cy={chartData.toY(
                    effectiveSeries === 'odds' ? hoveredPoint.yesMid : hoveredPoint.btcPrice,
                  )}
                  r="3.5"
                  fill="#090B0E"
                  stroke="#22D3EE"
                  strokeWidth="1.5"
                />
              </g>
            )}

            {/* X-axis edge timestamps */}
            <text
              x={padL}
              y={height - 6}
              fill="#64748B"
              fontSize="10"
              fontFamily="JetBrains Mono, monospace"
            >
              {new Date(points[0].ts).toLocaleTimeString([], {
                hour12: false,
                minute: '2-digit',
                second: '2-digit',
              })}
            </text>
            <text
              x={width - padR}
              y={height - 6}
              textAnchor="end"
              fill="#64748B"
              fontSize="10"
              fontFamily="JetBrains Mono, monospace"
            >
              {new Date(points[points.length - 1].ts).toLocaleTimeString([], {
                hour12: false,
                minute: '2-digit',
                second: '2-digit',
              })}
            </text>
          </svg>
        )}

        {hoveredPoint && (
          <div className="pointer-events-none absolute top-3 left-14 bg-[#090B0E]/95 border border-[#2A3441] px-2.5 py-1.5 text-[11px] tabular flex items-center gap-3">
            <span className="text-[#94A3B8]">
              {new Date(hoveredPoint.ts).toLocaleTimeString([], { hour12: false })}
            </span>
            <span className="text-[#22D3EE]">
              YES {(hoveredPoint.yesMid * 100).toFixed(1)}¢
            </span>
            <span className="text-[#10B981]">
              Model {(hoveredPoint.modelUpProb * 100).toFixed(1)}%
            </span>
            <span className="text-[#F1F5F9]">
              BTC ${hoveredPoint.btcPrice.toFixed(1)}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
