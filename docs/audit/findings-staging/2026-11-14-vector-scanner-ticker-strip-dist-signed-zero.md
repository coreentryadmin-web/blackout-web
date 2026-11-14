> **kind:** FINDING

# VectorScanner / VectorTickerComparisonStrip could render a self-contradictory "-0.0%" distance

| **Status** | FIXED |
|---|---|

## Root cause

Round 551's sign-ternary audit found two Vector desk components —
`src/features/vector/components/VectorScanner.tsx` (flip/call-wall/put-wall proximity columns)
and `src/features/vector/components/VectorTickerComparisonStrip.tsx` (cross-ticker flip-distance
chip) — each defined their own private, byte-identical `fmtDist` helper:

```ts
function fmtDist(pct: number | null): string {
  if (pct == null) return "—";
  const s = pct >= 0 ? "+" : "";
  return `${s}${pct.toFixed(1)}%`;
}
```

Both feed it a raw float distance (`((level - spot) / spot) * 100` /
`((gammaFlip - spot) / spot) * 100` — plain subtraction/division, no upstream rounding). Native
`toFixed` preserves the sign of a value whose ROUNDED magnitude lands on zero:
`(-0.006).toFixed(1) === "-0.0"`. Spot sitting almost exactly on a gamma-flip/wall level is an
entirely ordinary live state (not a contrived edge case), so both components could render the
self-contradictory `"-0.0%"` (or the mirror `"+0.0%"`) — a sign asserting a direction the "0.0"
magnitude itself contradicts. Neither call site keys color off this value (color comes from an
independently-computed `regime`/`vs-regime-*` classification in both files), so this is a
text-only defect, not a text/color mismatch like the sibling PRs this round.

## Fix

Extracted one shared, exported helper, `fmtSignedDistPct`, into
`src/features/vector/lib/vector-screener.ts` (the module that already owns this metric family —
`flipDistancePct`/`absFlipDistancePct`): rounds the magnitude to one decimal first
(`Math.round(Math.abs(pct) * 10) / 10`), then reapplies the sign only if the rounded value is
still nonzero. Both components now import it and their local `fmtDist` duplicates are removed.

## Evidence

- RED (pre-fix source, file-copy isolated): `vector-screener.test.ts`'s two new tests failed to
  even load (`fmtSignedDistPct` didn't exist on the pre-fix export) — 6 pass / 2 fail.
- GREEN (post-fix): 10/10 pass across `vector-screener.test.ts` + `VectorScanner.test.ts` +
  `VectorTickerComparisonStrip.test.ts` (Node 20.20.0, `--experimental-test-module-mocks`).
- `npx tsc --noEmit` clean on Node 20.

## Blast radius

Exactly these two call sites use this pattern for a flip/wall-distance display; both are fixed by
the one shared helper, so there is no third private copy left to drift.

## Fix rationale

Shared the fix as one function rather than patching each file's private copy in place, since both
were already byte-identical duplicates computing the same metric family — a classic case for
de-duplication rather than two independent patches.
