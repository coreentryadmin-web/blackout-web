> **kind:** FINDING

# meridian-viz.tsx: three bull/bear colors could flip-flop against their own "0.0%" text

| **Status** | FIXED |
|---|---|

## Root cause

`src/features/meridian/components/meridian-viz.tsx`'s shared `fmtSignedPct(v, dp)` helper read
its "+" prefix off the RAW `v >= 0`, then fed that same raw value to `.toFixed(dp)` separately:

```ts
function fmtSignedPct(v: number | null, dp = 1): string {
  if (v === null) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(dp)}%`;
}
```

Native `toFixed` preserves the sign of a value whose rounded magnitude is exactly zero
(`(-0.02).toFixed(1) === "-0.0"`), so a genuinely near-flat gamma-wall distance, earnings
reaction, or price-target upside — ordinary live-market noise, not contrived — rendered the
self-contradictory `"-0.0%"`.

Worse, three independent call sites in this file each decided their OWN color off the SAME raw
value with only a two-way bull/bear split, no neutral option:

- `MeridianDealerLadder`'s per-level distance chip: `l.distPct >= 0 ? "mv-bull" : "mv-bear"`
- `MeridianBeatHistory`'s reaction bar: `p.reactionPct >= 0 ? "mv-bull" : "mv-bear"`
- the price-target rail's upside label: `rail.upsidePct >= 0 ? "mv-bull" : "mv-bear"`

So the identical near-flat value that renders the honest "0.0%" text could still paint a hard
bull/bear color at all three sites — a direction the displayed magnitude itself contradicts.

## Fix

Rewrote `fmtSignedPct` to round the magnitude to `dp` decimals first (`roundedPctAt`), then
reapply the sign only if the rounded value is still nonzero. Added `pctTone(v, dp)` (`"bull" |
"bear" | "flat"`), derived from the SAME rounded value, and routed all three color call sites
through it, falling back to the file's existing `mv-neutral` class (already used elsewhere in
this file, e.g. `MeridianBeatHistory`'s null-beat case) for the new `"flat"` state.

## Evidence

- RED (pre-fix source, file-copy isolated): the new `meridian-viz-signed-pct-tone.test.ts` failed
  5/5 against the pre-fix module (the exported helpers didn't exist yet, and the color wiring
  still matched the pre-fix pattern).
- GREEN (post-fix): 11/11 pass — the 5 new tests plus the 6 pre-existing sibling tests
  (`meridian-viz-beat-history-tap-target.test.ts`, `meridian-viz-countup-interrupt.test.ts`,
  `meridian-viz-freshness.test.ts`), unmodified and still passing (Node 20.20.0,
  `--experimental-test-module-mocks`).
- `npx tsc --noEmit` clean on Node 20.

## Blast radius

`fmtSignedPct` is this file's single shared percent formatter, called at several other sites
(e.g. `MeridianBeatHistory`'s surprise % column, the ladder's aria-label) that do NOT derive
color from it — those get the text fix automatically with no behavior change otherwise. Only the
three sites that ALSO derived color from the same value needed the `pctTone` wiring.

## Fix rationale

Kept `dp` as a parameter (default 1) rather than hardcoding one precision, since call sites use
it with different decimal counts; `roundedPctAt`/`pctTone` both take the same `dp` so the
rounding step always matches whatever precision is actually displayed.
