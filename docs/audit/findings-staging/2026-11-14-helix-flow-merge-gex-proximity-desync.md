> **kind:** FINDING

# `mergeFlowAlerts` could resurrect a stale GEX wall badge after a fresh re-evaluation cleared it

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 — UI data-correctness (stale derived label, not a crash/outage) |
| **Area** | `src/features/helix/lib/helix-flow-merge.ts` — shared SSE↔REST flow-print merge, consumed by Helix's `FlowFeed.tsx` **and** Vector's `useVectorHelixFlows` (`use-vector-helix-flows.ts`) live-tape hook |
| **Found by** | Round 546 audit — same bug CLASS (fresh-lane overlay forgetting a paired/derived field) rounds 541/542/545 found four times in SPX's desk-merge plumbing, now found in the Vector/Helix flow-merge lane after rounds 541/542/545 exhausted the SPX neighborhood |

## Root cause

`FlowAlert.gex_proximity` and `FlowAlert.gex_evaluated` are a **paired** fact, not two
independent fields. Per `src/lib/api.ts`'s own doc comment on `gex_proximity` (and the comments in
`flow-gex-proximity.ts` / `flow-gex-enrichment.ts`):

- `gex_evaluated: true` + `gex_proximity` **absent** means "we compared this print against real
  GEX levels this round and genuinely found no nearby level" — a real negative, not a gap.
- `gex_evaluated: false` (or absent) + `gex_proximity` absent means "we never evaluated this print
  at all" (past the 100-ticker enrichment cap, or the per-ticker lookup timed out).

GEX walls move through a trading session, so the exact same print (identified by
`findMatchingFlow`'s ticker/strike/option_type/alerted_at-to-the-second composite key) can
legitimately be **re-graded** against different levels at different times — the live path for
this is an SSE re-broadcast of a print the REST-seeded session pool already holds
(`useVectorHelixFlows`'s `ingestFlow` calls `mergeFlowAlerts(alert, prev[idx])` whenever
`findMatchingFlow` finds the incoming SSE row already in the pool).

The old `mergeFlowAlerts` merged the two fields **independently**:

```ts
gex_proximity: primary.gex_proximity ?? fallback.gex_proximity,
// gex_evaluated: whatever the blind `...fallback, ...primary` spread happened to leave
```

`??` cannot tell "evaluated and cleared" (a fresh, real `undefined`) apart from "not evaluated at
all" (also `undefined`) — it always preferred the OLD truthy proximity over the NEW falsy one. So
once any merge pass tagged a print `near_put_wall`/`near_call_wall`/`at_call_wall`/etc., a later,
strictly fresher re-evaluation that correctly determined the print was no longer near anything
could never clear that badge — the stale label would survive every subsequent merge for that
print's lifetime on the tape, paired with a `gex_evaluated` that the blind spread could
independently set to `true` (making the stale badge look freshly confirmed) or `false`
(making it look like a confirmed-wall print that was simultaneously "never evaluated" —
internally contradictory either way).

This is the same bug class rounds 541/542/545 fixed four times in SPX's `spx-desk-merge.ts`: a
fast-polling/SSE lane overlays a fresher value for field X (here, attempting to overlay
`gex_proximity`) but doesn't overlay the paired/derived field Y (`gex_evaluated`) atomically with
it, producing an internally-inconsistent merged object.

## Evidence

Added two regression tests to `helix-flow-merge.test.ts`. Confirmed RED on the pre-fix code
(file-copy isolation, not `git stash`, per sandbox guidance):

```
not ok 9 - mergeFlowAlerts does not resurrect a stale gex_proximity once a fresh evaluation clears it
    + actual - expected
    + 'near_put_wall'
    - undefined

not ok 10 - mergeFlowAlerts DOES fall back to the stale pair when primary itself was never evaluated
    false !== true
```

(Test 10 independently shows the *other* half of the same bug: when primary legitimately was
*not* evaluated this round, the blind spread let primary's explicit `gex_evaluated: false`
overwrite fallback's `true` even while `??` kept serving fallback's real `near_put_wall` —
i.e. the merged row claimed "never evaluated" while displaying a wall badge.)

Post-fix: `11/11 pass` on `src/features/helix/lib/helix-flow-merge.test.ts`, plus the sibling merge
suites `helix-flow-tape-merge.test.ts` (28 tests), `helix-flow-tape-merge-undated.test.ts`,
`vector-universe-merge.test.ts`, `vector-spy-volume-merge.test.ts` (31 tests total) all green,
confirming no behavior change for the untouched merge paths. `npx tsc --noEmit` clean.

## Fix

Decide the `gex_proximity`/`gex_evaluated` pair from **one source**, atomically:

```ts
const primaryEvaluated = primary.gex_evaluated === true;
const gexProximity = primaryEvaluated ? primary.gex_proximity : fallback.gex_proximity;
const gexEvaluated = primaryEvaluated ? true : fallback.gex_evaluated;
```

When primary carries a real evaluation this round, trust it completely — including a cleared
(`undefined`) result. Only when primary itself was not evaluated this round does the whole pair
fall back to fallback's, wholesale — never split across the two sources.

**Deliberately left unchanged:** every other field in the merge (`fill_price`, `ask_pct`,
`underlying_price`, `open_interest`, `implied_volatility`, `otm_pct`, `alert_rule`, `score`,
`alerted_at`, `event_at`, `alert_id`) is a genuinely independent scalar with no paired partner, so
the existing field-by-field `??`/`>0` logic for those is correct as-is and was not touched.

## Blast radius

`mergeFlowAlerts` is imported by three consumers, all of which now get the fix for free from the
one shared function:
- `src/features/helix/components/FlowFeed.tsx` — Helix's own live flow tape UI (wall badges via
  `helix-flow-format.ts`'s `gexProximityFlags`, and `ContractDrilldownDrawer.tsx`).
- `src/features/vector/lib/use-vector-helix-flows.ts` — Vector's live-session flow panel (same
  badge, via `vector-pulse.ts`).
- `src/features/helix/lib/helix-flow-tape-merge.ts` — re-exports/uses the same merge for tape-head
  reconciliation.

No server-side consumer is affected — Largo's `flow_full_state`/`get_flow_tape` tools read
server-computed `gex_proximity`/`gex_evaluated` directly from `enrichFlowsWithGex` (always an
atomically-computed pair per print, never merged client-side), so this bug was confined to the
two client-side live-tape UIs above.
