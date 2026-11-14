> **kind:** FINDING

## cortex-condor-oppose-eval.test.mjs claimed oracle parity with compose.ts/gex-walls.ts/cortex-gate.ts but never actually checked it — FIXED

| | |
|---|---|
| **Area** | `scripts/audit/lib/cortex-condor-oppose-eval.test.mjs` (tests `scripts/audit/lib/cortex-condor-oppose-eval.mjs`'s hand-pinned mirror of constants/detail-string logic from `src/lib/nighthawk/cortex/compose.ts`, `src/lib/nighthawk/cortex/sources/gex-walls.ts`, and `src/lib/zerodte/cortex-gate.ts`) |
| **Severity** | P2 — tooling/test-coverage integrity, not a live product bug |
| **Status** | FIXED |

### What's actually wrong

`cortex-condor-oppose-eval.mjs` (used by `cortex-condor-oppose-measure.mjs`, the live A/B tool
behind the `cortex-oppose-magnitude-ab.mjs`/INTENTIONAL-DESIGN item #6 measurement) is a "Pure JS
mirror of the Cortex constants + evidence shapes `cortex-condor-oppose-measure.mjs` classifies
against." Its own module header is unusually explicit about the risk: *"Keep these in lockstep
with the real sources named on each constant/function below — if the real value or detail-string
changes, this mirror goes stale silently (the classification would then match nothing, which is a
wrong-but-quiet failure mode, not a crash)."*

That claim of being kept "in lockstep" was false. Every existing test in
`cortex-condor-oppose-eval.test.mjs` — including one literally titled
`"GEX_WALLS_OPPOSE_PRESENCE_MIN_WEIGHT stays in lockstep with cortex-gate.ts:98 (value-pin)"` —
only ever imported and asserted against the mirror's OWN exported constants, compared against a
second hardcoded value written directly into the test (`assert.equal(GEX_WALLS_OPPOSE_PRESENCE_MIN_WEIGHT,
0.2)`). None of them ever imported the real `src/lib/nighthawk/cortex/compose.ts`
(`CONVICTION_A_MIN_SCORE`/`CONVICTION_B_MIN_SCORE`), `src/lib/nighthawk/cortex/sources/gex-walls.ts`
(`REGIME_STYLE_OPPOSE_WEIGHT`, and the real detail-string `isRegimeStyleOppose`'s hardcoded
`REGIME_OPPOSE_DETAIL_MARK` is supposed to match), or `src/lib/zerodte/cortex-gate.ts`
(`THIN_EVIDENCE_MIN_SOURCES`/`THIN_EVIDENCE_SCORE_FLOOR`/`GEX_WALLS_OPPOSE_PRESENCE_MIN_WEIGHT`).
This is the same bug class as `swing-persistence-eval.test.mjs` (fixed earlier this session,
PR #8010): a test suite that is internally self-consistent but never checks the thing its own
header says it checks.

### Why this matters

`cortex-condor-oppose-measure.mjs` exists specifically to measure whether a live `gex-walls`
regime-style oppose on a committed condor row is material enough to act on
(`docs/audit/INTENTIONAL-DESIGN.md` item #6) — its entire value depends on
`isRegimeStyleOppose`/`convictionBandFor`/the thin-evidence constants staying byte-identical to
what production actually enforces. If any of these six real-source values is ever re-tuned (a
threshold adjustment, a wording change to the regime-oppose detail string) and the mirror isn't
updated by hand in the same PR, this tool would silently start measuring against a stale rule —
exactly the "wrong but quiet" failure mode its own header names — with zero test failure to flag
it, because no test ever looked at the real value.

### Proof the existing tests would NOT catch a real drift (RED, reverted after)

Temporarily changed ONLY the real `src/lib/zerodte/cortex-gate.ts`'s `GEX_WALLS_OPPOSE_PRESENCE_MIN_WEIGHT`
from `0.2` to `0.35` (never committed; reverted immediately after). Result: **all 9 pre-existing
tests in `cortex-condor-oppose-eval.test.mjs` stayed GREEN**, including the one specifically named
"stays in lockstep with cortex-gate.ts:98" — because it was comparing the mirror's own constant
against a second hardcoded `0.2` written into the test itself, never against the real file.

### The fix

Added five new "ORACLE PARITY" tests that import the REAL production exports directly
(`compose.ts`'s `CONVICTION_A_MIN_SCORE`/`CONVICTION_B_MIN_SCORE`, `gex-walls.ts`'s
`REGIME_STYLE_OPPOSE_WEIGHT` and `deriveGexWallsEvidence`, `cortex-gate.ts`'s
`THIN_EVIDENCE_MIN_SOURCES`/`THIN_EVIDENCE_SCORE_FLOOR`/`GEX_WALLS_OPPOSE_PRESENCE_MIN_WEIGHT`) and
compare them against the mirror's own exported values — the same genre of proof
`swing-persistence-eval.test.mjs`'s new test and `banger-quote-tick-replay-eval.test.mjs` already
established. The sharpest addition calls the REAL `deriveGexWallsEvidence` with a minimal
`CortexInputs` fixture (long-gamma posture, walls present but outside the block/support radii) and
asserts the mirror's `isRegimeStyleOppose` actually recognizes the item it emits — proving the
hardcoded `REGIME_OPPOSE_DETAIL_MARK` substring still matches the real, live detail-string
template, not just a remembered copy of it.

Re-ran the RED repro (same `cortex-gate.ts` edit) with the new tests present: the pre-existing
"lockstep" test stayed green exactly as before, and the new `ORACLE PARITY: THIN_EVIDENCE_MIN_SOURCES
/ ... / GEX_WALLS_OPPOSE_PRESENCE_MIN_WEIGHT match cortex-gate.ts's real exported constants` test
failed immediately and correctly (`expected: 0.35, actual: 0.2`). Reverted `cortex-gate.ts` and
re-ran: 13/13 pass.

### Evidence

```
# RED — cortex-gate.ts's real GEX_WALLS_OPPOSE_PRESENCE_MIN_WEIGHT changed 0.2 -> 0.35, mirror untouched
# tests 13
# pass 12
# fail 1
not ok — ORACLE PARITY: THIN_EVIDENCE_MIN_SOURCES / THIN_EVIDENCE_SCORE_FLOOR / GEX_WALLS_OPPOSE_PRESENCE_MIN_WEIGHT match cortex-gate.ts's real exported constants
  expected: 0.35
  actual: 0.2

# GREEN — after reverting cortex-gate.ts
# tests 13
# pass 13
# fail 0
```

`tsc --noEmit` clean. No production code touched — test-only fix.

### Blast radius

Single file (`scripts/audit/lib/cortex-condor-oppose-eval.test.mjs`) — five new tests added,
nothing removed or weakened. No production code touched (the temporary `cortex-gate.ts` edit used
to prove the gap was reverted before commit and never pushed). This is the same bug shape as
`swing-persistence-eval.test.mjs` (PR #8010) — checked the rest of this session's grep sweep for
the same "mirror/COPY of/kept in lockstep" claim pattern; most other hits either (a) are pure
generic math taking real data as a parameter rather than reimplementing a production function
(e.g. `swing-cadence-gap-eval.mjs`, `swing-regime-gate-recall-eval.mjs`), (b) are harness scripts
that already import the real production function directly (confirmed via grep for the actual
`import()` call sites), or (c) explicitly disclose they are NOT byte-for-byte parity
(`swing-loss-taxonomy-segment-eval.mjs`'s classifier says so in its own header) rather than
falsely claiming it — this file was the one genuine instance of the false-claim pattern found this
round.

### Fix rationale

Could have instead softened or removed the "stays in lockstep" header claim, but that would leave
the real risk (silent mirror drift making a live measurement tool wrong-but-quiet) unaddressed —
the whole point of this audit tool is to measure a real hypothesis against the CURRENT live rule.
Adding the oracle-parity imports makes the existing claim actually true, matching the discipline
`swing-persistence-eval.test.mjs` and `banger-quote-tick-replay-eval.test.mjs` already established
for their own mirrored copies.
