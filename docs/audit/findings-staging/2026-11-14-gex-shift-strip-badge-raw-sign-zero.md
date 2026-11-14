> **kind:** FINDING

# GEX shift strip/badge: raw-value sign ternary + `.toFixed()` rendered self-contradictory "+0%"/"-0%" on near-zero wall-strength shifts

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (correctness — misleading display, not a crash; cosmetic but trust-eroding on a live GEX read) |
| **Mandate** | Standing performance/correctness audit mandate (sign-bias-rounding-tie / self-contradictory-signed-zero bug class; this session's ~35th+ instance) |

## Root cause

`GexShiftLeadersStrip.tsx` and `GexMatrixShiftBadge.tsx` each hand-rolled their own local
`fmtPct` helper:

```ts
function fmtPct(pct: number): string {
  const sign = pct >= 0 ? "+" : "";
  return `${sign}${pct.toFixed(0)}%`;
}
```

Both check the sign on the **raw, unrounded** `pct` and separately call `.toFixed(0)` on that
same raw value, instead of rounding first and reading the sign off the rounded result.
`Number.prototype.toFixed` keeps the original sign of its receiver even once the rounded
magnitude is exactly `0` (per spec: if `x < 0`, the `"-"` is applied before the magnitude is
computed) — e.g. `(-0.3).toFixed(0) === "-0"`. So for a wall whose strength shifted by a hair:

- `pct = -0.3` (melted by a hair, rounds to 0%): ternary adds no `"+"` (correct, it's negative),
  but `(-0.3).toFixed(0)` is `"-0"` on its own → final string `"-0%"`, a spurious negative zero.
- `pct = +0.3` (built by a hair, rounds to 0%): ternary adds `"+"` (it's non-negative), and
  `(0.3).toFixed(0)` is `"0"` → final string `"+0%"`, a plus sign on a value that rounds to
  nothing.

Both values come from `wallStrengthShift()` (`shift-math.ts`), which computes a **magnitude**-
based strength % (`(|current| - |baseline|) / |baseline| * 100`) that is frequently small for a
wall whose dollar-GEX barely moved between ticks — exactly the near-zero case this bug class
needs to fire.

The fix for this *exact* bug class already exists in the same file, one function up:
`fmtShiftPercentForStrike` (round-532-era fix, its own "BUG THIS FIXES" comment) rounds
`Math.abs(pct)` first and reads the sign off the rounded integer, so a magnitude that rounds to
0 reads a plain `"0%"` with no sign either way. That fix was never extended to
`wallStrengthShift`'s sibling `pct` — its two consumers each wrote their own naive formatter
instead of reusing (or mirroring) the already-fixed pattern.

## Evidence

Regression test (`shift-math.test.ts`) reproduces the old buggy formatter inline and shows it
rendering the self-contradictory output, then shows the new shared formatter correcting it:

```
oldBuggyFmtPct(-0.3)  === "-0%"   (-- spurious negative zero, reproduced from the deleted code)
oldBuggyFmtPct(0.3)   === "+0%"   (-- plus sign on a value that rounds to nothing)

fmtWallStrengthShiftPct(-0.3) === "0%"   (-- fixed)
fmtWallStrengthShiftPct(0.3)  === "0%"   (-- fixed)
```

RED→GREEN proof: with only the new `fmtWallStrengthShiftPct` export removed from `shift-math.ts`
(component files unchanged), the new test subtests in `shift-math.test.ts` fail
(`TypeError: fmtWallStrengthShiftPct is not a function` → 5 failing subtests, 17 pass). With the
fix restored, `npx tsx --experimental-test-module-mocks --test shift-math.test.ts` reports
**22/22 pass, 0 fail**. `npx tsc --noEmit` clean (Node 20.20.0).

(Full-suite `npm test` was not run this round — concurrent agent activity on the shared sandbox
checkout made a full run unreliable per `CLAUDE.md`'s sandbox-contention note; scoped
test-file + `tsc --noEmit` evidence above stands in for it, consistent with that note's own
guidance.)

## Blast radius

Two call sites, both now fixed by reusing one new shared formatter instead of each carrying its
own copy of the broken logic:

- `src/components/gex/GexShiftLeadersStrip.tsx` — the cross-desk "Intraday shift" strip (call
  wall / put wall leaders), mounted on Vector/desk surfaces.
- `src/components/gex/GexMatrixShiftBadge.tsx` — the inline per-cell shift-% pill rendered inside
  the GEX matrix itself (`GexHeatmap.tsx`'s matrix cells), including its tooltip text.

No other call site of `wallStrengthShift` exists in the repo (grepped
`wallStrengthShift(` — only these two consumers plus the engine file itself and its test).

## Fix rationale

Added `fmtWallStrengthShiftPct(pct)` to `shift-math.ts` itself — the same file that already
hosts the correct pattern for the sibling raw-delta `pct` (`fmtShiftPercentForStrike`) — rather
than fixing each component's local copy independently, so future consumers of
`wallStrengthShift` have one correct formatter to reach for instead of a third chance to
reintroduce the bug. Deliberately kept the existing display convention (bare ASCII `"-"` from
the rounded integer's own sign, not the unicode `"−"` `fmtShiftPercentForStrike` uses) so the
visual output for non-zero values is byte-identical to before — only the near-zero
self-contradiction is fixed, nothing else about the display changes.
