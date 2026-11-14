> **kind:** FINDING

## NighthawkAnalyticsPanel's "Avg return" / Session P&L tiles printed "+0%" AND painted green on a real -0 — FIXED

| **Status** | FIXED |
|---|---|
| **Area** | Night Hawk — 0DTE session analytics panel (`NighthawkAnalyticsPanel.tsx`) |
| **File** | `src/features/nighthawk/components/NighthawkAnalyticsPanel.tsx` |
| **Severity** | P3 — display/trust defect, no trading-decision impact (pure display) |

## Root cause

Two paired defects, both triggered by the same real `-0` value, in the same component:

**1. Text sign.** `fmtSignedPct(v)`'s prefix check was `v >= 0 ? "+" : ""`. `-0 >= 0` evaluates to
`true` in JavaScript (`>=` treats `-0` and `0` as equal), so a real JS `-0` input produced a
spurious `"+"` prefix — the same bug class as `HawkRecordStrip.tsx`'s identically-named
`fmtSignedPct` (round 547, same PR series) and round 544's four siblings (#7945-#7948).

**2. Color/tone.** Both `StatTile` call sites decided color inline with a strict two-way split,
`v >= 0 ? "up" : "down"` — no "flat" option at all. The identical `-0` that broke the text above
also painted the tile **green** ("up"), compounding the bug: a member would have seen a green
"+0%" tile for a session that had actually lost money.

Both `record.avg_pnl_pct` and `sessionNet` reach this component from `/api/market/zerodte/record`,
computed server-side in `record.ts` as `round2(pnls.reduce((a,b)=>a+b,0) / pnls.length)`.
`round-floats.ts`'s own header comment (added 2026-10-26) documents, out loud, that `round2` can
legitimately produce the JS value `-0` for a real negative average whose magnitude lands under
half a display-precision step — "intentionally left as-is" at the rounding layer since
`JSON.stringify(-0) === "0"` is harmless on the wire. That pushes the responsibility for not
re-deriving a sign or a direction from `-0` onto the display layer, which is exactly where both
of these call sites got it wrong.

## Evidence

```js
const v = -0.3;                                                // a real, plausible losing average
const r = Math.sign(v) * Math.round(Math.abs(v) * 100) / 100;  // round2's own sign-safe formula
console.log(r, Object.is(r, -0));             // -0 true
console.log(`${r >= 0 ? "+" : ""}${r}%`);     // "+0%"  <- text bug, pre-fix
console.log(r >= 0 ? "up" : "down");          // "up"   <- color bug, pre-fix (should be neutral)
```

Reproduced directly through the component: rendering with `avg_pnl_pct: -0` through the pre-fix
collapsed summary line produced `"Win ... · +0% avg · tap for history"` — a fabricated gain sign
on a window that is, by construction, a negative (losing) average that merely rounded to exactly
zero. The two `StatTile`s further down (expanded view) would have additionally rendered GREEN for
the same `-0`.

## Fix

- `fmtSignedPct`: changed the prefix check from `v >= 0` to `v > 0` (strict) — `-0 > 0` and
  `0 > 0` are both `false`, matching the fix already applied to the sibling instances of this bug
  class. `` `${v}%` `` alone was already safe (`` `${-0}` === "0" ``).
- Color: extracted the inline two-way ternary into a new, shared, exported `pnlTone(v)` helper
  that is explicitly three-way (`up`/`down`/`flat`), used at both `StatTile` call sites
  (`avg_pnl_pct`, `sessionNet`). A `-0` (or `+0`) now reads `flat` — neutral — never `up`.

## Blast radius

Single file, two helpers (`fmtSignedPct`, newly-extracted `pnlTone`), three call sites total (one
text-only in the collapsed summary line, two text+color in the expanded `StatTile`s). The upstream
`round2()` computation in `record.ts` / `round-floats.ts` was deliberately left unchanged — `-0`
is an inherent, cosmetic-only byproduct of its documented sign-safe rounding, and the display
layer is the correct place to absorb it, matching every sibling fix in this bug class this
session. `win_rate_pct`'s own tone decision (`>= 50 ? "up" : "down"`) is untouched — that field is
a percentage in `[0,100]`, structurally never negative/`-0`, so it carries no equivalent exposure.

## Test (RED → GREEN proven via file-copy isolation, not `git stash`)

Extended `src/features/nighthawk/components/NighthawkAnalyticsPanel.test.ts` with:
- `fmtSignedPct(-0)` / `fmtSignedPct(0)` both render `"0%"`, never `"+0%"`; real signed values
  still render their true sign; `null`/`undefined` still render the em-dash.
- `pnlTone(-0)` / `pnlTone(0)` both return `"flat"`, never `"up"`; real signed values still
  return `"up"`/`"down"`; `null`/`undefined` return `"flat"`.
- An SSR regression: a `-0` `avg_pnl_pct` fed through `SWRConfig`'s fallback renders the collapsed
  summary as a plain `"0% avg"`, never `"+0% avg"`.

Both `fmtSignedPct` and the new `pnlTone` are now exported for direct unit testing.

Pre-fix (component reverted to `origin/main`'s copy via file-copy, tests kept): 7/10 pass, 3/10
fail with the exact contradictions described above. Post-fix: 10/10 pass.

`npx tsc --noEmit` clean on Node 20 (`/opt/node20/bin`).
