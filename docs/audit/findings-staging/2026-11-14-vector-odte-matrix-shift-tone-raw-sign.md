> **kind:** FINDING

# Vector ODTE matrix rail drift chip (▲/▼ + color) painted off the RAW shift delta while its own text rounded to "0%"

| **Status** | FIXED |
|---|---|

## Root cause

`VectorOdteMatrixRail.tsx`'s per-strike drift chip (the small `▲+N% / ▼−N%` badge next to each
strike's GEX $ value) decided its arrow glyph AND its CSS tone class off the raw, un-rounded
`row.shiftDelta` ($ delta over the shift window):

```ts
const pctTone =
  row.driftLabel == null || row.driftLabel === "—"
    ? ""
    : row.shiftDelta != null && row.shiftDelta >= 0
      ? "is-pct-pos"
      : "is-pct-neg";
...
{row.shiftDelta != null && row.shiftDelta >= 0 ? "▲" : "▼"}
{row.driftLabel.replace(/^[+−-]/, "")}
```

`row.driftLabel` itself is built by `fmtShiftPercentForStrike(n, shiftDelta)`
(`shift-math.ts`), which rounds the magnitude FIRST and reads its own sign off the ROUNDED
value — so a tiny `$`-delta against a large baseline (e.g. a $400 shift against a ~$1M strike,
well within normal intraday noise) renders a plain, unsigned `"0%"` label while `shiftDelta`
itself is still some nonzero number. `0 >= 0` is true, `-400 >= 0` is false — either way the
chip painted a non-neutral green-▲ or red-▼/color next to text that reads a flat "0%", a
self-contradictory render. This is the identical bug class two sibling call sites in this same
repo's `GexHeatmap.tsx` (`ExposureProfile` strip) and `ThermalCompactMatrix.tsx` (per-cell DR%
badge) were ALREADY fixed for today (round 553, `shiftToneFromPct`/`shiftToneForStrike`,
`is-pct-flat`) — this Vector-desk call site, reading the exact same `shift-math.ts` module, was
never switched over.

## Fix

- `vector-odte-matrix-rows.ts`: `OdteMatrixRow` gains a precomputed `shiftTone: "pos" | "neg" |
  "flat" | null` field, derived via the already-exported `shiftToneForStrike(n, shiftDelta)` —
  the SAME rounded percent `driftLabel` is built from — whenever `driftLabel` is shown.
- `VectorOdteMatrixRail.tsx`: `pctTone` and the `▲/▼` glyph both now read `row.shiftTone`
  instead of the raw `row.shiftDelta`'s sign; the flat branch renders `is-pct-flat` and omits
  the arrow glyph entirely (the label's own sign prefix is also empty for a rounded-to-zero
  value, so this keeps the glyph and the text in agreement).
- `globals.css`: added `.vector-odte-matrix-row .is-pct-flat` (muted/neutral color), mirroring
  the existing `.thermal-compact-cell-pct.is-pct-flat` convention — this file already had
  `is-pct-pos`/`is-pct-neg` defined but no flat rule, since nothing called for one before.

## Evidence

- RED (pre-fix source via `git show origin/main:...`, isolated copy, restored after): new test
  `buildOdteMatrixRows: shiftTone is FLAT (not the raw delta's sign) when driftLabel rounds to
  0%` failed — `row.shiftTone` field did not exist (`undefined !== "flat"`).
- GREEN (post-fix): `vector-odte-matrix-rows.test.ts` 5/5 pass (Node 20.20.0,
  `--experimental-test-module-mocks`).
- `npx tsc --noEmit` clean on Node 20.

## Blast radius

Only `VectorOdteMatrixRail.tsx` consumes `OdteMatrixRow` (checked: no other call sites
repo-wide), so this is the only renderer affected by the new field. The sibling matrix-cell
badge inside `GexHeatmap.tsx` (Thermal desk, a separate component/file) has the identical root
cause and is fixed in a companion PR.

## Fix rationale

Precomputed the tone on the row type (rather than re-deriving it inline in the component, as
the buggy code did) to match this repo's established convention for this exact value family —
`TechnicalsLine.tone` (`vector-technicals.ts`) and the already-fixed `ExposureProfile`/
`ThermalCompactMatrix` call sites all compute tone once, from typed fields, alongside the text
it must agree with, rather than leaving each renderer to re-derive its own (and potentially
disagreeing) tone decision.
