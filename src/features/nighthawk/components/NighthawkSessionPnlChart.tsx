"use client";

// The ONLY recharts importer for the analytics panel — split out so the (large) recharts
// bundle is code-split via next/dynamic at the import site, same pattern as
// helix/components/DarkPoolSpark.tsx. Renders the cumulative same-session P&L shape from
// analytics-panel.ts's `sessionPnlCurve` — real data, dynamic re-render on every SWR tick as
// plays resolve through the session (a number changing here is an actual re-fetch, not a
// decorative animation).
import { AreaChart, Area, XAxis, YAxis, Tooltip, ReferenceLine, ResponsiveContainer } from "recharts";
import type { PnlCurvePoint } from "@/features/nighthawk/lib/analytics-panel";
import { makeEndpointDot } from "@/features/nighthawk/lib/recharts-endpoint-dot";

function CurveTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: PnlCurvePoint }> }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="nh-analytics-tooltip">
      <div className="nh-analytics-tooltip-ticker">{p.ticker}</div>
      <div>
        this play {p.pnl_pct >= 0 ? "+" : ""}
        {p.pnl_pct}%
      </div>
      <div>
        cumulative {p.cumulative_pct >= 0 ? "+" : ""}
        {p.cumulative_pct}%
      </div>
    </div>
  );
}

export function NighthawkSessionPnlChart({ points }: { points: PnlCurvePoint[] }) {
  const last = points[points.length - 1];
  // Bull/bear tokens match .nh-deck's --dk-bull/--dk-bear (globals.css) — the same
  // win/loss palette used everywhere else on the desk, not a chart-local color.
  const color = (last?.cumulative_pct ?? 0) >= 0 ? "#00D9A3" : "#F0637C";
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={points} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id="nhSessionPnlGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.4} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <ReferenceLine y={0} stroke="rgba(255,255,255,0.12)" strokeWidth={1} />
        {/* BUG FIX (round 607, tablet-width live-UI sweep): recharts' default category/point
            scale spaces N ticks evenly from x=0 to x=innerWidth INCLUDING the two endpoints —
            there is no half-step inset the way a "band" scale gets. Each tick's <text> still
            renders with text-anchor="middle" centered exactly on that x, so the first tick's
            label is centered AT the chart's own left edge and the last tick's label AT its
            right edge — half of each label's width is mathematically guaranteed to fall
            outside the plotted area. The outer <svg> clips to its own viewBox by default (the
            UA stylesheet's `svg { overflow: hidden }`), so that overflowing half is cut, not
            just visually tight. Confirmed live on prod (desktop 1024px AND 1440px — this is
            not a responsive-width regression, it reproduces at every width because the tick
            math is width-independent): a 5-point session curve rendered "Q NVDA META SPY TSL"
            instead of "QQQ NVDA META SPY TSLA", silently truncating the first and last ticker
            on every session whose edge tickers have more than ~2-3 characters.
            `padding` reserves blank space at both ends of the axis BEFORE the point scale lays
            ticks out, pushing the first/last tick inward by that many px so their centered
            labels have room to render in full without needing any change to the surrounding
            grid/margin or widening the SVG's own clip box (which would risk the label bleeding
            into neighboring panels instead of just being readable). 14px covers a 4-character
            ticker like "TSLA" at this 10px tick font with room to spare; shorter tickers just
            get a little extra breathing room, which is harmless. */}
        <XAxis
          dataKey="ticker"
          tick={{ fill: "#9A9FAB", fontSize: 10 }}
          axisLine={false}
          tickLine={false}
          interval={0}
          padding={{ left: 14, right: 14 }}
        />
        <YAxis hide domain={["auto", "auto"]} />
        <Tooltip content={<CurveTooltip />} cursor={{ stroke: "rgba(154,159,171,0.25)" }} />
        <Area
          type="monotone"
          dataKey="cumulative_pct"
          stroke={color}
          strokeWidth={2}
          fill="url(#nhSessionPnlGrad)"
          dot={makeEndpointDot(color, points.length - 1)}
          isAnimationActive={false}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export default NighthawkSessionPnlChart;
