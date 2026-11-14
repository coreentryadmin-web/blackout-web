> **kind:** FINDING

# SpxSniperHeader TICK/ADD pills painted hard bullish green on a flat or missing reading

| **Status** | FIXED (PR, this branch) |
|---|---|

## Root cause

`src/features/spx/components/SpxSniperHeader.tsx`'s TICK and ADD `StatPill`s computed their
color tone inline with a two-way-only split:

```tsx
tone={(desk?.tick ?? 0) >= 0 ? "bull" : "bear"}
...
tone={(desk?.add ?? 0) >= 0 ? "bull" : "bear"}
```

`tick` and `add` are market-internals breadth reads (NYSE TICK — net advancing-minus-declining
*issues*; ADD — net advancing-minus-declining *volume*), both signed net counts that genuinely
land on exactly `0` in production — not a hypothetical edge case:

- `src/features/spx/lib/spx-desk.ts`'s own no-data/fallback desk literally sets
  `tick: null, trin: null, add: null` (several call sites, e.g. lines ~1503-1506, ~2265-2268,
  ~2638-2641) — and the `?? 0` coalesce in the old ternary means a **missing** reading takes the
  exact same `>= 0` branch as a real `0`, so "no data at all" and "flat" both painted hard green.
- A live, non-degenerate breadth tape crosses zero routinely intraday (TICK/ADD are standard
  oscillating internals, not monotonic series) — so a literal `0` reading is a normal, recurring
  market state, not a corner case that never fires.

Meanwhile the adjacent text is rendered honestly via `formatInternalReading()`
(`src/features/spx/lib/spx-internals-display.ts`), which prints a plain, **unsigned** `"0"` for
an exact-zero reading and `"—"` for a missing one — so the pill's own text already says "flat" or
"no data", while its border and value color (`VALUE_TONE.bull` / `PILL_BORDER.bull`, both
emerald/green — confirmed distinct from the real `"neutral"` white/gray entries in the same maps)
kept painting a hard bullish read. Same bug class as the GexHeatmap / ThermalCompactMatrix /
HelixRegimeRibbon / VectorDailyChart / VectorScanner tone fixes already shipped this sweep (PRs
#7964, #7962, #7961, #7960, #7958): a chip's text correctly handles the flat/absent case, but its
color decision is a raw two-way comparison with no neutral branch.

## Fix

Extracted a pure, 3-way `internalReadingTone(value: number | null | undefined): "bull" | "bear" |
"neutral"` helper into `src/features/spx/lib/spx-internals-display.ts` (the existing module for
this exact field family — it already holds `formatInternalReading`/`internalEstimatedTip`):

```ts
export function internalReadingTone(value: number | null | undefined): "bull" | "bear" | "neutral" {
  if (value == null || !Number.isFinite(value)) return "neutral";
  if (value > 0) return "bull";
  if (value < 0) return "bear";
  return "neutral";
}
```

Wired into both `StatPill`s in `SpxSniperHeader.tsx`:
`tone={showValues ? internalReadingTone(desk?.tick) : "neutral"}` (and the same for `add`) — the
`showValues` guard additionally keeps the pill neutral during the "no values yet" state the
component already tracks, rather than relying on the `?? 0`/`>= 0` coincidence to do it.

## Evidence

Before (RED, probed against the exact old inline expression, reverted before the real fix):
`(0 >= 0 ? "bull" : "bear") === "bull"` and `(null ?? 0) >= 0 ? "bull" : "bear") === "bull"` —
both the bug.

After (GREEN, `src/features/spx/lib/spx-internals-display.test.ts`, 5 new assertions):
- `internalReadingTone(0) === "neutral"`
- `internalReadingTone(null) === "neutral"`, `internalReadingTone(undefined) === "neutral"`
- `internalReadingTone(176) === "bull"`, `internalReadingTone(-176) === "bear"`
- `internalReadingTone(NaN) === "neutral"`, `internalReadingTone(Infinity) === "neutral"`

Full `src/features/spx/lib/*.test.ts` run (Node 20, `--experimental-test-module-mocks`): 999
pass / 0 fail. `npx tsc --noEmit`: clean.

## Blast radius

Only `SpxSniperHeader.tsx` reads `desk.tick`/`desk.add` for a tone decision anywhere in the
codebase (`grep -rn "desk?.tick\|desk?.add\b" src/features/spx/components/` returns this one
file) — no second copy of the bug to fix. `TRIN` (the third internals pill) was already a fixed
`"orange"` tone, not sign-derived, so it was never affected. The `SpxIosMetricGroups`/
`SpxIosMarketStrip` iOS equivalents expose `gex_net` (dealer gamma) and VWAP/above-vwap
comparisons but not `tick`/`add`, so they are untouched by this fix.

## Fix rationale

Mirrors the pattern already established this sweep (e.g. #7961's `HelixRegimeRibbon`,
#7964's Thermal GEX chips): extract a pure, unit-testable 3-way tone function next to the
existing formatter for the same field, rather than patching the inline ternary in the component
directly — so the next consumer of `tick`/`add`/a similar signed-net-count field reads this
helper instead of re-deriving the same two-way mistake. Left `TRIN`'s fixed `"orange"` tone and
every other pill's own tone logic in the file untouched — they are either not sign-derived at all
or (VWAP-vs-spot, GEX net) a distinct, differently-shaped comparison outside this specific
finding's scope.
