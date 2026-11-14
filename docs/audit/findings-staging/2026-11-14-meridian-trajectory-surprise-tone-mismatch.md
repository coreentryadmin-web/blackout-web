> **kind:** FINDING

# meridian-viz.tsx: `MeridianTrajectory`'s surprise-% bar/chip was the fourth unfixed instance of the already-fixed sign/tone bug

| Field | Value |
| --- | --- |
| **Title** | `MeridianTrajectory`'s surprise-% bar fill and surprise chip keyed color AND text off the RAW `p.surprisePct`, bypassing the `fmtSignedPct`/`pctTone` helpers this file already ships for exactly this problem |
| **Status** | FIXED |

## What broke

PR #7963 (round 551) fixed the exact same bug class at three call sites in
`src/features/meridian/components/meridian-viz.tsx` — the gamma-wall ladder distance, the
earnings-reaction bar, and the price-target upside label — and shipped `fmtSignedPct`/`pctTone`
as the shared fix: round the value to the displayed precision *first*, then derive both the sign
prefix and the color from that rounded value, so a value whose rounded magnitude is exactly zero
can never show a `"+0.0%"`/`"-0.0%"` text next to a hard bull/bear color.

A fourth call site in the same file, `MeridianTrajectory` (the EPS estimate-vs-actual trajectory
rows), was never swept and still carried the pre-fix pattern on `p.surprisePct`:

```tsx
className={`mv-traj-act ${p.surprisePct === null ? "mv-neutral" : p.surprisePct >= 0 ? "mv-bull" : "mv-bear"}`}
...
className={`mv-traj-surprise ${p.surprisePct === null ? "" : p.surprisePct >= 0 ? "mv-bull" : "mv-bear"}`}
...
{p.forward ? "est" : p.surprisePct === null ? "—" : `${p.surprisePct >= 0 ? "+" : ""}${p.surprisePct.toFixed(1)}%`}
```

`surprisePct` is computed in `meridian-viz-core.ts`'s `estimateTrajectory` as
`round(((actual - estimate) / Math.abs(estimate)) * 100, 2)` — rounded to 2 decimals, but then
displayed here at 1 decimal via a second, un-synced `.toFixed(1)`. A real EPS beat of, say,
`+0.02%` (an actual that barely exceeded estimate — ordinary for a mega-cap whose estimate is
already several dollars) rounds to `2` at the core layer but to `0.0` at the display layer: the
bar/chip painted hard `mv-bull` (since `0.02 >= 0`) right next to its own `"+0.0%"` text — the
identical self-contradiction `fmtSignedPct`/`pctTone` were built to prevent, just at a call site
the original sweep missed.

## Fix

Routed both the `mv-traj-act` bar fill color, the `mv-traj-surprise` chip color, and the chip
text through the same exported `pctTone(v, 1)` / `fmtSignedPct(v, 1)` helpers the other three call
sites already use (`dp=1` to match the pre-existing display precision — this file's call sites use
different `dp` values, which is why `pctTone`/`fmtSignedPct` both take `dp` as a parameter rather
than hardcoding one).

## Evidence

- RED (pre-fix source, file-copy isolated via `git show origin/main:<path>`, never `git stash`):
  the new test in `meridian-viz-signed-pct-tone.test.ts` failed 1/6 against the pre-fix module —
  the `doesNotMatch` assertion for the raw `p.surprisePct >= 0 ? "mv-bull" : "mv-bear"` pattern.
- GREEN (post-fix): 6/6 pass in that file; all 115 tests across the four sibling Meridian-viz test
  files (`meridian-viz-core.test.ts`, `meridian-viz-beat-history-tap-target.test.ts`,
  `meridian-viz-countup-interrupt.test.ts`, `meridian-viz-freshness.test.ts`) stayed green —
  confirming no other call site regressed.
- `npx tsc --noEmit` clean on Node 20.20.0.

```
npx tsx --experimental-test-module-mocks --test src/features/meridian/components/meridian-viz-signed-pct-tone.test.ts
npx tsx --experimental-test-module-mocks --test src/features/meridian/components/meridian-viz-beat-history-tap-target.test.ts src/features/meridian/components/meridian-viz-countup-interrupt.test.ts src/features/meridian/components/meridian-viz-freshness.test.ts src/lib/meridian/meridian-viz-core.test.ts
npx tsc --noEmit
```

## Blast radius

Only `MeridianTrajectory`'s own two display sites (the actual-bar fill color and the surprise
chip's color+text) — these are the only places in the file this specific raw-`p.surprisePct`
pattern appeared (confirmed by grep across the whole file before and after). No other component
or file in the Meridian module uses this pattern; the three call sites #7963 already fixed are
untouched and still pass their own regression tests.

## Fix rationale

Reused the existing exported `pctTone`/`fmtSignedPct` helpers rather than writing new rounding
logic — this is a mechanical sweep for a bug class that already has a shipped, tested fix in this
same file, not a new design decision. Kept `dp=1` to match the pre-existing `.toFixed(1)` display
precision exactly, so the only behavior change is the rare near-zero-after-rounding case this bug
report is about; every ordinary (non-tie) `surprisePct` value renders byte-identically to before.

Full-suite `npm test` was not run this round — ran scoped tests for every file this change touches
or depends on (115 tests, all passing) plus a clean `tsc --noEmit`, consistent with the sandbox
contention disclosure pattern used by the sibling finding this one follows on
(`2026-11-14-meridian-viz-core-round-sign-bias.md`).
