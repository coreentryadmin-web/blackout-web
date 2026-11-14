> **kind:** FINDING

## `swing-discovery-edge-eval.mjs`'s `groupByCategory` could report a hit100MfeRate above 100% — FIXED

| **Status** | FIXED |
|---|---|

**Where:** `scripts/audit/lib/swing-discovery-edge-eval.mjs`'s `groupByCategory` — the per-category
(archetype/subLane/direction/cortexDecision/...) summarizer behind
`swing-discovery-edge-analysis.mjs`'s Night Hawk Swings discovery-edge study.

**Root cause.** Every rate field this function returns (`winRate`, `hit100MfeRate`,
`hit100RealizedRate`) is divided by `withOutcome.length` (rows whose `realizedPnlPct` is finite).
But the numerators were counted over the **unfiltered** `rowsInGroup`, not `withOutcome`:

```js
const withOutcome = rowsInGroup.filter((r) => finite(r.realizedPnlPct));
const hits100Mfe = rowsInGroup.filter((r) => r.is100PlusMfe === true).length; // BUG: wrong population
```

`is100PlusMfe` is derived from `mfePct`/`peakPremium` — an entirely different field from
`realizedPnlPct`/`exitPnlPct`. A real closed position can carry a valid `peakPremium` (so
`mfePct`/`is100PlusMfe` are computable) while its `exitPnlPct` is honestly missing — exactly the
kind of data-completeness gap this audit toolkit exists to catch, not a hypothetical. Such a row
gets counted into the `hits100Mfe` numerator but is excluded from the `withOutcome` denominator,
so the numerator's population is a strict superset of the denominator's — a rate that can exceed
100%, which is mathematically impossible for a hit rate.

`wins` had the identical structural bug, but it happened to be harmless in practice: `isLoss` is
only ever non-null when `realizedPnlPct` is finite, so `rowsInGroup.filter(isLoss === false)` was
already implicitly restricted to the `withOutcome` subset. `hits100Realized` was likewise
harmless (`is100PlusRealized` is also keyed off `realizedPnlPct`). Only `hits100Mfe` — keyed off
the *different* field `mfePct` — could actually diverge from the denominator's population.

**Fix:** count every numerator (`wins`, `hits100Mfe`, `hits100Realized`) over `withOutcome`
instead of `rowsInGroup`, matching the shared convention `banger-discovery-edge-eval.mjs`'s
`bucketByVariableQuantile`/`baselineSummary` already use (every per-bucket rate numerator drawn
from the exact same population as its denominator).

**Evidence (RED → GREEN):** added a regression test with two rows sharing one category — row A a
normal closed trade with both `peakPremium` and `exitPnlPct`; row B with `peakPremium` present but
`exitPnlPct: null` (so `realizedPnlPct` is null, excluded from `withOutcome`, but `is100PlusMfe`
is still `true`). Pre-fix: `hit100MfeRate` returned `200` (both rows counted in the numerator
against a denominator of 1) — an impossible rate, proving the bug concretely. Post-fix:
`hit100MfeRate` returns `100` (only row A, the sole `withOutcome` member, counted). Ran
`npx tsx --experimental-test-module-mocks --test scripts/audit/lib/swing-discovery-edge-eval.test.mjs`
— 11/11 pass (10 pre-existing + 1 new).

**Blast radius:** only `groupByCategory` in this one pure helper. Its sole consumer,
`scripts/audit/swing-discovery-edge-analysis.mjs`, calls it as a black box and needs no change.
`scripts/audit/lib/swing-exit-simulation-eval.mjs` only references this file's shape in a comment
(no import), unaffected.

**Fix rationale:** restrict numerators to the shared denominator population rather than inventing
a new/wider denominator — this is the smaller, more conservative fix, and it matches the
convention this file's own header says it mirrors (`banger-discovery-edge-eval.mjs`'s reused
bucketing/verdict machinery, where every per-bucket rate numerator and denominator are drawn from
the identical filtered population).
