> **kind:** FINDING

# ThermalTripleDesk column header could show "-0.00%" text AND paint a hard color on a flat day

| **Status** | FIXED |
|---|---|

## Root cause

`src/features/thermal/components/ThermalTripleDesk.tsx`'s per-column header (the day-change chip
next to each ticker's live spot) decided BOTH the "+/-" text prefix AND the up/down color off the
same raw, unrounded `headerChangePct`:

```tsx
function fmtHeaderPct(n: number): string {
  const sign = n >= 0 ? "+" : "";
  return `${sign}${n.toFixed(2)}%`;
}
...
const changeUp = (headerChangePct ?? 0) >= 0;
...
changeUp ? "is-up" : "is-down",
```

`headerChangePct` is itself already a careful rebase (`rebaseChangePct`, re-deriving the %
against the matrix snapshot's own reference close so a live push spot and a cached day-change
figure describe the same instant — see that module's own header comment) — but the FINAL display
step still had the sign-ternary bug: native `toFixed` preserves the sign of a value whose rounded
magnitude is exactly zero (`(-0.004).toFixed(2) === "-0.00"`), so a ticker sitting genuinely flat
on the day — ordinary, not contrived — rendered the self-contradictory `"-0.00%"` text. Worse,
`changeUp`'s two-way split had **no neutral option**, so that same near-flat column also painted
a hard red or green color despite its own text reading flat.

## Fix

Exported `roundedHeaderPct` (rounds to 2 decimals), `fmtHeaderPct` (reapplies the sign only if
the rounded value is still nonzero), and `headerChangeTone` (`"up" | "down" | "flat"`, derived
from the SAME rounded value `fmtHeaderPct` uses). Added a third CSS variant,
`.thermal-triple-spot-chg.is-flat` (muted `#9fb4d4`, matching this repo's `text-mute` token),
alongside the existing `.is-up`/`.is-down` pair.

## Evidence

- RED (pre-fix source, file-copy isolated): the new
  `ThermalTripleDesk-header-signed-zero.test.ts` failed 5/7 against the pre-fix module (exported
  helpers didn't exist yet, and the color wiring still matched the pre-fix pattern).
- GREEN (post-fix): 7/7 pass, plus the existing sibling
  `ThermalTripleDesk-header-change-pct.test.ts` (5 total across both files) still passes
  unmodified (Node 20.20.0, `--experimental-test-module-mocks`).
- `npx tsc --noEmit` clean on Node 20.

## Blast radius

This header chip is the only consumer of `fmtHeaderPct`/`changeUp` in this file; the
`rebaseChangePct` call that produces `headerChangePct` itself is untouched — this fix is purely
at the final display step, same boundary the existing sibling test already protects.

## Fix rationale

Left `rebaseChangePct`/`headerChangePct`'s derivation entirely untouched — that logic is already
correct and covered by its own sibling test (`ThermalTripleDesk-header-change-pct.test.ts`); this
fix is scoped to the display step that consumes its (correct) output.
