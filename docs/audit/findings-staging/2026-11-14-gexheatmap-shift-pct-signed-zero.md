> **kind:** FINDING

## GexHeatmap's per-strike shift chip could render a self-contradictory "-0%" — FIXED

| **Status** | FIXED |
|---|---|
| **Area** | Thermal — GEX matrix per-strike wall-shift chip (`GexHeatmap.tsx`) |
| **File** | `src/features/thermal/components/GexHeatmap.tsx` |
| **Severity** | P3 — display/trust defect, no trading-decision impact (pure display) |

## Root cause

The per-strike "shift %" badge (how much a strike's wall built/melted over the shift window)
decided its sign off the RAW, un-rounded `shiftPct` value directly
(`shiftPct >= 0 ? "+" : ""`) and then separately called `.toFixed(0)` on that same raw value.
`.toFixed` preserves the ORIGINAL sign even once the rounded magnitude is exactly 0 —
`(-0.3).toFixed(0) === "-0"` — so a strike whose shift rounded to 0% but was genuinely negative
(melting by a hair, e.g. `shiftPct = -0.3`) rendered the self-contradictory text `"-0%"`: the
`>= 0` ternary correctly supplied an empty prefix for the negative raw value, but `.toFixed(0)`
then stamped a literal minus sign back onto the rounded-away magnitude anyway.

This is the exact bug class `fmtShiftPercentForStrike` (`shift-math.ts`) was already written to
fix — its own doc comment: *"Sign is read off the ROUNDED value, not the raw one, so a magnitude
that rounds to exactly 0 (e.g. -0.3%) reads '0%', never a misleading signed '−0%'."* `GexHeatmap.tsx`
already imports `fmtShiftPercentForStrike` and uses it correctly for a sibling matrix-level shift
badge (~line 3972) — but the per-strike row chip (~line 1017, pre-fix) had its own independent,
never-migrated inline implementation that bypassed the already-correct, already-imported helper
entirely.

## Evidence

```js
// GexHeatmap.tsx's pre-fix inline logic, reproduced:
const shiftPct = -0.3;                       // a strike melting by a hair
const sign = shiftPct >= 0 ? "+" : "";       // "" (correct so far — -0.3 is negative)
const text = `${sign}${shiftPct.toFixed(0)}%`;
console.log(text);                           // "-0%"  <- self-contradictory, pre-fix

// fmtShiftPercentForStrike (already correct, already imported, already used elsewhere in the
// same file) rounds the MAGNITUDE first, then reads the sign off the ROUNDED result:
// Math.sign(-0.3) * Math.round(Math.abs(-0.3)) === -1 * 0 === -0 -> sign resolves to "" -> "0%"
```

## Fix

Replaced the inline raw-sign-plus-separate-`.toFixed` logic with a direct call to the already-
imported, already-correct `fmtShiftPercentForStrike(r.value, shiftDelta)` — the same helper this
file already uses for the matrix-level shift badge. No new import was needed. The gating
`shiftPct != null` check (fed by the pure `shiftPercentForStrike`) is unchanged — only the
rendered text at this one call site was reimplemented.

## Blast radius

Single file, single call site (the per-strike shift chip). The sibling matrix-level shift badge
in the same file was already correct and untouched. `shift-math.ts` itself (the source of truth
for both `shiftPercentForStrike` and `fmtShiftPercentForStrike`) was not touched — it was already
correct; this was purely a call-site wiring gap where one of two consumers in the same file never
got migrated to the already-fixed shared formatter.

## Test (RED → GREEN proven via file-copy isolation, not `git stash`)

New file `src/features/thermal/components/GexHeatmap-shift-pct-signed-zero.test.ts` (3 tests,
source-text-matching style, matching this directory's existing convention for this
too-large-to-fully-render component — see `GexHeatmap-header-change-pct.test.ts` for precedent):
- the per-strike shift chip must call `fmtShiftPercentForStrike(r.value, shiftDelta)`.
- the raw `shiftPct >= 0 ? "+" : ""` / bare `.toFixed(0)` pattern must never reappear.
- `fmtShiftPercentForStrike` itself (direct unit check) renders a tiny melt as a plain `"0%"`,
  never `"-0%"`/`"+0%"`.

Pre-fix (component reverted to `origin/main`'s copy via file-copy, test kept): 2/3 fail (the two
source-pattern checks — the call site was not yet wired to the helper). Post-fix: 3/3 pass.

`npx tsc --noEmit` clean on Node 20 (`/opt/node20/bin`).
