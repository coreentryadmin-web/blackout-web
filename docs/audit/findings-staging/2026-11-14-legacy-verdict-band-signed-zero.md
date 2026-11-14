> **kind:** FINDING

## Legacy verdict-band / header-stream P&L readout printed a self-contradictory signed zero — FIXED

**Where:** two render sites that show the same conceptual number ("P&L from entry" /
"Since flag" / "today") for a Night Hawk Legacy play:
- `LegacyPlayDetailPanel.tsx` — the verdict-band `${spot} {sign}{pct}% from entry|Since flag`
  readout (`movePct`/`sinceFlagPct`/`dayChg`).
- `PlayTerminal.tsx` — the header "LIVE" stream's identical readout, right above the panel
  above on the same single-panel Legacy view (same three branches: `legacyPrimaryPnlPct(play)`,
  `play.stockMovePct` for WATCH/SKIP, `play.stockChangePct`).

**Root cause:** all three branches in both files built their `+`/`""` prefix off the RAW signed
value and handed that same raw value to a separate `toFixed(1)` call:

```tsx
{movePct >= 0 ? "+" : ""}
{movePct.toFixed(1)}% from entry
```

Native `toFixed` preserves the ORIGINAL sign even when the rounded magnitude is exactly zero
(`(-0.03).toFixed(1) === "-0.0"`, confirmed in this sandbox), and all three values here are
genuine, frequently-reachable near-zero cases in real data: `movePct`/`sinceFlagPct` are live
P&L/hypothetical-move percentages for a stock position that can sit a hair underwater, and
`dayChg` is a plain intraday % change that is at its most informative exactly when the stock has
barely moved. So a position down 0.03% from entry rendered the self-contradictory
"**-0.0% from entry**" (and the header stream above it printed the identical "-0.0%" a second
time) — a sign asserting a direction the displayed "0.0" magnitude itself contradicts.

Same bug class, same fix already shipped repeatedly this session for exactly this shape
(`fmtPct`/`fmtSurprisePct`, Vector's `pctDist`/`formatPickPremiumDriftPct`, PRs #7924/#7930) — the
already-correct shared helper, `fmtPct` (`src/lib/fmt-money.ts`, fixed 2026-10-26), was simply not
yet wired into these two un-migrated call sites.

**Evidence (RED → GREEN, isolated via a scratch patch-diff rather than `git stash`):**
- `(-0.03).toFixed(1) === "-0.0"` confirmed directly in Node — the exact native behavior driving
  the bug.
- RED (pre-fix source, two new tests added to `PlayTerminal.ssr.test.ts`): rendering a Legacy
  OPEN play with `pnlPct: -0.03` printed `"-0.0% from entry"`; rendering a WATCH play with
  `stockMovePct: -0.03` printed `"-0.0% · Since flag"` **twice** (header stream + verdict band) —
  2 new test failures, all 35 pre-existing tests in the file still passing.
- GREEN (post-fix): both render `"0.0%"` with no stray sign. Full file: **37/37 passing**.
- Every `*.ssr.test.ts`/`*.test.ts` file under `src/features/nighthawk/command-deck/` re-run
  clean after the fix (no disturbance to any sibling suite).
- `npx tsc --noEmit` clean on Node 20.

**Fix:** replaced all three manual `{sign}{n.toFixed(1)}%` constructions in both files with the
shared `fmtPct(n, 1)` (`src/lib/fmt-money.ts`), which rounds the magnitude first and reapplies
`Math.sign` before formatting — a value whose magnitude rounds to 0 now always renders a bare
`"0.0%"`.

**Fix rationale — why the shared helper, not a local one here:** unlike `legacy-play-geometry.tsx`
(dollar-and-percent distance pair, no existing shared formatter covers that shape, so a local
helper was added there in a sibling fix this round), `fmtPct` already covers this exact
`{sign}{n.toFixed(d)}%` shape precisely and is the established convention this session has reused
repeatedly rather than re-implementing — using it here is strictly the smaller, safer change.

**Blast radius:** the two files render the SAME underlying value in two places on one screen (the
header stream and the verdict band stack vertically on every Legacy play), so the bug was visibly
doubled on every near-zero Legacy position — fixing both call sites together (not just one) was
necessary to actually resolve the user-visible defect, not just half of it.

| **Status** | FIXED |
