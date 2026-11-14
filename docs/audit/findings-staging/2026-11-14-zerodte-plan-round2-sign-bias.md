> **kind:** FINDING

# 0DTE `plan.ts`'s local `round2` rounds a losing `pnl_pct` tie toward +Infinity, flattering the loss by a cent

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (correctness — a one-cent-per-tie bias on an already-measured bug class, not a crash) |

## Root cause

`src/lib/zerodte/plan.ts` defines its own local `round2`:

```ts
const round2 = (n: number) => Math.round(n * 100) / 100;
```

`Math.round` always rounds an exact `.x5` tie toward `+Infinity`, regardless of sign. For a
**positive** value this rounds a tie up (favorable, uncontroversial). For a **negative**
`pnl_pct` — the exact kind this function computes on every `pnl(exit)` call site
(`gradePlanFromBars`'s stop/target/time-stop grade, `gradePlanExecutableFromBars`,
`reconstructTrimScaleExecutableFromBars`) — rounding toward `+Infinity` rounds the tie toward
*zero*, i.e. toward looking like a **smaller loss** than it actually was.

Concrete, realistic example found by search (not a contrived edge case): entry premium
`$1.28`, exit `$0.04` (a near-total 0DTE loss, well within normal strike/premium ranges) gives
`((0.04 - 1.28) / 1.28) * 100 === -96.875` exactly — a genuine floating-point tie. The buggy
`round2` renders `-96.87`; the correct, sign-safe rounding is `-96.88`. Every member-facing
"this play lost 96.87%" readout for this exact premium pair was one cent short of the truth.

This is the same bug class already fixed today in several sibling files (0DTE `record.ts`'s own
`round2`, PR #7724, and others) — `plan.ts`'s copy was simply never touched. There is no shared
rounding helper in this codebase (`src/lib/round-floats.ts` is a response-shaping float-noise
cleaner, not a sign-safe-tie helper — confirmed by reading it); every fixed file reimplements the
sign-safe pattern locally, by established convention (see `closed-plays.ts`'s own comment on why
it keeps its copy local rather than importing one). This fix follows that same convention rather
than introducing a new shared module, which would be scope creep beyond a single bug fix.

## Fix

```ts
const round2 = (n: number) => Math.sign(n) * (Math.round(Math.abs(n) * 100) / 100);
```

Rounds the magnitude and reapplies the sign, so a tie rounds away from zero on both sides
(symmetric), matching the fix already shipped for this bug class elsewhere. A positive `pnl_pct`
is unaffected (ties already rounded the "correct" direction by coincidence); only the negative
case changes, and only on an exact `.x5` tie — every other value is byte-identical.

## Evidence (RED → GREEN)

New regression test added to `src/lib/zerodte/plan.test.ts`, exercising the public
`gradePlanFromBars` entry point (not the private `round2` directly) via a custom
`hard_stop_pct: -96.875` that makes the stop level land exactly on the tie:

- RED (pre-fix): `-96.87 !== -96.88` (AssertionError)
- GREEN (post-fix): test passes

Ran on Node 20 via `npx tsx --experimental-test-module-mocks --test src/lib/zerodte/plan.test.ts`:
50/50 pass post-fix (was 49/50 pre-fix, the new test being the one failure).

Also ran every other test file that imports from `plan.ts`
(`ZeroDteBoard.test.ts`, `exit-policy-snapshot.test.ts`, `condor.test.ts`,
`breakout-source.test.ts`, `gates-replay-2026-07-13.test.ts`, `liquid-strike-fallback.test.ts`,
`regime-commit-relief.test.ts`, `board.test.ts`, `gates.test.ts`, `runner-target-latch.test.ts`,
`marks-math.test.ts`, `pin-source.test.ts`, `largo/core/plan.test.ts`,
`learn/grading-policy-consistency.test.ts`): 643/643 pass, no regressions — none of their fixture
values happen to land on the tie boundary this fix changes. `npx tsc --noEmit`: clean.

## Blast radius

One function (`round2`), one file (`plan.ts`). Every call site of `round2` in this file is
affected identically by the fix (all compute a percentage that can legitimately be negative:
theta-decay %, mark-vs-fill drift %, spread %, premium levels, and every `pnl(exit)` closure
across the stop/target/time-stop grade, the executable grade, and the trim-scale blended
reconstruction). No other file imports `plan.ts`'s `round2` (it is not exported) — the blast
radius is fully contained to this one file's own grading math. Not touched: `record.ts`'s own
already-correct `round2` (already sign-safe, unrelated to this fix), `round-floats.ts` (a
different, unrelated concern).

## Files

- `src/lib/zerodte/plan.ts` — `round2` definition, one line
- `src/lib/zerodte/plan.test.ts` — one new regression test
- `docs/audit/findings-staging/2026-11-14-zerodte-plan-round2-sign-bias.md` — this file
