> **kind:** FINDING

## swing-persistence-eval.test.mjs claimed oracle parity with accumulation-store.ts but never actually checked it — FIXED

| | |
|---|---|
| **Area** | `scripts/audit/lib/swing-persistence-eval.test.mjs` (tests `scripts/audit/swing-persistence-recall.mjs`'s mirrored `meetsPersistence`/`ARCHETYPE_PERSISTENCE` copy of `src/lib/swing/accumulation-store.ts` / `src/lib/swing/taxonomy.ts`) |
| **Severity** | P2 — tooling/test-coverage integrity, not a live product bug |
| **Status** | FIXED |

### What's actually wrong

`scripts/audit/swing-persistence-recall.mjs` keeps its own hand-copied mirror of production's
cross-session persistence gate (`meetsPersistence`, `hasCorroboration`, `ARCHETYPE_PERSISTENCE`)
because it's a plain `.mjs` CLI script with no TS path aliases — the file's own header says this
copy "is a COPY of accumulation-store.ts's own logic, not an import... must be kept in lockstep
with it," and its test file's header goes further, claiming the copy "is exercised here via a
light re-import trick so the predicate logic doesn't drift silently from accumulation-store.ts's
own `meetsPersistence`/`hasCorroboration`."

That claim was false. Every test in `swing-persistence-eval.test.mjs` imported and called ONLY the
local mirrored copy — never the real `src/lib/swing/accumulation-store.ts` function. The 8 existing
tests are tautological: they prove the copy is internally self-consistent, never that it still
agrees with production. And the two files don't even share a calling convention — the real
`meetsPersistence(row, archetype)` takes archetype as a second positional argument (every real call
site resolves it separately: `accumulation-store.ts` lines 333/379/415), while the mirrored copy
reads `row.archetype` directly, a field the real function's `PersistenceRowFields` type doesn't even
have.

### Why this matters (not hypothetical — it already happened once)

PR #4606 (2026-09-08) changed `taxonomy.ts`'s `ARCHETYPE_PERSISTENCE` for 5 archetypes
(BREAKOUT/PULLBACK_CONTINUATION/MEAN_REVERSION/FLOW_ACCUMULATION/SECTOR_ROTATION) and, in the SAME
commit, manually updated `swing-persistence-recall.mjs`'s mirrored copy to match — its own commit
message calls this out explicitly ("its own header comment requires this"). That manual-sync
discipline worked that one time, but nothing in the test suite actually verifies it keeps working:
the sync is enforced by a human remembering, not by a test.

### Proof the existing tests would NOT catch a real regression (RED, reverted after)

Reverted ONLY `swing-persistence-recall.mjs`'s `PULLBACK_CONTINUATION` entry back to its
pre-#4606 value (`{minDistinctSessions:2, requiresCorroboration:false}`) while leaving
`taxonomy.ts`'s real rule untouched (`{1, true}`) — exactly the "one file updated, the other
forgotten" drift shape #4606 had to call out by hand. Result: **all 8 pre-existing tests in
`swing-persistence-eval.test.mjs` stayed GREEN**, because none of them names
PULLBACK_CONTINUATION, MEAN_REVERSION, FLOW_ACCUMULATION, SECTOR_ROTATION, or
POST_EARNINGS_DRIFT — 5 of the mirror's 8 archetype rows have no dedicated assertion at all, and
the only cohort-level test (`cohortFor`'s EWY repro) happens to use BREAKOUT, which the stale edit
didn't touch. A real future PR that updated `taxonomy.ts` but forgot the mirror would ship the same
way: green CI, silently stale recall-measurement math for whichever archetype got missed.

### The fix

Added a new "ORACLE PARITY" test that imports the REAL `meetsPersistence` from
`src/lib/swing/accumulation-store.ts` (and `SWING_ARCHETYPES` from `taxonomy.ts`) and compares its
output against the mirrored copy — calling EACH the way its own source actually expects (real:
`meetsPersistence(row, archetype)`; mirror: `meetsPersistence({...row, archetype})`) — across every
archetype in `SWING_ARCHETYPES` plus the `null` (unclassified) default, crossed with a matrix of
`distinct_session_days` (0/1/2/3/NaN) × `last_session_signal_kinds` (0/1/2 distinct kinds) shapes.
This is the exact same genre of oracle-parity proof `banger-quote-tick-replay-eval.test.mjs` already
does correctly for its own mirrored copy of `src/lib/zerodte/scale-out.ts`'s
`deriveScaleOutAction` — this file just never actually did it despite its header comment claiming
to.

Re-ran the RED repro above with the new test present: the 8 old tests stayed green, the new
ORACLE PARITY test failed immediately and correctly (`archetype=PULLBACK_CONTINUATION
days=1 kinds=["FLOW","STRUCTURE"]: mirrored copy says false, real accumulation-store.ts says
true`). Restored the file and re-ran: all 9 tests green.

### Evidence

```
# RED — PULLBACK_CONTINUATION silently reverted in the mirror only, taxonomy.ts untouched
# tests 9
# pass 8
# fail 1
not ok 9 - ORACLE PARITY: the mirrored meetsPersistence must agree with the REAL accumulation-store.ts one for every archetype
  error: archetype=PULLBACK_CONTINUATION days=1 kinds=["FLOW","STRUCTURE"]: mirrored copy says false, real accumulation-store.ts says true

# GREEN — after restoring the mirror
# tests 9
# pass 9
# fail 0
```

`tsc --noEmit` clean. `accumulation-store.test.ts` + `taxonomy.test.ts` + this file: 30/30 pass on
Node 20.

### Blast radius

Single file (`scripts/audit/lib/swing-persistence-eval.test.mjs`) — a new test added, nothing
removed or weakened. No production code touched. No other test file claims this specific "kept in
lockstep" oracle-parity relationship without actually checking it (checked
`print-window-eval.test.mjs`, the sibling file this one's header cites as having "the same
reasoning" — that file imports and runs the real classifier logic correctly already; only this one
had the gap).

### Fix rationale

Could have instead deleted the misleading header claim, but that would leave the real risk (silent
mirror drift) unaddressed — the whole point of this audit script's own existence is to measure a
hypothesis against the CURRENT live rule, not a stale one, so a drift that silently changes what it
measures is worse than a crash. Adding the oracle-parity check makes the claim in the header
actually true, matching the discipline the sibling `banger-quote-tick-replay-eval.test.mjs` already
established for its own mirrored copy.
