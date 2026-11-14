> **kind:** FINDING

## Legacy "Stock peak" bullet painted a flat (exactly 0%) session high bullish green — FIXED

**Where:** `LegacyPlayTechnicalsRail.tsx` (`src/features/nighthawk/components/`) — the "Levels &
technicals" column's "Stock peak" bullet, rendered on the Legacy board's pick-detail rail for every
row carrying a `stockPeakPct`.

| | |
|---|---|
| **Status** | FIXED |

**Root cause:** the bullet's `tone` prop used a strict two-way split with no neutral branch:

```tsx
tone={play.stockPeakPct >= 0 ? "up" : "down"}
```

`play.stockPeakPct` tracks the underlying's session high since entry (`use-legacy-quotes.ts`:
`stockPeakPct: round2(peak)`) and is typed `number | null` in `types.ts`. It starts at exactly `0`
right after entry — before the stock has ticked in either direction — a routine, reachable state,
not a contrived edge. At `0`, the bullet's own TEXT already renders a flat "+0.0%"/"0.0%" (no real
move), but the color still forced the bullish `"up"` tone (green) via `0 >= 0`.

The bug is visible by comparison with its own immediate sibling three lines below in the same
file, "Stock trough" — which already uses the correct three-way shape for the identical
threshold: `tone={play.stockTroughPct < 0 ? "down" : "muted"}` (non-negative → neutral `"muted"`,
never `"up"`). The file even already defines a generic, correctly-shaped helper at the top,
`factorTone(points)` (`>0` → `"up"`, `<0` → `"down"`, else → `"muted"`), used two sections above
for scoring factors — "Stock peak" was the one spot in the file that didn't reuse either existing
correct convention.

Same bug class/shape as this session's prior fixes (#7945/#7946/#7947/#7948/#7955/#7966, #7968):
a strict `>=0 ? bull : bear` split with no neutral branch, painting a genuinely-flat value
bullish.

**Evidence (RED→GREEN, file-copy isolation):**
- Copied the pre-fix file content from `origin/main` over the working file, ran the new test
  file on Node 20: **1 failure** — `tone={play.stockPeakPct >= 0 ? "up" : "down"}` rendered
  `class="legacy-detail-bullet-value is-up"` for a fixture with `stockPeakPct: 0`.
- Restored the fixed file, re-ran: **3/3 pass** (the flat case now renders `is-muted`; two
  non-regression cases confirm a genuinely positive peak still renders `is-up` and a genuinely
  negative peak still renders `is-down`).
- `npx tsc --noEmit` clean (Node 20).

**Fix:** reused the file's own existing `factorTone()` helper (`>0` → `"up"` / `<0` → `"down"` /
else → `"muted"`) for the "Stock peak" bullet's tone, in place of the ad-hoc two-way split —
making it consistent with both the file's own `factorTone` usage and its "Stock trough" sibling,
rather than inventing a new third convention. `.legacy-detail-bullet-value.is-muted { color:
var(--nh-desk-text-secondary) }` (confirmed in `nighthawk-desk-theme.css`) is the correct neutral
ink, not green.

**Blast radius:** single bullet, single file, single root cause — the "Stock trough" bullet three
lines below already uses the correct shape and was not touched. A separate, unrelated instance of
the same bug class was found and fixed in its own PR the same round
(`TerminalPremiumPanels.tsx`'s `TradeSummaryHero` Current/Peak tiles — see
`2026-11-14-nighthawk-trade-summary-hero-tone.md`); kept as two separate single-issue PRs per the
repo's issue-handling policy rather than bundled.

**Why this fix and not an alternative:** considered writing a fresh three-way ternary inline
(matching the trough bullet's own literal shape instead of reusing `factorTone`), but
`factorTone`'s signature and behavior already exactly match what's needed here, and it is already
exported in this same file one screen up — reusing it is strictly less code and removes, rather
than adds, a third ad-hoc tone shape to maintain in this file.
