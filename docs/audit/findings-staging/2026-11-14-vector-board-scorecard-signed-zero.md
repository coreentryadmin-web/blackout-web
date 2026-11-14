> **kind:** FINDING

## VectorBoardScorecard's "Net premium" / "Best pick" chips printed a self-contradictory "+0%" — FIXED

| **Status** | FIXED |
|---|---|
| **Area** | Night Hawk — Vector pick log scorecard (`VectorPickLogBoard.tsx` / `LegacyPickLogBoard.tsx`) |
| **File** | `src/features/nighthawk/components/VectorBoardScorecard.tsx` |
| **Severity** | P3 — display/trust defect, no trading-decision impact (pure display) |

## Root cause

`VectorBoardScorecard.tsx`'s local `fmtSigned(v)` formatter checked the sign prefix with
`v >= 0 ? "+" : ""`. `-0 >= 0` evaluates to `true` in JavaScript (`Object.is(-0, 0)` is `false`,
but the `>=` relational operator treats `-0` and `0` as equal), so any numeric input that is the
JS value `-0` produced a spurious `"+"` prefix.

That value is real and reachable: `vectorBoardScorecard()` (`vector-board-row-utils.ts`)'s own
`netPremiumPct` field is computed as

```ts
netPremiumPct: pctN > 0 ? Math.sign(sumPct / pctN) * Math.round(Math.abs(sumPct / pctN)) : null,
```

— the sign-safe rounding pattern this repo has applied ~44+ times this session to fix the
*tie-toward-+Infinity* bug (round 460's own in-file comment documents that earlier fix). But that
pattern has a residual edge case nobody had swept: when the average's magnitude rounds to exactly
0 **and** the average itself was negative, `Math.sign(x)` returns `-1`, `Math.round(|x|)` returns
`0`, and `-1 * 0 === -0` in JS. So a session whose rows average to e.g. **-0.3%** net premium (a
real, plausible losing stretch) produces `netPremiumPct = -0`, and the display formatter then
rendered **"Net premium +0%"** — a spurious bullish-reading sign on a session that was actually
net-negative.

## Evidence

```js
const sumPct = -8, pctN = 27;              // avg = -0.296...  (a real, plausible losing average)
const avg = sumPct / pctN;
const r = Math.sign(avg) * Math.round(Math.abs(avg));   // vectorBoardScorecard()'s own formula
console.log(r, Object.is(r, -0));           // -0 true
console.log(`${r >= 0 ? "+" : ""}${r}%`);   // "+0%"  <- the bug, pre-fix
```

The tone classes on the same line (`data.netPremiumPct > 0 && "is-up"` / `< 0 && "is-down"`) were
already strict and correctly rendered neither color for `-0` — only the TEXT disagreed with the
(correct) color, which is how this slipped past visual review: the chip looked neutral-colored but
read "+0%".

## Fix

Changed the prefix check from `v >= 0` to `v > 0` (strict) in `fmtSigned`. `${v}%` alone was
already safe (`-0` stringifies as `"0"`, no stray minus — confirmed: `` `${-0}` === "0" ``), so the
minimal fix is the prefix check: `v > 0` is `false` for both `+0` and `-0`, matching the
established pattern used across this repo's just-merged siblings (`LegacyMacroStrip.tsx` #7931,
`legacy-board-detail-copy.ts` #7940, et al.) of never asserting a direction the displayed digits
don't support.

Applied to the one function, which covers both of its two call sites in this file (`Net premium`
and the `Best pick` chip's `premiumPct`).

## Blast radius

Single file, single helper function, two call sites inside the same component — no other
component imports or re-implements this formatter. The upstream `netPremiumPct` computation in
`vector-board-row-utils.ts` was left unchanged (it is the correct sign-safe *tie* fix from round
460; `-0` is an inherent, cosmetic-only byproduct of `Math.sign(x) * Math.round(...)` and the
display layer is the right place to absorb it, matching the fix location of every other sibling
instance of this bug class).

## Test (RED → GREEN proven via file-copy isolation)

`src/features/nighthawk/components/VectorBoardScorecard.test.ts` (new file, 4 tests):
- a `-0` `netPremiumPct` renders `"Net premium 0%"`, never `"+0%"` or `"-0%"`.
- a real positive/negative `netPremiumPct` still renders its true sign.
- a `-0` `bestPick.premiumPct` renders `"AAPL 0%"`, never `"AAPL +0%"`.

Pre-fix (component reverted via file-copy, test kept): 2/4 fail with the exact `"+0%"`
contradiction. Post-fix: 4/4 pass.

`npx tsc --noEmit` clean on Node 20.
