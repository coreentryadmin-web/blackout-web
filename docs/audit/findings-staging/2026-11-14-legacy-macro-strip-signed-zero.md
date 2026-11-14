> **kind:** FINDING

# Night Hawk Legacy macro strip — self-contradictory signed zero on the overnight SPX gap

| **Status** | FIXED (PR pending) |
|---|---|
| **Area** | Night Hawk Legacy — digest board macro context strip (display layer, not play-generation) |
| **File** | `src/features/nighthawk/components/LegacyMacroStrip.tsx` |
| **Severity** | P3 — cosmetic/trust defect, no trading-decision impact (pure display) |

## Root cause

`LegacyMacroStrip` renders the SPX overnight gap with a hand-rolled sign prefix checked against
the **unrounded** value, then lets `toFixed(2)` print the number (and a derived percent) using
its **own** sign:

```ts
const pct = ((macro.overnightGapPts / macro.priorClose) * 100).toFixed(2);
items.push(`SPX gap ${macro.overnightGapPts >= 0 ? "+" : ""}${macro.overnightGapPts.toFixed(2)} (${pct}%)`);
```

`Number.prototype.toFixed` preserves the sign of its receiver even when the rounded magnitude is
exactly `0` — `(-0.003).toFixed(2) === "-0.00"`. So any real, plausible immaterial overnight gap
(a few hundredths of an SPX point — noise, not a real gap) renders a negative sign on a value a
trader reads as flat, and the mirror-image tiny positive gap gets a spurious `"+"` prefix from
the manual `>= 0` check even though the displayed digits are `0.00`.

This is the exact "self-contradictory signed zero" class already fixed in `fmtSurprisePct`
(`src/lib/meridian/meridian-earnings-analytics-core.ts`) and `fmtPct`/`fmtShiftPercentForStrike`
before it — this sibling in the Night Hawk Legacy macro strip was never swept.

## Evidence (live repro, before fix)

```js
function original(gap, priorClose) {
  const pct = ((gap / priorClose) * 100).toFixed(2);
  return `SPX gap ${gap >= 0 ? "+" : ""}${gap.toFixed(2)} (${pct}%)`;
}
original(-0.003, 6000);   // "SPX gap -0.00 (-0.00%)"   <- negative sign, zero digits
original(0.0001, 6000);   // "SPX gap +0.00 (0.00%)"    <- spurious "+" prefix
original(-2.5, 6000);     // "SPX gap -2.50 (-0.04%)"   <- correct, real move still works
```

`macro.overnightGapPts` is populated live from `confirmData.overnight_gap_pts` in
`src/features/nighthawk/command-deck/containers.tsx:490` — a real server-computed float with no
floor applied, so a near-zero overnight drift is a normal, expected input, not a contrived edge
case.

## Fix

Round the **magnitude** to 2dp first, then reapply the sign (`Math.sign(n) * Math.round(Math.abs(n)*100)/100`),
matching the established fix pattern used across the repo (`gamma-desk.ts`, `board.ts`,
`vector-board-table-utils.ts`, `fmtSurprisePct`, etc.). A value that rounds to 0 at 2dp yields a
`±0` which `(±0).toFixed(2)` renders as a bare `"0.00"` with no stray minus (`(-0).toFixed(2) ===
"0.00"`, verified), and the prefix check (`rounded > 0`) is false for both `+0` and `-0`, so no
spurious `"+"` either. Applied identically to both the point gap and the derived percent so the
two never disagree about whether the move is material.

## Blast radius

Single call site — `LegacyMacroStrip` is the only renderer of `overnightGapPts`/the derived
percent (confirmed via repo-wide grep). No other component reads this field, so the fix is
fully contained.

## Test (RED → GREEN proven via `git stash` isolation)

Added to `src/features/nighthawk/components/LegacyMacroStrip.test.ts`:
- a -0.003pt gap must render `SPX gap 0.00 (0.00%)` with no `-0.00` anywhere
- a +0.0001pt gap must render the same, with no `+0.00` anywhere
- a real -2.5pt gap must still render `SPX gap -2.50 (-0.04%)` correctly

Pre-fix (component reverted via `git stash`, test kept): 5/7 pass, 2/7 fail — both new
zero-sign-bug tests failed with the exact `"+0.00"`/`"-0.00"` contradiction. Post-fix: 7/7 pass.

`npx tsc --noEmit` clean on Node 20.
