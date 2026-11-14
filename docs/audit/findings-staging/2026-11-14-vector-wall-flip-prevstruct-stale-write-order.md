## 2026-11-14 — [FINDING, P2 Vector] Live-tick `gammaFlip`/`vexFlip` refs were overwritten BEFORE `prevStruct` captured "the previous tick" — the flip-stability guard against fabricated spot breaks compared the new flip to itself — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED — this PR |
| **Found by** | Round 548, the Ask-Largo × Night Hawk Swings / whole-site sweep's standing mandate — follow-up to round 546 (PR #7949), which flagged `vector-wall-events.ts`'s diff/dynamics logic as "worth a second look" |
| **Scope** | `src/features/vector/components/VectorChart.tsx` (live SSE tick handler inside `connectLive`); the pure `vector-wall-events.ts` module itself is correct and untouched |

### Summary

`VectorChart.tsx`'s live SSE tick handler (`createVectorEventSource(ticker, (snap) => { ... })`)
captures a `prevStruct` snapshot of the chart's wall/flip refs specifically so
`detectSpotStructureEvents`'s stability guards (`flipStable`/`callStable`/`putStable`) can tell a
real break ("spot moved while the level sat still") apart from a fabricated one ("the level itself
just moved onto a flat spot" — see that function's own doc comment, `vector-wall-events.ts:274-281`).

The capture comment says exactly this:

```ts
// Capture the PREVIOUS tick's structure before overwriting — spot-break
// detection requires the level to have been stable across the tick ...
const prevStruct = {
  gexWalls: gexWallsRef.current,
  vexWalls: vexWallsRef.current,
  gammaFlip: gammaFlipRef.current,
  vexFlip: vexFlipRef.current,
};
```

`gexWallsRef.current`/`vexWallsRef.current` were correctly written from `snap.walls`/
`snap.vexWalls` **after** this capture (a few lines below). But `gammaFlipRef.current`/
`vexFlipRef.current` were written from `snap.gammaFlip`/`snap.vexFlip` **~15 lines earlier, before**
the capture — in the same handler invocation, for the same `snap`. By the time `prevStruct` read
`gammaFlipRef.current`/`vexFlipRef.current`, those refs already held **this tick's** new value, not
the previous tick's.

### Root cause

```ts
if (snap.gammaFlip !== undefined) {
  gammaFlipRef.current = snap.gammaFlip ?? null;   // written FIRST
}
if (snap.vexFlip !== undefined) {
  vexFlipRef.current = snap.vexFlip ?? null;        // written FIRST
}
// ... darkPool handling ...
const prevStruct = {                                  // captured SECOND — too late for flip
  gexWalls: gexWallsRef.current,
  vexWalls: vexWallsRef.current,
  gammaFlip: gammaFlipRef.current,                     // == the value just written above
  vexFlip: vexFlipRef.current,                         // == the value just written above
};
if (snap.walls) { gexWallsRef.current = snap.walls; }   // written AFTER capture — correct
if (snap.vexWalls) { vexWallsRef.current = snap.vexWalls; }  // written AFTER capture — correct
```

This is the same bug *class* round 546 found in `helix-flow-merge.ts`'s `mergeFlowAlerts`
(`gex_proximity`/`gex_evaluated` merged as independent fields despite being a paired fact) and the
same class rounds 541/542/545 found four times in SPX's desk-merge plumbing: two fields that must
stay in lock-step (here, "the wall/flip structure as of the PRIOR tick") were updated at two
different points in the same code path, so one half of the pair silently became "current" while the
other half stayed "previous."

Downstream, `detectSpotStructureEvents` receives `prevFlip = prevStruct.gammaFlip` (or
`vexFlip`, via `flipForActiveLens`) and the CURRENT `flip` from the live refs, then gates on:

```ts
const flipStable =
  prevFlip === undefined ||
  (prevFlip != null && flip != null && Math.round(prevFlip) === Math.round(flip));
```

With the ordering bug, `prevFlip` and `flip` are reads of the **same ref**, taken microseconds
apart with nothing in between that could change it — `prevFlip === flip` by construction whenever
`snap.gammaFlip`/`snap.vexFlip` was present on that tick. `flipStable` can never be `false` in that
case, which defeats the guard entirely: a single bad GEX/VEX read that relocates the flip level
right onto a flat spot (the exact "one bad snapshot" scenario the sibling wall-break guards already
defend against, per `detectSpotStructureEvents`'s own doc comment) would fire a genuine
`spot_crossed_flip` event — "crossed above/below gamma flip — supportive hedging / momentum risk" —
with zero real price action, because the flip moved, not spot.

### Reproduction

Confirmed via static source-order inspection, not inference: the live-tick write for
`gammaFlipRef.current`/`vexFlipRef.current` (two lines each guarded by `snap.gammaFlip !==
undefined` / `snap.vexFlip !== undefined`) appeared at a strictly lower line number than
`const prevStruct = { ... }` on `main`, while the parallel `gexWallsRef.current`/
`vexWallsRef.current` writes appeared strictly after it — the exact asymmetry a RED test now pins
(see Fix below). No other code reads or mutates `gammaFlipRef.current`/`vexFlipRef.current` between
the two positions, so the fix is a pure reorder with no other side effect.

### Fix

Moved the `gammaFlipRef`/`vexFlipRef` writes down to sit immediately after the `gexWallsRef`/
`vexWallsRef` writes — i.e. all four structural refs now update in the same place, all strictly
after `prevStruct` captures them. `prevStruct.gammaFlip`/`prevStruct.vexFlip` are now genuinely the
prior tick's values, restoring the invariant the original comment already claimed to hold.

No other call site reads `gammaFlipRef.current`/`vexFlipRef.current` between the old write position
and the new one, and every downstream consumer (`refreshOverlays`, `emitRegime`, the GEX heatmap
marker, etc.) runs later in the same handler and already expected the post-tick value — moving the
write later does not change what they see.

### Blast radius

Single call site: `vector-wall-events.ts`'s pure functions (`diffVectorWallSample`,
`detectSpotStructureEvents`, `shiftIsDominant`) are correct and untouched — the paired-value
contract they document was simply fed a stale-vs-fresh mismatch by this one caller. No other
component calls `detectSpotStructureEvents`/`diffVectorWallSample` (confirmed via repo-wide
search — `VectorChart.tsx` is the only consumer). The sibling REST-poll path
(`helix-flow-tape-merge.ts`'s `mergeFlowTapeHead`, round 546's other named follow-up) was separately
checked and found NOT to have an instance of this bug: it delegates all paired-field merging to
`helix-flow-merge.ts`'s shared `mergeFlowAlerts` (currently being hardened in #7949), so once that
PR lands the fix applies to both the SSE and REST-poll paths automatically — no separate fix needed
there.

### Evidence

- RED: a new regression test (`VectorChart-flip-prevstruct-order.test.ts`) asserting the
  gammaFlip/vexFlip writes occur strictly after `prevStruct`'s capture failed against the pre-fix
  source (`gammaFlipRef must be written AFTER prevStruct captures the previous tick's value, not
  before`).
- GREEN: same test passes after the reorder.
- `npx tsc --noEmit` clean.
- Full `src/features/vector/**/*.test.ts` run (Node 20, `--experimental-test-module-mocks`):
  **1496 pass / 0 fail**.
