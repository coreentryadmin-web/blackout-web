> **kind:** FINDING

# GexHeatmap matrix strike-column drift badge painted bull/bear off the RAW shift delta, missed by two earlier same-day fixes to its own sibling call sites

| **Status** | FIXED |
|---|---|

## Root cause

`GexHeatmap.tsx`'s matrix strike-column drift badge (the `.thermal-matrix-strike-pct` span
under each strike's price, e.g. "+3%"/"−3%"/"0%") decided its `text-bull`/`text-bear` color
off the raw, un-rounded `shiftDelta`:

```ts
const shiftPctLabel =
  !isSpot && shouldShowMatrixDriftPct(strikeIdx, spotStrikeIdx)
    ? fmtShiftPercentForStrike(rowTotal, shiftDelta)
    : null;
...
className={clsx(
  "thermal-matrix-strike-pct",
  !shift?.available && shiftDelta != null && "opacity-75",
  shiftDelta != null && shiftDelta >= 0 ? "text-bull" : "text-bear"
)}
```

`shiftPctLabel` is built by `fmtShiftPercentForStrike(rowTotal, shiftDelta)`, which rounds the
percent magnitude FIRST and reads sign off the ROUNDED value — so a tiny $ delta against a
large baseline (e.g. an exactly-unchanged $0 delta on a quiet strike, or any delta small enough
to round to 0%) renders a plain, unsigned "0%" label while the raw `shiftDelta >= 0` ternary
still resolves to a non-neutral branch (`0 >= 0` is true → `text-bull`), painting green next
to flat text.

**This is the identical bug class two sibling call sites in this exact same file/its sibling
component were already fixed for earlier TODAY** — round 547 fixed the text-only sign bug on
this same chip family, and round 553
(`GexHeatmap-ThermalCompactMatrix-shift-tone.test.ts`) explicitly fixed the color/tone version
of this bug for `GexHeatmap.tsx`'s `ExposureProfile` strip (`shiftTone = shiftToneFromPct(shiftPct)`)
and `ThermalCompactMatrix.tsx`'s per-cell DR% badge (`shiftToneForStrike`) — but this THIRD call
site, reading the same `shiftDelta`/`fmtShiftPercentForStrike` pair a few lines apart in the
same file, was never switched over. `shiftToneFromPct`/`shiftPercentForStrike` were already
imported at the top of this file for the other two fixes, so no new import was needed here
either — same shape as round 553's own finding, which made the identical observation about its
two call sites.

## Fix

Added `const shiftTone = shiftToneFromPct(shiftPercentForStrike(rowTotal, shiftDelta));` right
after `shiftPctLabel` (the same rounded percent, computed once), and changed the className
ternary to `shiftTone === "pos" ? "text-bull" : shiftTone === "neg" ? "text-bear" : undefined` —
the flat branch simply omits the bull/bear class, leaving `.thermal-matrix-strike-pct`'s
existing neutral base color (`rgba(186, 230, 253, 0.92)`), the same "no extra class for flat"
pattern this call site's own stylesheet already uses elsewhere (no new CSS rule needed, unlike
the sibling Vector-desk fix in the companion PR which did need one).

## Evidence

- RED (pre-fix source via `git show origin/main:...`, isolated copy, restored after): new test
  file `GexHeatmap-matrix-strike-pct-shift-tone.test.ts` — 2/3 source-grep assertions failed
  (the `shiftTone` wiring and the "no raw ternary" assertions both failed against the unfixed
  source).
- GREEN (post-fix): same 3 tests pass; full sibling suite (`GexHeatmap-ThermalCompactMatrix-shift-tone.test.ts`,
  `GexHeatmap-shift-pct-signed-zero.test.ts`, 6 other `GexHeatmap-*.test.ts` files,
  `shift-math.test.ts`) — 53/53 pass (Node 20.20.0, `--experimental-test-module-mocks`).
- `npx tsc --noEmit` clean on Node 20.

## Blast radius

One call site, one file. `shiftPercentForStrike`/`fmtShiftPercentForStrike`/`shiftToneFromPct`
were already imported at the top of `GexHeatmap.tsx` for the round-553 fix, so this change adds
no new imports and touches no other file. A companion PR fixes the same root cause's third
occurrence in a different component (`VectorOdteMatrixRail.tsx`, the Vector desk's own ODTE
matrix rail), found while auditing this file for the same pattern.

## Fix rationale

Reused the exact same `shiftToneFromPct(shiftPercentForStrike(...))` composition round 553
already used for this file's `ExposureProfile` strip, rather than introducing a different
tone-derivation path for this third call site — keeps all three of this file's/its sibling's
shift-tone decisions byte-identical in approach, so a future audit pass greps one pattern
instead of three near-misses.
