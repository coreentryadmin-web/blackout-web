> **kind:** FINDING

## HawkRecordStrip's "Avg return" pill printed a fabricated "+0%" on a real -0 average — FIXED

| **Status** | FIXED |
|---|---|
| **Area** | Night Hawk — record strip header (`HawkRecordStrip.tsx`) |
| **File** | `src/features/nighthawk/components/HawkRecordStrip.tsx` |
| **Severity** | P3 — display/trust defect, no trading-decision impact (pure display) |

## Root cause

`HawkRecordStrip.tsx`'s local `fmtSignedPct(v)` formatter checked the sign prefix with
`v >= 0 ? "+" : ""`. `-0 >= 0` evaluates to `true` in JavaScript (the `>=` relational operator
treats `-0` and `0` as equal, unlike `Object.is`), so any numeric input that is the real JS value
`-0` produced a spurious `"+"` prefix — exactly the same bug class fixed in round 544's
`VectorBoardScorecard.tsx` (#7945), `SwingAnalyticsPanel.tsx` (#7946), `PlayHistoryTable.tsx`
(#7947) and `analytics-panel.ts` (#7948).

This is the specific lead round 544 named and ran out of time for: `fmtSignedPct` is the one and
only formatter the strip uses for `record.avg_return_pct` / `record.avg_return_pct_edge` (the
"Avg return" `MetricPill`, both the primary fill-edge figure and the parenthetical mid figure).
Both fields are served by `nighthawk/record/route.ts` via `round2(metrics.avg_return_pct)` /
`round2(metrics.avg_return_pct_edge)`. `round-floats.ts`'s own `roundFloats()`/`round2` header
comment (added 2026-10-26, when the tie-toward-+Infinity bias was fixed) documents, out loud, that
a real negative average whose *magnitude* lands under half a display-precision step rounds to the
JS value `-0`, and that this is "intentionally left as-is rather than papered over" at the
rounding layer because `JSON.stringify(-0) === "0"` is harmless on the wire. That pushes the
responsibility for not re-deriving a sign from `-0` onto the display layer — exactly the inch this
formatter got wrong.

## Evidence

```js
// round2's own sign-safe formula producing a real -0 for a small negative average:
const v = -0.3;                                       // a real, plausible losing window average
const r = Math.sign(v) * Math.round(Math.abs(v) * 100) / 100;  // round2(-0.3) with dp effectively 0 here
console.log(r, Object.is(r, -0));                     // -0 true
console.log(`${r >= 0 ? "+" : ""}${r}%`);              // "+0%"  <- the bug, pre-fix
```

Reproduced directly through the component: rendering with `avg_return_pct: -0,
avg_return_pct_edge: -0` through the pre-fix formatter produced the pill text
`"Avg return +0% (mid +0%)"` — a fabricated gain sign on a value that is, by construction, a
negative (losing) average that merely rounded to exactly zero.

## Fix

Changed the prefix check from `v >= 0` to `v > 0` (strict), matching the fix already applied to
all four round-544 siblings. `-0 > 0` and `0 > 0` are both `false`, so neither `+0` nor `-0` ever
gets a `"+"` prefix, while every genuinely positive value is unaffected. `` `${v}%` `` alone was
already safe (`` `${-0}` === "0" ``, no stray minus), so the prefix check is the only thing that
needed to change.

## Blast radius

Single file, single helper function (`fmtSignedPct`), two call sites inside the same component
(the primary `avg_return_pct_edge` text and its parenthetical `avg_return_pct` mid-basis text, both
on the same `MetricPill`). The upstream `round2()` computation in `nighthawk/record/route.ts` /
`round-floats.ts` was left unchanged — `-0` is an inherent, cosmetic-only byproduct of its
documented sign-safe rounding, and the display layer is the correct place to absorb it, matching
every sibling fix in this bug class this session.

## Test (RED → GREEN proven via file-copy isolation)

Extended `src/features/nighthawk/components/HawkRecordStrip.test.ts` with one new regression test:
a `-0` `avg_return_pct`/`avg_return_pct_edge` renders `"0%"`, never a `"+0%"` fabricated-gain sign.

Pre-fix (component reverted to `origin/main`'s copy via file-copy isolation, test kept): 5/6 pass,
1/6 fails with the exact `"+0%"` contradiction (`Avg return +0% (mid +0%)"` in the rendered HTML).
Post-fix (component restored): 6/6 pass.

`npx tsc --noEmit` clean on Node 20 (`/opt/node20/bin`).
