> **kind:** FINDING

# Night Hawk Session Analytics: "Latest session P&L" chart silently truncates the first and last ticker on its x-axis

| Field | Value |
|---|---|
| **Status** | FIXED |
| **Area** | Night Hawk 0DTE — Session Analytics panel (`NighthawkAnalyticsPanel.tsx`'s "Latest session P&L" curve) |
| **Severity** | P2 (display — the chart's own x-axis labels misrepresent which tickers they belong to; no data-correctness issue, the tooltip/underlying data are correct) |
| **File** | `src/features/nighthawk/components/NighthawkSessionPnlChart.tsx` |
| **Found by** | Round 607, live-UI tablet (1024px) sweep of Vector/Helix/Night Hawk, cross-checked at 1440px/430px per the standing `docs/audit/LIVE-UI-CONNECTION.md` recipe |

## Root cause

`NighthawkSessionPnlChart` renders the session's cumulative P&L curve with `<XAxis dataKey="ticker"
... interval={0} />` and no `padding`. Recharts' default category/point-scale axis spaces N ticks
evenly across the FULL plot width, placing the first tick's x-position at exactly `x=0` and the
last tick's at exactly `x=innerWidth` — there is no half-step inset the way a "band" scale would
give it. Each tick's `<text>` still renders with `text-anchor="middle"`, centered ON that x, so the
first tick's label is centered AT the chart's own left edge and the last tick's label AT its right
edge. Half of each edge label's rendered width is therefore mathematically guaranteed to fall
outside the plotted area — and the browser's default UA stylesheet clips an `<svg>`'s content to its
own viewBox (`svg { overflow: hidden }`), so that overflowing half is not just visually tight, it is
actually cut off the page.

This is **width-independent** — the tick math produces this result at any container size, so it is
not a tablet-specific regression, but it was caught during a 1024px tablet sweep (and independently
reproduced at 1440px in the same pass) because the panel's "Latest session P&L" section only
renders real content once a session has resolved plays, and a prior sweep (round 604) had not yet
reached a session with resolved data.

## Evidence

Live production, `/nighthawk?view=ZERO_DTE`, Session Analytics expanded, real 5-resolved-play
session (2026-11-05: QQQ/NVDA/META/SPY/TSLA), both desktop widths:
- **1024×1366 (desktop UA):** x-axis rendered `Q NVDA META SPY TSL` — "QQQ" truncated to "Q",
  "TSLA" truncated to "TSL".
- **1440×900 (desktop UA):** identical truncation, confirming this is not a tablet-only artifact.

Isolated local reproduction (real Chromium, real `recharts`/`react`/`react-dom` UMD builds from
this repo's own `node_modules`, no network): a 5-point `AreaChart` with the exact same
`dataKey="ticker"`/`interval={0}` XAxis config rendered `QQ ... TSLA` (first label's leading "Q"
cut) with no `padding`, and `QQQ ... TSLA` in full once `padding={{ left: 14, right: 14 }}` was
added — isolating the fix to the one prop change, independent of any production data or layout
noise.

Regression test (`NighthawkSessionPnlChart.test.ts`) calls the component directly as a plain
function (it uses no hooks, so this returns its element tree synchronously with no DOM/
`ResponsiveContainer` measurement needed) and walks the tree for the `XAxis` element, asserting it
carries a positive `padding.left`/`padding.right`. RED (reverting the `padding` prop) → GREEN
(prop restored), both confirmed on Node 20.20.2 (`/opt/node20/bin`).

## Fix

Added `padding={{ left: 14, right: 14 }}` to the `<XAxis>`. This reserves blank space at both ends
of the axis BEFORE recharts lays the point scale out, pushing the first/last tick's center inward
by 14px so their full labels have room to render — 14px comfortably covers a 4-character ticker
("TSLA") at this chart's 10px tick font, with shorter tickers simply getting a little extra
breathing room either side, which is harmless. No change to the surrounding grid/margin, and no
change to the SVG's own clip behavior (an alternative fix — setting `overflow: visible` on the
chart's `<svg>` globally — was considered and rejected: it would let a sufficiently long label
bleed into the next grid column/panel instead of just being readable, which is a worse failure
mode for a dense multi-panel analytics layout like this one).

## Blast radius

`NighthawkSessionPnlChart` is a single-purpose, single-call-site component (only
`NighthawkAnalyticsPanel.tsx`'s "Latest session P&L" / "Today's session P&L" section imports it) —
no other file renders this chart. Checked for the same `dataKey=... interval={0}` pattern with no
`padding` elsewhere in the Night Hawk / Vector / Helix surfaces this round covers
(`grep -rn "interval={0}" src/features --include="*.tsx"`); the only other hits already either
`hide` their XAxis entirely (`PlayMarkHistoryChart.tsx`) or use a numeric/time axis (not a
point-scale category axis, so this specific edge-centering issue does not apply), so this fix is
scoped to the one component that actually had the defect.

## Fix rationale

`padding` on the `XAxis` is recharts' own supported mechanism for exactly this situation (reserving
edge space on a category/point-scale axis) — chosen over widening the chart's `margin` (which would
shift the WHOLE plot area rather than just pushing the edge ticks inward, needlessly shrinking the
plotted curve itself) or writing a custom tick renderer with per-position text-anchor adjustment
(more code, more surface for a future edit to drift from, for no benefit over the built-in prop).
