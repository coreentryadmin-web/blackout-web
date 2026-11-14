> **kind:** FINDING

# VectorDailyChart hover readout could show "-0.00%" text AND paint it red on a flat bar

| **Status** | FIXED |
|---|---|

## Root cause

`src/features/vector/components/VectorDailyChart.tsx`'s crosshair hover readout computes the
bar-body change (`changePct = (close - open) / open * 100`, a raw float — no upstream rounding)
and used it to decide BOTH the "+/-" text prefix AND the up/down color class off the same raw,
unrounded value:

```tsx
className={hover.changePct == null ? undefined : hover.changePct >= 0 ? "is-up" : "is-down"}
...
{hover.changePct == null ? "—" : `${hover.changePct >= 0 ? "+" : ""}${hover.changePct.toFixed(2)}%`}
```

Native `toFixed` preserves the sign of a value whose rounded magnitude is exactly zero
(`(-0.001).toFixed(2) === "-0.00"`). A bar that closes a hair below its open — ordinary, frequent
intraday noise on any daily/weekly/monthly candle, not a contrived edge case — rendered the
self-contradictory `"-0.00%"` text AND painted the figure `is-down` (red), a direction the
displayed "0.00" magnitude itself contradicts.

## Fix

Extracted a new, exported helper module `src/features/vector/lib/vector-daily-chart-format.ts`:
`roundedChangePct` (rounds to 2 decimals), `fmtChangePct` (text, reapplies the sign only if the
rounded value is still nonzero), and `changePctTone` (`"up" | "down" | "flat"`, derived from the
SAME rounded value `fmtChangePct` uses). The component now routes both the text and the color
class through these two functions — the previously-implicit `undefined` className for the
`null` case now also covers the new `"flat"` tone, so a flat/near-zero bar keeps the existing
muted default color with no new CSS needed.

## Evidence

- RED (pre-fix source, file-copy isolated): the new `VectorDailyChart.test.ts` source-text
  regression test failed (raw `hover.changePct >= 0` / `.toFixed(2)` patterns still present) —
  0/1 pass.
- GREEN (post-fix): 5/5 pass across `vector-daily-chart-format.test.ts` (new) +
  `VectorDailyChart.test.ts` (new) (Node 20.20.0, `--experimental-test-module-mocks`).
- `npx tsc --noEmit` clean on Node 20.

## Blast radius

This hover readout is the only consumer of `changePct` in this file; no other call site needed
changing.

## Fix rationale

No prior test file existed for `VectorDailyChart.tsx` (it renders a `lightweight-charts` canvas
via `useEffect`, which this repo's test convention — source-text pattern matching via
`readFileSync`, same as `VectorScanner.test.ts`/`VectorContractPicksCard.test.ts` — already
handles without a rendering harness). Extracted the pure logic into a separately, directly
unit-tested lib file rather than only asserting on source text, for a stronger regression guard
than pattern-matching alone would give.
