"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { formatUsd } from "@/lib/jobhook/agent-token";
import type { PricePoint, PricePointKind } from "@/lib/jobhook/token-history";

// Single series (price), so no legend box: the title names it. Revenue buys and penalty sales are
// marked with a shape and a colour (▲ go-hi, ▼ danger; checked for colour-blind separation), with
// a key under the plot and a table view (go-hi is low-contrast on white, so the table is required).
const LINE = "var(--color-tile)";
const REVENUE = "var(--color-go-hi)";
const PENALTY = "var(--color-danger)";
const GRID = "#e3e0d2";
const HEIGHT = 168;
const PAD = { top: 12, right: 14, bottom: 24, left: 92 };

const KIND_LABEL: Record<PricePointKind, string> = {
  launch: "Launch price",
  trade: "Trade",
  revenue: "Revenue buy (a settled job's fee)",
  penalty: "Penalty sale (a lost dispute)",
};

const when = (t: number) =>
  new Date(t * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** The agent token's price over time, from its pool's launch and swaps. */
export function TokenPriceChart({ points, symbol }: { points: PricePoint[]; symbol: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(560);
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const titleId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(240, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const [now] = useState(() => Math.floor(Date.now() / 1000));
  const geo = useMemo(() => {
    const end = Math.max(now, points.at(-1)?.time ?? now);
    const start = Math.min(points[0]?.time ?? end - 3600, end - 60);
    const prices = points.map((p) => p.priceUsdc);
    let lo = Math.min(...prices);
    let hi = Math.max(...prices);
    if (!(hi > lo)) {
      lo = lo * 0.9;
      hi = hi * 1.1 || 1;
    } else {
      const pad = (hi - lo) * 0.08;
      lo -= pad;
      hi += pad;
    }
    const plotW = width - PAD.left - PAD.right;
    const plotH = HEIGHT - PAD.top - PAD.bottom;
    const x = (t: number) => PAD.left + ((t - start) / (end - start)) * plotW;
    const y = (v: number) => PAD.top + (1 - (v - lo) / (hi - lo)) * plotH;
    // Pool prices only move on a swap: a step line, held flat until now.
    let d = "";
    points.forEach((p, i) => {
      d += i === 0 ? `M${x(p.time)} ${y(p.priceUsdc)}` : `H${x(p.time)}V${y(p.priceUsdc)}`;
    });
    if (points.length) d += `H${x(end)}`;
    const area = points.length ? `${d}V${PAD.top + plotH}H${x(points[0].time)}Z` : "";
    const ticks = [hi, (hi + lo) / 2, lo];
    return { x, y, d, area, ticks, start, end, plotH };
  }, [points, width, now]);

  const nearest = (clientX: number, rect: DOMRect) => {
    const px = clientX - rect.left;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(geo.x(p.time) - px) < Math.abs(geo.x(points[best].time) - px)) best = i;
    });
    return best;
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => setHover(nearest(e.clientX, e.currentTarget.getBoundingClientRect()));
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const i = hover ?? points.length - 1;
    setHover(Math.min(points.length - 1, Math.max(0, i + (e.key === "ArrowRight" ? 1 : -1))));
  };

  const h = hover === null ? null : points[hover];
  const marked = points.filter((p) => p.kind === "revenue" || p.kind === "penalty");
  const tradeCount = points.filter((p) => p.kind !== "launch").length;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-2">
        <strong id={titleId} className="text-sm text-[#6b4c0e]">
          ${symbol} price since launch (USDC)
        </strong>
        <button type="button" onClick={() => setTable((v) => !v)} className="text-xs text-[#0b3fb5] underline" aria-pressed={table}>
          {table ? "Show chart" : "Show as table"}
        </button>
      </div>

      {table ? (
        <div className="max-h-[200px] overflow-auto border-2 border-inset-edge bg-white">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 bg-window">
              <tr>
                <th className="px-2 py-1 font-semibold">When</th>
                <th className="px-2 py-1 font-semibold">Event</th>
                <th className="px-2 py-1 text-right font-semibold">Price</th>
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map((p) => (
                <tr key={`${p.block}:${p.tx ?? ""}:${p.kind}`} className="border-t border-[#e3e0d2]">
                  <td className="px-2 py-1">{when(p.time)}</td>
                  <td className="px-2 py-1">{KIND_LABEL[p.kind]}</td>
                  <td className="px-2 py-1 text-right font-mono">{formatUsd(p.priceUsdc)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div ref={ref} className="relative border-2 border-inset-edge bg-white">
          <svg
            width={width}
            height={HEIGHT}
            role="img"
            aria-labelledby={titleId}
            tabIndex={0}
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
            onKeyDown={onKey}
            onBlur={() => setHover(null)}
            className="block touch-none outline-none focus-visible:outline-2 focus-visible:outline-[#0b3fb5]"
          >
            {geo.ticks.map((v, i) => (
              <g key={i}>
                <line x1={PAD.left} x2={width - PAD.right} y1={geo.y(v)} y2={geo.y(v)} stroke={GRID} strokeWidth={1} />
                <text x={PAD.left - 6} y={geo.y(v) + 4} textAnchor="end" className="fill-ink-soft text-[11px]">
                  {formatUsd(v)}
                </text>
              </g>
            ))}
            <text x={PAD.left} y={HEIGHT - 6} className="fill-ink-soft text-[11px]">
              {when(geo.start)}
            </text>
            <text x={width - PAD.right} y={HEIGHT - 6} textAnchor="end" className="fill-ink-soft text-[11px]">
              now
            </text>

            <path d={geo.area} fill={LINE} fillOpacity={0.1} />
            <path d={geo.d} fill="none" stroke={LINE} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />

            {marked.map((p) => {
              const cx = geo.x(p.time);
              const cy = geo.y(p.priceUsdc);
              const up = p.kind === "revenue";
              const pts = up ? `${cx},${cy - 7} ${cx - 6},${cy + 4} ${cx + 6},${cy + 4}` : `${cx},${cy + 7} ${cx - 6},${cy - 4} ${cx + 6},${cy - 4}`;
              return <polygon key={`${p.block}:${p.tx}`} points={pts} fill={up ? REVENUE : PENALTY} stroke="#ffffff" strokeWidth={2} strokeLinejoin="round" />;
            })}

            {h ? (
              <g pointerEvents="none">
                <line x1={geo.x(h.time)} x2={geo.x(h.time)} y1={PAD.top} y2={PAD.top + geo.plotH} stroke="#9a9786" strokeWidth={1} />
                <circle cx={geo.x(h.time)} cy={geo.y(h.priceUsdc)} r={4} fill={LINE} stroke="#ffffff" strokeWidth={2} />
              </g>
            ) : null}
          </svg>

          {h ? (
            <div
              role="status"
              className="pointer-events-none absolute top-2 border-2 border-[#1d1d1d] bg-[#ffffe1] px-2 py-1 text-xs leading-4 shadow-[2px_2px_0_rgba(0,0,0,.3)]"
              style={geo.x(h.time) > width / 2 ? { right: width - geo.x(h.time) + 10 } : { left: geo.x(h.time) + 10 }}
            >
              <b className="block font-mono text-sm text-ink">{formatUsd(h.priceUsdc)}</b>
              <span className="block text-ink-soft">{KIND_LABEL[h.kind]}</span>
              <span className="block text-ink-soft">{when(h.time)}</span>
            </div>
          ) : null}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-soft">
        {tradeCount === 0 ? <span>No trades yet: the price is still the launch price.</span> : <span>{tradeCount} swap{tradeCount === 1 ? "" : "s"} since launch</span>}
        {marked.some((p) => p.kind === "revenue") ? (
          <span className="flex items-center gap-1">
            <svg width="12" height="12" aria-hidden>
              <polygon points="6,1 1,11 11,11" fill={REVENUE} />
            </svg>
            revenue buy
          </span>
        ) : null}
        {marked.some((p) => p.kind === "penalty") ? (
          <span className="flex items-center gap-1">
            <svg width="12" height="12" aria-hidden>
              <polygon points="6,11 1,1 11,1" fill={PENALTY} />
            </svg>
            penalty sale
          </span>
        ) : null}
      </div>
    </div>
  );
}
