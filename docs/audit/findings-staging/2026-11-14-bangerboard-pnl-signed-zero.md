> **kind:** FINDING

## BangerBoard's day-gain/realized-P&L figures could render a self-contradictory "-0%" AND mis-color a near-zero loss — FIXED

| **Status** | FIXED |
|---|---|
| **Area** | Night Hawk — weekly-banger board (`BangerBoard.tsx`) |
| **File** | `src/features/nighthawk/components/BangerBoard.tsx` |
| **Severity** | P3 — display/trust defect, no trading-decision impact (pure display) |

## Root cause

Two call sites in this file, both triggered by the same shape of bug:

**1. `fmtPct(v, { signed: true })`** (feeds `DiscoveryRationale`'s "Day gain" stat). The prefix
check was `opts?.signed && v >= 0 ? "+" : ""`, applied to the RAW `v`, then `v.toFixed(0)` was
called separately on that same raw value. `.toFixed` preserves the ORIGINAL sign even once the
rounded magnitude is 0 — `(-0.3).toFixed(0) === "-0"` — so a day-gain of e.g. -0.3% rendered the
self-contradictory `"-0%"`.

**2. The inline `realized_pnl_pct` `Badge`** in `PlayRow`. Same shape, doubled: the Badge's
`tone` was decided with a strict two-way split (`play.realized_pnl_pct >= 0 ? "bull" : "bear"`,
no neutral option) off the RAW value, AND the text used the identical raw-sign-plus-separate-
`.toFixed(0)` pattern as `fmtPct` above — but hand-rolled inline rather than calling the shared
helper. A closed banger position realizing a hair's-breadth loss (e.g. -0.3%) would have rendered
a **BEAR (red) badge** reading the self-contradictory **"-0%"** — wrong color AND wrong text on
the same real, reachable value.

Neither call site needs a value that is literally the JS `-0` to trigger this — `.toFixed(0)`
reproduces the identical defect for ANY raw input in the open interval `(-0.5, 0)` (e.g. -0.3,
-0.1), which is a common, ordinary shape for a near-breakeven closed position or a flat trading
day. This is the "(a) an unsigned/naive `Math.round`/`.toFixed` upstream" variant of the bug class
swept this round, paired with "(b) a color/tone decision that ALSO gets it backwards" at the
second call site.

## Evidence

```js
const v = -0.3;                                    // a real, plausible near-breakeven value
const sign = v >= 0 ? "+" : "";                     // "" (negative, so no plus — looks fine)
console.log(`${sign}${v.toFixed(0)}%`);             // "-0%"  <- self-contradictory, pre-fix
console.log(v >= 0 ? "bull" : "bear");              // "bear" <- red badge for a value that rounds to 0
```

## Fix

Both call sites now round the MAGNITUDE first (`Math.sign(v) * Math.round(Math.abs(v))`) and
read sign/tone off the ROUNDED, sign-reapplied result — never the raw value — matching the fix
pattern already used elsewhere in this repo (`fmt-money.ts`, `round-floats.ts`,
`shift-math.ts`'s `fmtShiftPercentForStrike`, and this round's other siblings):
- `fmtPct`: `const rounded = Math.sign(v) * Math.round(Math.abs(v)); const sign = opts?.signed &&
  rounded > 0 ? "+" : ""; return \`${sign}${rounded}%\`;`
- The inline Badge: the same rounding, with `tone` now explicitly three-way
  (`rounded > 0 ? "bull" : rounded < 0 ? "bear" : "neutral"`) instead of a strict two-way split.

## Blast radius

Single file, two call sites (`fmtPct`'s one caller — "Day gain" — and the inline `realized_pnl_pct`
Badge in `PlayRow`). No other component imports either of these; both are private to this file.
Nothing upstream (`discovery.gain`, `realized_pnl_pct`, their DB/API sources) was touched — this is
purely a display-layer rounding/sign fix, matching every sibling fix in this bug class this round.

## Test (RED → GREEN proven via file-copy isolation, not `git stash`)

Extended `src/features/nighthawk/components/BangerBoard.test.ts` (now exports `fmtPct` and
`PlayRow` for direct testing) with 6 new tests:
- `fmtPct(-0.3, { signed: true })` / `fmtPct(-0, { signed: true })` / `fmtPct(0, { signed: true })`
  all render `"0%"`, never `"-0%"`; a real signed value still renders its true sign; unsigned
  mode never fabricates `"-0%"` either.
- An SSR regression on `PlayRow`: a `realized_pnl_pct: -0.3` renders a plain `"0%"`, never
  `"-0%"`/`"+0%"`; real negative/positive values still render their true sign (and, implicitly,
  their correct bull/bear tone via the Badge).

Pre-fix (component reverted to `origin/main`'s copy, with only `export` added to `fmtPct`/
`PlayRow` so the test file's imports resolve — no logic changed — tests kept): 6/9 individual
subtests pass, 3/9 fail with the exact `"-0%"` contradiction described above. Post-fix: 9/9 pass.

`npx tsc --noEmit` clean on Node 20 (`/opt/node20/bin`).
