> **kind:** FINDING

# Repo-wide `shiftDelta` sibling sweep: 3 more un-migrated raw-tone call sites (GexHeatmap 3rd site, SPX, Vector)

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (correctness — a cosmetic color/arrow mismatch, not a data error; same bug class fixed 4x already today) |

## Root cause

Earlier today, four call sites of the same bug shape were found and fixed: a per-strike/per-cell
drift badge whose TEXT correctly routes through the sign-safe, rounding-consistent
`fmtShiftPercentForStrike`/`shiftPercentForStrike` (shift-math.ts), but whose COLOR/tone decided
its CSS class off the RAW, un-rounded `shiftDelta` with a bare `>= 0` (or `> 0`) ternary — no
neutral/flat branch. A strike whose shift rounds to a displayed "0%" (including the common case
of an exactly-unchanged $0 delta on a quiet strike) still painted a non-neutral color, because
`0 >= 0` (or `0 > 0`) resolves to a fixed, wrong side.

A repo-wide sweep (`grep -rn "shiftDelta"` + the underlying helper names
`matrixShiftDeltaForStrikeScoped`/`fmtShiftPercentForStrike`/`shiftToneForStrike`/
`shiftToneFromPct`) found **three more call sites still carrying the un-migrated raw ternary**,
across three desks:

1. **`GexHeatmap.tsx`'s matrix row-header strike cell** (Thermal desk) — a THIRD call site in
   this same file, distinct from the already-fixed `ExposureProfile` chip. Label used
   `fmtShiftPercentForStrike(rowTotal, shiftDelta)`; color used
   `shiftDelta != null && shiftDelta >= 0 ? "text-bull" : "text-bear"` directly, no flat branch.
2. **`SpxGexMatrixHeatmap.tsx`'s matrix row-header strike cell** (SPX desk, display-only — not
   trading-decision logic) — identical shape: `driftLabel` rounds first via
   `fmtShiftPercentForStrike`, but color used the same raw `shiftDelta != null && shiftDelta >= 0
   ? "text-bull" : "text-bear"`.
3. **`vector-odte-matrix-rows.ts`'s `buildOdteMatrixRows` + its consumer
   `VectorOdteMatrixRail.tsx`'s `MatrixRow`** (Vector desk) — the row builder only exposed the
   raw `shiftDelta` to the consumer (no tone field at all), and the consumer decided BOTH the
   badge CSS tone (`is-pct-pos`/`is-pct-neg`, no `is-pct-flat` branch even though that CSS class
   already exists for the sibling Thermal badge) AND the ▲/▼ arrow glyph off
   `row.shiftDelta != null && row.shiftDelta >= 0` directly.

## Fix

All three now derive tone from the SAME rounded percent the label already uses, via the existing
`shiftToneFromPct`/`shiftPercentForStrike` helpers (shift-math.ts) — no new logic invented, same
pattern as the four earlier fixes today:

- `GexHeatmap.tsx` (site 3): `const shiftTone = shiftToneFromPct(shiftPercentForStrike(rowTotal, shiftDelta))`,
  color now `shiftTone === "pos" ? "text-bull" : shiftTone === "neg" ? "text-bear" : "text-sky-300"`
  (matching this file's own established flat-tone convention — `SHIFT_FLAT_HEX` is literally
  sky-300's hex, and `text-sky-300` is already used as the neutral color elsewhere in this file).
- `SpxGexMatrixHeatmap.tsx`: identical fix, same helpers (newly imported —
  `shiftPercentForStrike`/`shiftToneFromPct` were not previously imported in this file), same
  `text-sky-300` flat convention.
- `vector-odte-matrix-rows.ts`: `OdteMatrixRow` gained a new `shiftTone: "pos" | "neg" | "flat"`
  field, computed once in `buildOdteMatrixRows` via `shiftToneFromPct(shiftPercentForStrike(n,
  shiftDelta))`. `VectorOdteMatrixRail.tsx`'s `MatrixRow` now reads `row.shiftTone` for both the
  CSS class (`is-pct-pos`/`is-pct-neg`/`is-pct-flat`) and the arrow glyph
  (`▼`/`▲`/`●` for neg/pos/flat). The `.vector-odte-matrix-row .is-pct-flat` CSS rule did not
  exist yet (unlike `.thermal-compact-cell-pct.is-pct-flat`, which already did) — added it,
  matching the sibling badge's flat color (`rgba(224, 242, 254, 0.95)`).

## Evidence (RED → GREEN)

New test file `src/features/thermal/components/GexHeatmap-SpxVector-shift-tone.test.ts`, same
discipline as the sibling `GexHeatmap-ThermalCompactMatrix-shift-tone.test.ts` written earlier
today (these components are too large to exercise through a full render in a test file; sites 1-2
are pinned at the source level via regex — must route through the rounding-consistent helper, must
never reintroduce the raw two-way ternary; site 3 is pinned BEHAVIORALLY against the real,
directly-testable `buildOdteMatrixRows` function).

- RED (checked out the pre-fix originals from `origin/main` via `git show`, swapped them in,
  re-ran): all 7 new tests fail —
  `# pass 0` / `# fail 7` (confirmed with `npx tsx --experimental-test-module-mocks --test`).
- GREEN (fixed files restored): `# pass 7` / `# fail 0`.
- The key behavioral case (test 6): a strike with baseline $1,000,000 and a $3,000 build
  (+0.3%, rounds to a displayed "0%") now gets `shiftTone: "flat"` — pre-fix, the raw `3000 >= 0`
  check would have painted it bullish.
- Also re-ran the full pre-existing suites for the touched files — no regressions:
  `src/features/vector/lib/vector-odte-matrix-rows.test.ts`,
  `src/features/thermal/lib/gex-heatmap/shift-math.test.ts`,
  `src/features/thermal/components/GexHeatmap-ThermalCompactMatrix-shift-tone.test.ts` — combined
  37/37 pass.
- `npx tsc --noEmit`: clean.

## Blast radius

Three files changed (`GexHeatmap.tsx`, `SpxGexMatrixHeatmap.tsx`,
`src/features/vector/lib/vector-odte-matrix-rows.ts`) plus one consumer
(`VectorOdteMatrixRail.tsx`) and one CSS addition (`globals.css`, the missing
`.vector-odte-matrix-row .is-pct-flat` rule). Confirmed via a full repo-wide grep (`shiftDelta`,
and separately the shared helper names) that no other call site of this bug shape remains —
`GexMatrixShiftBadge.tsx`/`GexShiftLeadersStrip.tsx` (checked: colored by call/put side, not
shift tone — different, already-correct pattern) and the Night Hawk/Meridian files that mention
`fmtShiftPercentForStrike` in comments (checked: comment-only references to the sibling bug class
for THEIR OWN unrelated rounding fixes, not actual importers of this module) are not instances of
this bug. Not touched: the four call sites already fixed earlier today
(`GexHeatmap.tsx`'s `ExposureProfile`, `ThermalCompactMatrix.tsx`), `GexMatrixShiftBadge.tsx`,
`GexShiftLeadersStrip.tsx`, `wallStrengthShift`/`fmtWallStrengthShiftPct` (a different,
magnitude-based, already sign-safe helper with no raw-tone caller).

## Files

- `src/features/thermal/components/GexHeatmap.tsx` — 3rd call site's tone fix
- `src/features/spx/components/SpxGexMatrixHeatmap.tsx` — tone fix + new imports
- `src/features/vector/lib/vector-odte-matrix-rows.ts` — new `shiftTone` field on `OdteMatrixRow`
- `src/features/vector/components/VectorOdteMatrixRail.tsx` — consumes `row.shiftTone` instead of raw `row.shiftDelta`
- `src/app/globals.css` — added `.vector-odte-matrix-row .is-pct-flat`
- `src/features/thermal/components/GexHeatmap-SpxVector-shift-tone.test.ts` — new regression test
- `docs/audit/findings-staging/2026-11-14-shiftdelta-tone-sibling-sweep.md` — this file
