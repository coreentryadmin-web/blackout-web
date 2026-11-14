> **kind:** FINDING

## zerodte-flow-history.mjs's dteFromExpiryAsOf claimed to mirror flow-dte.ts's dteFromExpiry exactly but had zero test coverage — FIXED

| | |
|---|---|
| **Area** | `scripts/audit/lib/zerodte-flow-history.mjs` (the shared point-in-time flow-history loader used by `zerodte-min-dominance-real-cost-ab.mjs` and `zerodte-missed-trades-tracker.mjs`) |
| **Severity** | P3 — tooling/test-coverage integrity, not a live product bug |
| **Status** | FIXED |

### What's actually wrong

`zerodte-flow-history.mjs`'s own module comment (added 2026-10-20, documenting a real correctness
bug it fixes — see the file's header) says its local `dteFromExpiryAsOf` helper
*"Mirror[s] flow-dte.ts's dteFromExpiry exactly (ET-session-anchored whole-day diff), just with the
'today' anchor supplied by the caller instead of defaulting to Date.now()"* — and even notes the
real `src/lib/flow-dte.ts`'s `dteFromExpiry(expiryYmd, nowMs)` already accepts an optional `nowMs`
parameter, which is literally "exactly what" the mirror reimplements by hand instead of calling.

Despite that explicit "mirrors exactly" claim, **this file had no test file at all** — the same
bug class as `swing-persistence-eval.test.mjs` (#8010) and `cortex-condor-oppose-eval.test.mjs`
(this round, earlier PR), just with zero coverage instead of tautological coverage: a claimed
production-parity relationship with no verification whatsoever, not even against itself.

### Why this matters

`dteFromExpiryAsOf` recomputes the exact field (`dte`) whose point-in-time-correctness is the
entire reason this loader module exists (the 2026-10-20 bug it fixed: the collector's persisted
`dte` reflects the COLLECTION run's date, not the alert's own date, which silently mis-filtered the
0DTE evidence-gate population). Two real production consumers
(`zerodte-min-dominance-real-cost-ab.mjs`, `zerodte-missed-trades-tracker.mjs`) depend on this
value being correct for every historical session day loaded, including across the EDT/EST
boundary. If `flow-dte.ts`'s `dteFromExpiry`/`todayEt` ever changed its ET-anchoring logic and this
hand-copied mirror weren't updated to match, every consumer would silently resume computing the
wrong `dte` for historical replays — exactly the "wrong but quiet" failure mode this toolkit's other
mirror-drift findings this session describe, with nothing watching for it here at all.

### The fix

Exported `dteFromExpiryAsOf` (previously module-private) and added
`scripts/audit/lib/zerodte-flow-history.test.mjs`, importing the REAL
`src/lib/flow-dte.ts` `dteFromExpiry` directly and sweeping a representative grid of
(expiry, asOf) pairs — including the 20:00–24:00 ET window `flow-dte.ts`'s own header calls out as
the exact class of bug it was built to fix, and both 2026 DST transition boundaries — comparing
every result against the mirror.

Proof the new test actually catches drift (RED, reverted after, never committed): temporarily
introduced a deliberate one-day offset into the mirror's own midnight computation. Result: the new
ORACLE PARITY test failed immediately (1 fail / 1 pass, the unrelated null-input test still
passing). Reverted; re-ran clean: 2/2 pass.

### Evidence

```
# GREEN (current production + current mirror)
# tests 2 / pass 2 / fail 0

# RED (mirror given a deliberate +1-day offset, never committed)
# tests 2 / pass 1 / fail 1
  ORACLE PARITY: dteFromExpiryAsOf agrees with the REAL flow-dte.ts dteFromExpiry across a
  representative sweep -- dte mismatch for expiry=2026-11-15 asOf=2026-11-14T15:00:00Z: ...

# GREEN (reverted)
# tests 2 / pass 2 / fail 0
```

`tsc --noEmit` clean.

### Blast radius

Two files: `scripts/audit/lib/zerodte-flow-history.mjs` (one-line export addition, no behavior
change) and the new `scripts/audit/lib/zerodte-flow-history.test.mjs`. No production code touched.

### Fix rationale

Could have instead replaced the hand-copied mirror with a direct call to the real
`dteFromExpiry(expiryYmd, asOfMs)` (it already accepts the needed `nowMs` parameter, so the
reimplementation is arguably unnecessary) — deliberately left that refactor out of scope here to
keep this a single, low-risk, test-only PR consistent with the rest of this round's fixes, and
because this file's own convention (every helper here is a plain `.mjs` copy to avoid TS
path-aliased imports at the CALL SITE) is a real, disclosed constraint elsewhere in this toolkit;
the test now makes the "mirrors exactly" claim actually true and will catch future drift either
way.
