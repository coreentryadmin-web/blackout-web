## 2026-11-14 — [FINDING, P3 audit tooling] `zerodte-sim-replay.mjs`'s `sessionHeat` claimed "byte-for-byte" parity with `board.ts` but had drifted — wrong phase/label/heat_pct/note for the whole 15:00-16:00 ET window, plus an invalid `SessionHeatState` value — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED — this PR |
| **Found by** | Round 585's "byte-for-byte equivalence claim audit" (Angle 1), a follow-up to the prior round's `gex-wall-invariants.mjs` finding — the same bug *shape* (a helper claiming exact parity with a named production function without actually re-verifying it) checked across every `scripts/audit/**` file making that claim |
| **Scope** | `scripts/audit/zerodte-sim-replay.mjs`'s local `sessionHeat()` helper (the 0DTE Level-1 snapshot replayer used to drive the admin-only `?sim=1` Night Hawk board demo). The real production function, `src/lib/zerodte/board.ts`'s exported `sessionHeat`, is correct and untouched — this is a 0DTE DECISION file, read-only for comparison per the standing hard-exclusion. |

### Summary

`zerodte-sim-replay.mjs` writes synthetic `ZeroDteBoardPayload` snapshots to the Redis key the
real Night Hawk board UI reads, so an admin can watch a whole simulated RTH session (WATCH →
commit → trims → exits) render through the real panel. Its local `sessionHeat()` helper computes
the session's phase/label/heat_pct/note for the header meter, with a doc comment claiming:

```js
/** sessionHeat — byte-for-byte the logic in src/lib/zerodte/board.ts:29. */
```

It was not. Production's real `sessionHeat` (`board.ts`) uses the G-14 commit-cutoff / time-stop
boundaries (15:30 / 15:50 ET):

```ts
const OPEN = 9*60+30, TEN = 10*60, COMMIT_CUTOFF = 15*60+30, TIME_STOP = 15*60+50, CLOSE = 16*60;
// ... RTH until COMMIT_CUTOFF, then POST_COMMIT until TIME_STOP, then LATE_SESSION until CLOSE
```

The clone instead used a stale 15:00/15:30 split with an invented `"POWER_HOUR"` state:

```js
const OPEN = 9*60+30, TEN = 10*60, PH = 15*60, PH_END = 15*60+30, CLOSE = 16*60;
// ... RTH until PH (15:00), then "POWER_HOUR" until PH_END (15:30), then "LATE_SESSION" until CLOSE
```

`"POWER_HOUR"` was never a member of production's `SessionHeatState` union
(`PRE_MARKET | OPENING_DRIVE | RTH | POST_COMMIT | LATE_SESSION | CLOSED`) — the clone could emit a
state value the real type and UI never recognize. The whole 15:00-16:00 ET window also carried the
wrong label/heat_pct/note: e.g. production says "All engines live — new 0DTE commits until 3:30 PM
ET" through 15:30, the clone cut that off 30 minutes early and substituted an invented
"Power-hour engine window" note; production's real 15:30-15:50 `POST_COMMIT` phase ("No new 0DTE
commits after 3:30 PM ET — managing open risk to the 3:50 PM hard exit", heat_pct 70) had no
equivalent in the clone at all.

### Root cause

A straight drift: production's `board.ts` moved its commit-cutoff/time-stop boundaries from
15:00/15:30 to 15:30/15:50 at some point (the G-14 commit-cutoff gate and the 3:50 PM hard-exit
time-stop are both referenced by name in the real function's comments), and this sim-only clone
was never updated to match — exactly the "copy, not an import" drift risk every other clone in
this toolkit's header comments warns about, except this one's own header asserted the drift could
not happen ("byte-for-byte") without anything actually re-verifying that claim.

### Fix

Rewrote `sessionHeat()`'s thresholds, states, labels, heat_pct and notes to match `board.ts`'s
real `sessionHeat` exactly: `COMMIT_CUTOFF`/`TIME_STOP` naming and values (15:30/15:50), the
`POST_COMMIT` state (heat_pct 70) replacing the invented `POWER_HOUR`, and every note string
copied verbatim from production. `sessionHeat`'s `state` output is validated downstream in this
same file only as a generic non-empty string (`assertValidBoardPayload`), so correcting the state
set does not require any other change in this file.

### Blast radius

Single helper, single consumer (`buildSyntheticBoard`, the one call site at line ~465). No other
file imports this clone (`export { ..., sessionHeat, ... }` is used only by this file's own CLI
and its sibling test file). Does not touch `src/lib/zerodte/board.ts` or any other 0DTE decision
file.

### Evidence

- RED: added an oracle-parity regression test (`zerodte-sim-replay.test.mjs`) that imports the
  REAL `sessionHeat` from `src/lib/zerodte/board.ts` (read-only comparison, never modified) and
  sweeps every minute of a 24-hour trading day plus the closed-day case, asserting `deepEqual`
  against the clone. Against the pre-fix clone: fails at `et=600` (10:00 ET, RTH) on the `note`
  text, and would fail across the whole 15:00-16:00 window on `state`/`label`/`heat_pct`/`note`.
- GREEN: same test passes 1440/1440 minutes + the closed-day case after the fix.
- `npx tsx --experimental-test-module-mocks --test scripts/audit/zerodte-sim-replay.test.mjs` —
  12/12 pass (10 pre-existing + 2 new).
- Also independently re-verified `scripts/audit/lib/print-window-eval.mjs`'s own "copy, not a
  re-export" claim against `src/lib/zerodte/earnings-print-window.ts`'s real `assessPrintWindow`
  with a brute-force comparison across every date/time/status/now-minute edge case this round
  could construct — 0 mismatches, claim holds. `scripts/audit/lib/banger-quote-tick-replay-eval.mjs`'s
  "byte-for-byte" claim (vs `deriveScaleOutAction`/`live-sync.ts`) was also independently
  re-verified: its own test file already proves tick-by-tick oracle parity against the real
  production function including the exact peak-vs-mark edge case that motivated the claim, and a
  fresh mathematical check confirms the clone's `mark >= threshold` scale-trigger test is provably
  equivalent to production's `peak >= threshold` test under this clone's full-tick (never sampled)
  replay — no drift found in either.
