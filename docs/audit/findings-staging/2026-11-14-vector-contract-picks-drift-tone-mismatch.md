> **kind:** FINDING

# VectorContractPicksCard drift chip could color green/red on a value that displays as "0%"

| **Status** | FIXED |
|---|---|

## Root cause

Round 551's "sign-ternary" audit (the lineage this file documents: #7930 fixed the exact same
bug class in `src/features/vector/lib/vector-pick-live-status.ts`'s `signedWholePct`/
`formatPickPremiumDriftPct`) found that fix left a real blast-radius gap in
`src/features/vector/components/VectorContractPicksCard.tsx`:

- **Row chip (list view)**: text already went through the fixed `formatPickPremiumDriftPct`
  (rounds the magnitude first, then reapplies the sign — a drift that rounds to exactly 0%
  always renders a bare `"0%"`, never `"-0%"`/`"+0%"`), but the **color** class was still decided
  independently off the **raw, unrounded** value: `(pick.premiumPctFromEntry ?? 0) >= 0 ? "up" :
  "down"`. A drift like `-0.3` renders the text `"0%"` (correctly neutral) while still painting
  the chip emerald/green ("up") — a direction the displayed magnitude flatly contradicts.
- **Drawer tile ("Live premium" vs pick, open position detail)**: this second call site never
  went through the fix at all — both its text AND color were still the exact pre-#7930 pattern:
  `open.premiumPctFromEntry >= 0 ? "+" : ""` followed by a separate `open.premiumPctFromEntry
  .toFixed(0)`, with the color also keyed off the same raw `>= 0` comparison. `(-0.3).toFixed(0)
  === "-0"`, so this call site could render the literal self-contradictory `"-0%"` text (the
  original bug, unfixed here) on top of a green "up" color (the compounding color bug).

`premiumPctFromEntry` is `premiumDriftPct(entryMid, liveMid)` — a live mid-vs-pick-time-mid
percentage that can sit anywhere near zero in real trading (e.g. entry mid $1.00 vs a live mid of
$0.997), so both defects are reachable with ordinary live quote noise, not just a contrived edge
case.

## Fix

Extracted one shared, exported tone helper in `vector-pick-live-status.ts`,
`pickPremiumDriftTone(pct)`, that rounds **exactly** the way `signedWholePct` does
(`Math.sign(pct) * Math.round(Math.abs(pct))`) before deciding `"up" | "down" | "flat"` — so text
and color can never disagree again. Routed both `VectorContractPicksCard.tsx` call sites through
it for color, and routed the drawer tile's text through the already-fixed
`formatPickPremiumDriftPct` instead of re-deriving the sign/`toFixed` inline. Added a `flat` CSS
variant (`vector-contract-pick-drift-flat` / `vector-pick-stat-delta--flat`, muted `text-white/50`,
matching the existing neutral-tone convention elsewhere in this file) alongside the existing
`-up`/`-down` pair, since neither pair previously had a third, neutral option.

## Evidence

- RED (pre-fix source, file-copy isolated — not `git stash`, per sandbox discipline):
  `VectorContractPicksCard.test.ts`'s new regression test failed (`doesNotMatch` on the raw
  `premiumPctFromEntry >= 0` pattern) — 4 pass / 1 fail.
- GREEN (post-fix): same scoped run, 35/35 pass across
  `vector-pick-live-status.test.ts` + `VectorContractPicksCard.test.ts` (Node 20.20.0,
  `--experimental-test-module-mocks`).
- `npx tsc --noEmit` clean on Node 20.

## Blast radius

Both call sites in `VectorContractPicksCard.tsx` (list row chip + drawer "Live premium" tile) are
the only consumers of `premiumPctFromEntry`'s display formatting; both are now routed through the
same two shared helpers (`formatPickPremiumDriftPct` for text, `pickPremiumDriftTone` for color),
so there is no third copy of this logic left to drift.

## Fix rationale

Deliberately left `signedWholePct`/`formatPickPremiumDriftPct` itself untouched (already correct
since #7930) and did not touch any other Vector/Night Hawk file in this pass — this is a
single, scoped fix for the one component #7930's blast-radius check missed.
