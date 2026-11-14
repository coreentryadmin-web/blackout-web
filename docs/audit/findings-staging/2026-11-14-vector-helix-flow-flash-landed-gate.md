## 2026-11-14 — [FINDING, P3 Vector] Live Helix flow flash/chart-focus fired for prints the cap trim immediately evicted — the member could see the chart jump focus to a strike that never appeared anywhere in the Live Helix rail — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED — this PR |
| **Found by** | Round 550, the Ask-Largo × Night Hawk Swings / whole-site sweep's standing mandate — assigned follow-up from round 549's full read of `VectorChart.tsx`'s live SSE tick handler (which confirmed no further `write-before-capture` instances there beyond #7953), redirected to sweep `use-vector-helix-flows.ts` instead |
| **Scope** | `src/features/vector/lib/use-vector-helix-flows.ts` (`ingestFlow`); new pure helper `insertFlowIntoLiveHelixPool` added to `src/features/vector/lib/vector-helix-flows.ts` |

### Summary

The Vector desk's Live Helix rail (`VectorHelixRail.tsx`, fed by `useVectorHelixFlows`) keeps an
in-memory pool capped at `VECTOR_LIVE_HELIX_TAPE_CAP` (40) prints, trimmed by premium within a DTE
bound (`trimVectorHelixFlowPool`). Every live SSE print passes through `ingestFlow`, which decides
whether to **flash** the print (highlight it + call `onFlowFlash`, which `VectorPageShell.tsx`
wires to `pushHelixChartFocus` — it jumps the chart's focus marker to that print's strike) purely
from a "have I seen this exact print before" memory set (`seenRef`), **independent of whether the
insert-then-trim that runs immediately afterward actually keeps the print in the pool.**

`seenRef` is seeded only from the **top-cap pool that survived the last fetch/trim**
(`seedSeen(pool)` inside `setPool`/`loadSessionTape`, and again on every `refreshSessionTape`
reseed) — never from the full ~200-row session fetch. So a print that was fetched but ranked
outside the top 40 by premium is **not** remembered as "seen." `helix-flow-merge.ts`'s own doc
comment (added in #7949, the sibling fix this round followed up on) documents that the exact same
print **can legitimately re-broadcast over SSE** after the REST-seeded pool already holds it — a
GEX re-evaluation re-grading the print against moved wall levels. When that re-broadcast's premium
is below the current top-40 cutoff (which is *why* it was never in the kept pool to begin with),
`ingestFlow` treats it as brand new, fires the flash/`onFlowFlash` unconditionally, and only then
inserts it — the trim's own premium sort immediately slices it back out, in the same tick.

Net effect: the chart's focus marker jumps to a strike that the member cannot find anywhere in the
Live Helix rail they're looking at — a flash with nothing visible behind it.

### Root cause

```ts
// src/features/vector/lib/use-vector-helix-flows.ts (before)
const ingestFlow = useCallback(
  (alert: FlowAlert, opts: { flash: boolean }) => {
    if (!isFlowSinceSessionOpen(alert, sessionOpenMsRef.current)) return false;
    const key = flowDedupeKey(alert);
    const isNew = !seenRef.current.has(key);
    if (isNew) seenRef.current.add(key);

    setFlows((prev) => {
      const idx = findMatchingFlow(prev, alert);
      let next: FlowAlert[];
      if (idx >= 0) {
        const merged = mergeFlowAlerts(alert, prev[idx]!);
        const rest = prev.filter((_, i) => i !== idx);
        next = [merged, ...rest];
      } else {
        next = [alert, ...prev];
      }
      return applySessionPool(next);   // <- trim happens HERE, result discarded by the caller
    });

    if (isNew && opts.flash) {         // <- fires regardless of whether the trim above kept it
      markFlash(key);
      onFlowFlashRef.current?.(alert);
    }
    setLive(true);
    return true;
  },
  [applySessionPool, markFlash]
);
```

`isNew` answers "have I ever recorded this key," not "is this print about to be visible." The
flash decision at the bottom never looks at what `applySessionPool(next)` actually returned, so a
print the trim drops is flashed exactly like one that lands.

### Reproduction

Deterministic, not timing-dependent — `trimVectorHelixFlowPool` always re-sorts by premium and
slices to the cap, so inserting a print whose premium ranks below the current cutoff reliably gets
sliced back out in the same call. New test fixtures in `vector-helix-flows.test.ts` reproduce the
exact shape: a pool already at cap with higher-premium prints, plus one incoming low-premium print
— the naive "insert, don't check" behavior would report it as landed when it in fact was evicted
(this is what the pre-fix `ingestFlow` effectively assumed every time `isNew` was true).

### Fix

Added `insertFlowIntoLiveHelixPool(prev, incoming, sessionOpenMs, cap, maxDte)` to
`vector-helix-flows.ts` — the same merge-or-insert-then-session-filter-then-trim pipeline `ingestFlow`
already ran, but returning `{ pool, landed }`, where `landed` is computed by checking the incoming
print's dedupe key against the **actual post-trim pool**. `ingestFlow` now gates `markFlash` /
`onFlowFlashRef.current?.(alert)` on `isNew && opts.flash && landed`, computed and fired from
*inside* the `setFlows` updater (so it always sees the same `pool` that gets returned/rendered, not
a value read back out of React state before the update has actually applied — the same discipline
`refreshSessionTape`'s existing `seedSeen(merged)` call already uses in this file).

`seenRef`'s own "seeded only from the kept pool" behavior is unchanged and is NOT itself a bug: once
a print's key is correctly reported as `landed`, it being later evicted by a subsequent trim and
potentially re-flashed on a genuine future reappearance is correct — the print really did leave and
re-enter the visible rail in that case. This fix narrows to the demonstrably wrong case: flashing on
a reappearance that never actually happens because the trim vetoes it in the same tick.

### Blast radius

Single call site: `use-vector-helix-flows.ts:ingestFlow` is the only caller of this insert logic
(confirmed via repo-wide search for `findMatchingFlow`/`mergeFlowAlerts` usage — the only other
caller is `helix-flow-tape-merge.ts`'s `mergeFlowTapeHead`, the REST-poll path, which has no flash
decision to gate and was unaffected). `applySessionPool` (session-filter + trim, used by
`setPool`/`refreshSessionTape`) is untouched — only `ingestFlow`'s insert path was rewired to use
the new helper, which performs the equivalent filter+trim plus the landed check in one pass.

The companion "sibling" area from the same round's assignment — `VectorChart.tsx`'s
`horizonHistoryRef` trail-stamping interval (~line 4227-4249) and the horizon-scoped wall-fetch
effect around it — was read in full and found correct: all refs it reads (`horizonWallsRef`,
`horizonFlipRef`, `gammaFlipRef`, `wallTrailSecRef`) are read live via `.current` inside the
interval callback (no stale-closure capture), the `wallTrailSecRef` sync effect runs before this
effect on every render where `wallTrailSec` changes (declared earlier in the component), and
`buildWallHistorySample`/`recordWallSample` have no carry-forward or ordering bug. No fix needed
there.

### Evidence

- RED: file-copy isolation (reverted `vector-helix-flows.ts` to the pre-fix `main` version while
  keeping the new tests) — 4 new tests failed with
  `insertFlowIntoLiveHelixPool is not a function`.
- GREEN: same 4 tests pass once the helper + call-site rewire are restored (20/20 total in
  `vector-helix-flows.test.ts`).
- `npx tsc --noEmit` clean.
- `src/features/helix/lib/helix-flow-merge.test.ts` + `helix-flow-tape-merge.test.ts` +
  `vector-helix-flows.test.ts` together: 35/35 pass (Node 20,
  `--experimental-test-module-mocks`).
