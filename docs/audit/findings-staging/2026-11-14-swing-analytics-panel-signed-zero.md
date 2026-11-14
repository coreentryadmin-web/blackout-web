> **kind:** FINDING

## SwingAnalyticsPanel's "Avg chain" text AND color both lied about a losing-lane -0 average — FIXED

| **Status** | FIXED |
|---|---|
| **Area** | Night Hawk Command Deck — Swing analytics summary panel |
| **File** | `src/features/nighthawk/components/SwingAnalyticsPanel.tsx` |
| **Severity** | P3 — display/trust defect, no trading-decision impact (pure display) |

## Root cause

Two independent, co-located bugs in the same component, both triggered by the same real input:

1. **Text:** `fmtSignedPct(v)` checked `v >= 0 ? "+" : ""`. `-0 >= 0` is `true` in JS, so a `-0`
   input got a spurious `"+"` prefix.
2. **Color:** the "Avg chain" tile's tone class used `(summary.avg_compounded_return_pct ?? 0) >=
   0 ? "text-emerald-300" : "text-rose-300"` — the identical `>= 0` mistake, but coloring the
   number instead of prefixing it, so a `-0` input rendered **bullish green**, not just a spurious
   "+".

The real value behind both: `summary.avg_compounded_return_pct` is `buildSwingRecordSummary`'s
(`src/lib/swing/record.ts`) `roundSignSafe(avg, 1)`:

```ts
const roundSignSafe = (n: number, dp: number): number => {
  const factor = 10 ** dp;
  return (Math.sign(n) * Math.round(Math.abs(n) * factor)) / factor;
};
```

— the same established sign-safe-rounding fix pattern applied ~44+ times this session, but with
the same residual edge case documented in the sibling `VectorBoardScorecard` finding filed
alongside this one: when a genuinely NEGATIVE average's magnitude rounds to exactly 0 at the
given precision (here 1dp, so any real average with `0 > avg > -0.05`, e.g. a real -0.02%
cross-chain average over many closed swing chains), `Math.sign(avg) * Math.round(0) === -1 * 0 ===
-0`. The panel then displayed **"+0% avg chain"** in green — the opposite of what a losing lane
should show.

## Evidence

```js
function fmtSignedPct(v) { return `${v >= 0 ? "+" : ""}${v}%`; }
fmtSignedPct(-0);                    // "+0%"
(-0 >= 0 ? "emerald" : "rose");      // "emerald"  <- bullish-green for a real losing average
```

`roundSignSafe(-0.02, 1)`: `Math.sign(-0.02) = -1`, `Math.round(Math.abs(-0.02) * 10) =
Math.round(0.2) = 0`, `-1 * 0 = -0` — confirmed via `Object.is`.

## Fix

- `fmtSignedPct`: `v >= 0` → `v > 0` (strict), matching the established pattern — false for both
  `+0` and `-0`.
- The tile's tone was extracted into a small, exported, pure `avgChainTone(v)` helper (so the `-0`
  case is directly unit-testable without a client-mounted render — see Test section) that returns
  `"text-emerald-300"` only for `v > 0`, `"text-rose-300"` only for `v < 0`, and the existing
  neutral `"text-sky-100"` class (already used by this panel's other, non-signed tiles) for
  everything else — `null`, `undefined`, real `0`, or `-0`. This is a deliberate, minimal
  behavioral change for the genuine-zero case too (previously colored emerald): a flat 0% average
  isn't a win, and this now matches the three-way tone convention already used elsewhere on this
  board (`VectorBoardScorecard`'s strict `> 0`/`< 0` `is-up`/`is-down` classes).

## Blast radius

Single file. `avgChainTone` has exactly one call site (this panel's own "Avg chain" tile); no
other component imports it. `src/lib/swing/record.ts`'s `roundSignSafe` was left unchanged (it is
correct sign-safe *tie* rounding; `-0` is an inherent, cosmetic-only byproduct of
`Math.sign(x) * Math.round(...)`, same as the `VectorBoardScorecard` sibling finding, and the
display layer is the right place to absorb it).

## Test (RED → GREEN proven via file-copy isolation)

`src/features/nighthawk/components/SwingAnalyticsPanel.test.ts` (new file, 5 tests, using
`SWRConfig`'s `fallback` to seed data synchronously, same idiom as `NighthawkAnalyticsPanel.test.ts`):
- the collapsed summary line never shows `"+0%"` or `"-0%"` for an `avg_compounded_return_pct` of
  `-0`.
- real positive/negative averages still render their true sign in the collapsed summary.
- `avgChainTone(-0)` returns `"text-sky-100"`, never `"text-emerald-300"`.
- `avgChainTone` still returns the correct emerald/rose for real positive/negative inputs, and
  neutral for `null`.

Pre-fix (component reverted via file-copy, test kept): 3/5 fail — one with the exact `"+0%"`
contradiction, two with a `TypeError` (the un-exported pre-fix file has no `avgChainTone`, itself
a valid RED signal for a test that imports it). Post-fix: 5/5 pass.

`npx tsc --noEmit` clean on Node 20.
