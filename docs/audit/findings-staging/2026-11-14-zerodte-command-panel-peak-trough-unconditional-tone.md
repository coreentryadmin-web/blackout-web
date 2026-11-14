> **kind:** FINDING

# ZeroDteCommandPanel: three Peak/Trough chips hardcoded their tone color with no sign check at all

| Field | Value |
|---|---|
| **Status** | FIXED |
| **Area** | Night Hawk / Ask Largo standing mandate — command-deck UI (ZERO_DTE + SWING "Terminal v2" detail view) |
| **Severity** | P3 (cosmetic/misleading, not a data-correctness bug — the printed number was always correct, only the color was wrong) |
| **File** | `src/features/nighthawk/command-deck/ZeroDteCommandPanel.tsx` |
| **Found by** | Round 561, continuing round 559's sweep (PR #7975, `PlayTerminal.tsx`'s `PnlPanel`) |

## Root cause

Three Peak/Trough stat chips in `ZeroDteCommandPanel.tsx` hardcoded their tone class with **no
sign check at all** — the identical bug class round 559 fixed in the sibling `PlayTerminal.tsx`'s
`PnlPanel` (PR #7975), reusing the `pnlToneClass()` helper introduced by PR #7972:

1. **Trade-outcome section (CLOSED rows), standalone Peak chip** (was ~line 277):
   `<span className="v nh-deck-pos">{signPct(play.peak)}</span>` — always green, no condition.
2. **Technicals section, Peak chip** (was ~line 428): same pattern, always `nh-deck-pos`.
3. **Technicals section, Trough chip** (was ~line 434): always `nh-deck-neg`, no condition.

`play.peak`/`play.trough` are not guaranteed to be non-negative/non-positive respectively. The
client-side excursion latch, `latchLiveExcursion` (`use-live-marks.ts`), seeds them directly from
the **first** live P&L percentage observed whenever no server-side latch exists yet:

```ts
const peak = pnl == null ? play.peak ?? null : play.peak == null ? pnl : Math.max(play.peak, pnl);
const trough = pnl == null ? play.trough ?? null : play.trough == null ? pnl : Math.min(play.trough, pnl);
```

So a position whose very first observed excursion is already negative gets a genuinely negative
`peak` (which these three spans forced to render hard green), and one whose first observed
excursion is already positive gets a genuinely positive `trough` (forced hard red) — the exact
same reachability `PlayTerminal.tsx`'s `PnlPanel` had, since both reach this seeding path via
`overlayLiveMarks` on the same `TerminalPlay` shape. `ZeroDteCommandPanel.tsx` is the component
`PlayTerminal.tsx` routes ZERO_DTE/SWING plays to for their detail view ("Terminal v2").

Why not caught earlier: every other Peak/Trough-adjacent reading in this same file (`realizedPct`,
`pnlPct`, `rrRatio`) was already written as a correct three-way `clsx(... > 0 && "pos", ... < 0 &&
"neg")` ternary — only these three specific chips, evidently added before that pattern was
established in this file, skipped the check entirely.

## Fix

Imported the existing `pnlToneClass()` helper (`TerminalPremiumPanels.tsx`, PR #7972 — already
imported into this file for other components) and replaced each hardcoded class with
`clsx("v", pnlToneClass(play.peak))` / `clsx("v", pnlToneClass(play.trough))`. `pnlToneClass`
returns `"nh-deck-pos"` for `n > 0`, `"nh-deck-neg"` for `n < 0`, and `undefined` (neutral, no
color class) for `null`/`undefined`/`NaN`/`0` — matching the convention every other tone-colored
value in this file already follows.

## Evidence

RED→GREEN, file-copy isolation (`git show origin/main:<path>` into a `.bak`, never `git stash`,
per this sandbox's shared-`refs/stash` caveat):

- Pre-fix (`ZeroDteCommandPanel.tsx` as it stood on `main`): 5 new regression subtests, 4 fail —
  negative Peak in the Trade-outcome section rendered `nh-deck-pos`, negative Peak in Technicals
  rendered `nh-deck-pos`, positive Trough in Technicals rendered `nh-deck-neg`, and a zero
  reading rendered a hardcoded color class instead of neutral.
- Post-fix: all 5 new subtests pass; full existing `ZeroDteCommandPanel.test.ts` suite (19
  subtests across 6 describe blocks) passes; the whole `src/features/nighthawk/command-deck/`
  test directory (547 subtests across 17 suites) passes; `npx tsc --noEmit` clean. Run on Node
  20.20.0 (`/opt/node20/bin`), not the sandbox's default Node 22.

One test regex trap worth recording: `TradeExcursionGraphic` (`TerminalPremiumPanels.tsx`), which
renders earlier on the same page for any ZERO_DTE/SWING play, has its own unrelated "Peak" label
using a *different*, already-sign-correct class scheme (`v dn`/`v up`). The regression tests scope
their match to text after the "Technicals · gates · factors" heading so they can't accidentally
pass against that other label.

## Blast radius

Scoped to exactly these three call sites in one file. No other file in the repo carries the same
unconditional pattern outside `src/features/nighthawk/command-deck/PlayTerminal.tsx`'s own `PnlPanel`
(lines ~958-959), which round 559's own PR #7975 already fixes (open, unmerged at time of writing —
left untouched here per this round's explicit instructions, to avoid racing that PR). A full
repo-wide sweep (`grep -rn "nh-deck-pos\|nh-deck-neg" src --include="*.tsx"`) found no further
unconditional hits: `LegacyPlayDetailPanel.tsx`'s static "Cleared standard publish gates." label and
`legacy-play-geometry.tsx`'s Stop/Target level chips are intentionally role-colored (stop = always
risk/red, target = always reward/green — these are fixed price *levels*, not sign-ambiguous P&L
excursions), not instances of this bug.

## Fix rationale

Reused the existing `pnlToneClass()` helper rather than re-deriving a three-way ternary a fourth
time in this file (the pattern this file already uses inline for `pnlPct`/`realizedPct`/`rrRatio`)
— same choice round 559 made in `PlayTerminal.tsx`, keeping the sign-to-color mapping defined once.
Deliberately left `rrRatio`'s own asymmetric `>= 2` / `< 1` tone check untouched — that's intentional
domain logic (a risk:reward ratio has a meaningful "good" threshold above 1, not a true zero-sign
split) and is unrelated to this bug class.
