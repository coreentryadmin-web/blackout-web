> **kind:** FINDING

# Thermal GEX shift chips could paint green/red on a strike that displays "0%" (or is exactly unchanged)

| **Status** | FIXED |
|---|---|

## Root cause

Round 547's fix (commit `cf030ef37`, PR #7954, `GexHeatmap-shift-pct-signed-zero.test.ts`) made the
per-strike "shift %" chip's **text** route through the already-correct, already-imported
`fmtShiftPercentForStrike` helper (`shift-math.ts`), which rounds the magnitude first and reads the
sign off the *rounded* value — so a strike whose shift rounds to 0% always renders a plain `"0%"`,
never a self-contradictory `"-0%"`/`"+0%"`.

That fix never touched the same chip's **color**, and the identical bug class exists at two
separate call sites, each deciding tone off the RAW, un-rounded `$`-delta with no neutral branch:

- `GexHeatmap.tsx`'s `ExposureProfile` (the main heatmap's per-strike shift badge):
  `const shiftBuilt = shiftDelta != null && shiftDelta > 0;` — `shiftDelta > 0` is **false** for an
  exactly-unchanged `$0` delta, so that strike's chip painted **red** ("melted") with the tooltip
  literally reading `"melted $0"`, while the text beside it read a plain `"0%"`.
- `ThermalCompactMatrix.tsx`'s per-cell DR% badge (the compact/near-term matrix desk):
  `shiftDelta != null && shiftDelta >= 0 ? "is-pct-pos" : "is-pct-neg"` — `shiftDelta >= 0` is
  **true** for the same `$0` case, so that chip painted **green**, again against a plain `"0%"`
  text.

An exactly-unchanged `$0` delta at a given strike/expiry is not a contrived edge case — it is the
common, everyday state for any quiet strike with no new flow since the shift window started, which
is most strikes on most refreshes. A near-zero-but-nonzero delta (e.g. `±0.3%`, which both call
sites' own text already rounds down to `"0%"`) is equally ordinary.

Confirming the design already anticipated a third state: `globals.css` already defines
`.thermal-compact-cell-pct.is-pct-flat` (a neutral, muted color) — it simply had **no caller**
anywhere in the codebase before this fix, a dead CSS rule left over from an incomplete migration.

## Fix

Added two shared, exported helpers to `shift-math.ts` — `shiftToneFromPct(pct)` and the convenience
wrapper `shiftToneForStrike(currentValue, delta)` — that round **exactly** like
`fmtShiftPercentForStrike` (`Math.sign(pct) * Math.round(Math.abs(pct))`) before returning
`"pos" | "neg" | "flat"`, so a chip's color can never disagree with its own text again. Routed both
call sites through it:

- `GexHeatmap.tsx`: `shiftHex` now has three branches (`SHIFT_BUILD_HEX` / `SHIFT_MELT_HEX` / a new
  `SHIFT_FLAT_HEX = "#7dd3fc"`, reusing the same neutral sky-blue this file's own flip-migration
  indicator already uses for its own 3-way up/down/flat decision a few hundred lines below), and the
  tooltip verb is now `"built" / "melted" / "held"` (mirroring the "held" convention this same file's
  `fmtPtsDelta` already uses for its own exact-zero case).
- `ThermalCompactMatrix.tsx`: `pctToneClass` now has a third `"is-pct-flat"` branch, finally giving
  the already-defined CSS rule a caller.

## Evidence

- RED (pre-fix source, file-copy isolated — not `git stash`, per sandbox discipline): the new
  `GexHeatmap-ThermalCompactMatrix-shift-tone.test.ts` failed 5/5 against the original
  `GexHeatmap.tsx`/`ThermalCompactMatrix.tsx`/`shift-math.ts`; `shift-math.test.ts`'s new
  `shiftToneFromPct`/`shiftToneForStrike` describe block failed 6/6 (the functions did not exist
  yet).
- GREEN (post-fix): `shift-math.test.ts` + the new test file + the pre-existing
  `GexHeatmap-shift-pct-signed-zero.test.ts` — **36/36 pass** (Node 20.20.0,
  `--experimental-test-module-mocks`). Full `src/features/thermal/**/*.test.ts` sweep — **104/104
  pass**, no regressions.
- `npx tsc --noEmit` clean on Node 20.

## Blast radius

Checked every call site of the raw `shiftDelta > 0` / `shiftDelta >= 0` tone pattern in both files —
only the two described above exist. A third, lower-impact instance (`GexShiftProfile`'s Δ-ladder bar,
`built = r.delta > 0`) was deliberately left alone: that bar's width is already forced to `0` for an
exact-zero delta (`r.delta !== 0 ? ... : 0`), so there is no visible color on a zero-width bar — no
real user-visible contradiction to fix there, and touching it would be scope creep beyond this
finding's evidence.

## Fix rationale

Centralizing the rounding in one pair of exported helpers (rather than hand-rolling the same
`Math.sign`/`Math.round` dance at each call site, as `fmtShiftPercentForStrike` and
`fmtWallStrengthShiftPct` already independently do) guarantees text and tone can never drift apart
again at either site, and gives any future third call site a ready-made, already-tested helper
instead of a fourth hand-rolled copy of this bug class. Deliberately did not touch `wallStrengthShift`
callers (a different, magnitude-based convention already covered by its own `built` boolean and its
own existing tests) or any file outside this pair.
