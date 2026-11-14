> **kind:** FINDING

## `score-floor-backtest-eval.mjs`'s `bucketForScore` had the same real-valued sentinel-gap bug just fixed in its sibling `helix-score-eval.mjs` — FIXED

| | |
|---|---|
| **Status** | FIXED |
| **Area** | `scripts/audit/lib/score-floor-backtest-eval.mjs` — pure bucketing helper backing `scripts/audit/zerodte-score-floor-outcome-backtest.mjs` (the 0DTE `score_floor`/G-17 outcome backtest, `docs/audit/0DTE-RESEARCH.md` E6) |
| **Severity** | P3 (audit-tooling correctness — silently undercounts the backtest's histogram, no production/trading code touched) |
| **Found by** | Round 578, continuing the `scripts/audit/lib/*-eval.mjs` bug-hunt sweep (rounds 574/576/577) |

## Root cause

`SCORE_BUCKETS` defines six adjacent bands using hand-picked sentinel `max` values
(`39.999`/`54.999`/`64.999`/`69.999`/`74.999`/`84.999`) immediately followed by the next band's
`min` (`40`/`55`/`65`/`70`/`75`/`85`). `bucketForScore` matched a score against
`score >= b.min && score <= b.max` per band, which leaves a genuine, real-numbered gap between
each band's own `max` and the next band's own `min` — e.g. `(64.999, 65)`.

`score` is a continuous real number produced by the live board.ts score formula, not a hand-picked
round value, so a real setup whose score lands inside one of these ~0.001-wide gaps (e.g.
`64.9995`) fell through **every** band's test and `bucketForScore` returned `null` — silently
dropped from `summarizeByBucket`'s histogram, which is exactly the "absence read as nonexistence"
failure mode this same toolkit's `scoreSeparation`/`helix-score-eval.mjs` guards against
elsewhere, just reached via a different input shape here.

This is the identical bug class already found and fixed in the sibling
`scripts/audit/lib/helix-score-eval.mjs`'s own `bucketForScore` (round 576,
`fix/round576-helix-score-bucket-gap`, "close sentinel gaps in helix-score-eval's
bucketForScore") — a second, independent copy of the same hand-rolled bucket-matching pattern in
a different file, carrying the same defect. Confirmed live before fixing:

```
$ node -e 'import("./scripts/audit/lib/score-floor-backtest-eval.mjs").then(m => {
  console.log(m.bucketForScore(64.9995)); // -> null, pre-fix
});'
```

## Blast radius

`bucketForScore` is the sole bucketing entry point `summarizeByBucket` calls — every downstream
consumer of this backtest's histogram (`crossFloorComparison`, `g17BandSeparation`, and the live
`zerodte-score-floor-outcome-backtest.mjs` harness's printed table) silently lost any graded row
whose score happened to land in one of the six gaps, understating `n` for the adjacent real bands
without any error or warning. Checked the sibling `confluence-floor-backtest-eval.mjs`, which
re-exports `gradeDirection` from this file but defines its own, separate `bucketForConfirmations`
over a small set of **discrete integer** values (`Math.trunc(confirmations) === c.value`) — not
subject to this real-valued gap pattern, so it needed no change. Repo-wide grep for the same
`score >= b.min && score <= b.max` shape found no other `.mjs` source file carrying it besides
this one and the already-fixed `helix-score-eval.mjs`.

## Fix

Mirrors round 576's fix exactly: match each score half-open against the **next** bucket's own
`min` instead of this bucket's own `max`, so the bands are gapless by construction regardless of
the specific sentinel values chosen; only the final bucket (`85-100`) stays closed/inclusive.

## Evidence

- RED proof: restored the pre-fix `bucketForScore` (`git show origin/main:...`) and confirmed the
  new test (`bucketForScore(64.9995)` etc.) failed with `null` for all six gap values.
- GREEN: same test passes after the fix; full `score-floor-backtest-eval.test.mjs` 14/14,
  `confluence-floor-backtest-eval.test.mjs` + `helix-score-eval.test.mjs` run alongside it, 41/41
  combined, Node 20 with `--experimental-test-module-mocks`.
- No `.ts` files touched — `tsc --noEmit` not applicable to this change.
