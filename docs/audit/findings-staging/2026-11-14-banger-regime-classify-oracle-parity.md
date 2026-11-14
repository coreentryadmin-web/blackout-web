> **kind:** FINDING

# `banger-regime-classify.mjs` hand-copied production's `MIN_BARS_FOR_STACK`/`EMA_SLOPE_WINDOW` with no drift protection

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (audit-tooling correctness — a silent-drift risk in a reconstruction, not a production defect) |

## Root cause

`scripts/audit/lib/banger-regime-classify.mjs` is an explicitly-disclosed "COPY, not an import" of
`src/lib/swing/swing-ingest.ts`'s SPY EMA-trend-stack shape (`emaStackFromCloses`), reused by the
Banger adversarial real-bar validation for methodological consistency without pulling in
swing-only production dependencies. That design choice is sound and already documented in the
module's own header comment — but the two constants driving the reconstruction were a silent,
un-verified hand copy:

```js
const MIN_BARS_FOR_STACK = 55; // 50-EMA + a slope window, same threshold production uses.
const EMA_SLOPE_WINDOW = 5;
```

The inline comment explicitly *claims* equality with production ("same threshold production
uses"), but nothing checked it — `banger-regime-classify.test.mjs` tested the copy's own internal
logic in isolation and never imported or compared against the real `swing-ingest.ts` function.
Both constants are module-private in `swing-ingest.ts` (not exported), so a direct
constant-equality import isn't even possible — the only way to pin them is a BEHAVIORAL
comparison across real inputs. If either constant in `swing-ingest.ts` ever changed, this copy
would silently stop matching production's regime classification and nothing in this repo would
notice — the same "a mirror/parity claim with no actual verification" bug class already found and
fixed twice this session in `swing-persistence-eval.test.mjs` (PR #8010) and
`cortex-condor-oppose-eval.test.mjs` (PR #8011), surfaced here by widening the search from the
literal "mirror"/"lockstep"/"parity" keyword grep to a hand-copied-constant-with-production-
citation grep.

Confirmed live (both constants correct TODAY, confirming this is a drift-protection gap, not a
currently-wrong value): a direct comparison of the real `emaStackFromCloses`
(`swing-ingest.ts`) against the copy's own `emaStackFromCloses` across closes arrays of 50, 54,
55, 56, 60 and 100 bars produced byte-identical output at every length.

## Fix

Added three ORACLE-PARITY tests to `banger-regime-classify.test.mjs` that import the REAL
`emaStackFromCloses` live from `swing-ingest.ts` (never reimplemented) and assert the copy agrees
byte-for-byte: one bar below `MIN_BARS_FOR_STACK` (both absent), exactly at the boundary (the
constant's own edge), and across several longer non-monotonic series (pins `EMA_SLOPE_WINDOW`
too, since a monotonic fixture can't distinguish a slope-window drift). The module header now
carries a FINDINGS note explaining why this is a behavioral comparison rather than a constant
import. No change to the copy's actual values — both were already correct; this only adds the
missing verification.

## Evidence (RED → GREEN)

- RED: temporarily set the copy's `MIN_BARS_FOR_STACK` to `50` (a 5-bar drift) — the new
  "exactly MIN_BARS_FOR_STACK bars" boundary test failed immediately:
  `AssertionError: Expected values to be strictly deep-equal` (`{}` expected, got a populated
  stack, since at 54 real closes the real function still returns `{}` under the true threshold
  of 55 while the drifted copy already returns a populated stack at 50).
- GREEN: reverted to `55`, all 12 tests in the file pass (9 pre-existing + 3 new).

Ran on Node 20 (`npx tsx --experimental-test-module-mocks --test
scripts/audit/lib/banger-regime-classify.test.mjs`): 12/12 pass. `npx tsc --noEmit` clean — no
`src/` production files touched.

## Blast radius

`banger-regime-classify.mjs`'s `emaStackFromCloses`/`classifyRegimeLabel`/`buildRegimeByDateMap`
are consumed by `banger-quote-tick-adversarial-validation.mjs` and
`banger-exit-adversarial-real-bar-validation.mjs` (grepped) — both benefit from the new drift
protection without any change to their own code.
