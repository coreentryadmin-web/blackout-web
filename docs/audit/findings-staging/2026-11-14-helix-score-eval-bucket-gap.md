> **kind:** FINDING

# `helix-score-eval.mjs`'s `bucketForScore` silently drops real scores landing in a sentinel gap between buckets

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (audit-tooling correctness — a measurement-instrument defect, not a member-facing defect) |

## Root cause

`scripts/audit/lib/helix-score-eval.mjs`'s `SCORE_BUCKETS` uses hand-picked sentinel `max` values
to isolate the HELIX conviction score's premium-saturation point at exactly 60:

```js
export const SCORE_BUCKETS = [
  { label: "0-19", min: 0, max: 19.999 },
  { label: "20-39", min: 20, max: 39.999 },
  { label: "40-59", min: 40, max: 59.999 },
  { label: "60 (saturated)", min: 60, max: 60.0001 },
  { label: "61-84", min: 60.0002, max: 84.999 },
  { label: "85-100", min: 85, max: 100 },
];

export function bucketForScore(score) {
  ...
  return SCORE_BUCKETS.find((b) => score >= b.min && score <= b.max)?.label ?? null;
}
```

The old `score >= b.min && score <= b.max` test leaves a real gap between every bucket's own
`max` and the next bucket's `min` — most visibly `(59.999, 60)`, but the same shape exists at
`(19.999, 20)`, `(39.999, 40)`, and `(60.0001, 60.0002)`.

`score` is HELIX's own conviction score (`min(60, premium/$1M × 60) + sweep(25) + 0dte(15)`, per
this module's own header), computed from a real dollar premium — a continuous real number, not a
hand-picked round value. A real print with, say, $999,990 of premium and no sweep/0DTE bonus
scores `min(60, 999_990 / 1_000_000 * 60) = 59.9994` — a genuinely achievable value that falls
strictly inside the `(59.999, 60)` gap. Before this fix, `bucketForScore(59.9994)` returned `null`,
and `summarizeByBucket` (which skips any row where `bucketForScore` returns null) silently dropped
that row from the histogram entirely — not counted in any bucket's `n`, not counted as excluded,
just gone.

This is exactly the "absence-as-measurement" failure this same module's own comment, one line
above the bug, explicitly calls out and guards against for a *different* input shape (`Number(null)
=== 0`) — the identical failure mode slipped back in one line later for a different reason (a
boundary gap rather than a type-coercion trap).

## Fix

Rewrote `bucketForScore` to match each bucket half-open against the **next** bucket's own `min`
(not its own `max`), so the buckets are gapless by construction regardless of the specific
sentinel values chosen — only the final bucket (`85-100`) stays closed/inclusive:

```js
for (let i = 0; i < SCORE_BUCKETS.length; i++) {
  const b = SCORE_BUCKETS[i];
  const next = SCORE_BUCKETS[i + 1];
  if (score < b.min) continue;
  if (next ? score < next.min : score <= b.max) return b.label;
}
return null;
```

`SCORE_BUCKETS`'s own values are unchanged (no other code reads `.max` on intermediate buckets),
so this is a pure algorithm fix with the same public labels and the same reachable-unscoreable
(`null`, `NaN`, non-number, out-of-range) behavior as before.

## Evidence (RED → GREEN)

New regression test in `scripts/audit/lib/helix-score-eval.test.mjs`:
`"a score landing in the gap between two bucket sentinels is still bucketed, never silently null"` —
asserts `bucketForScore(59.9994) === "40-59"` (and the analogous cases at the `20`/`40` boundaries
and the saturated-bucket's own internal slack).

- RED (pre-fix, `git show origin/main:scripts/audit/lib/helix-score-eval.mjs`):
  `bucketForScore(59.9994)` returns `null`, not `"40-59"` — test fails.
- GREEN (post-fix): test passes; full file 20/20 pass (was 19/20 pre-fix — no other regressions).

Ran via `npx tsx --experimental-test-module-mocks --test
scripts/audit/lib/helix-score-eval.test.mjs` on Node 20. `node --check` on both the module and its
test file: clean (plain `.mjs`, no `tsc` applicable).

## Blast radius

One function (`bucketForScore`), used internally by `summarizeByBucket`/`scoreSeparation` in the
same module. Three callers import from this module:

- `scripts/audit/helix-score-signal.mjs` — imports `summarizeByBucket`/`scoreSeparation` (and
  therefore `bucketForScore` transitively). This is the live script behind the documented
  2026-08-23 run in `CLAUDE.md`'s audit-toolkit section (748 prints graded, `SPREAD WITHOUT
  ORDER`); a future re-run of this script will now include any rows that previously fell silently
  into the sentinel gaps, very slightly increasing per-bucket `n` and making the measurement
  marginally more complete. The gap is narrow (~$16.67 of premium per boundary out of a $0–∞
  range), so the practical effect on any one run's totals is small, but it was a real, reachable
  undercount, not a theoretical one.
- `scripts/audit/zerodte-confluence-floor-outcome-backtest.mjs` and
  `scripts/audit/zerodte-score-floor-outcome-backtest.mjs` — both import only
  `partitionGradeable`/`ungradedTickers` from this module, neither of which calls
  `bucketForScore`. **Unaffected by this fix.**

Not touched: `SCORE_BUCKETS`'s own values, `scoreSeparation`'s Spearman/verdict logic, any other
exported function in this module.

## Files

- `scripts/audit/lib/helix-score-eval.mjs` — `bucketForScore`, rewritten to be gapless
- `scripts/audit/lib/helix-score-eval.test.mjs` — one new regression test
- `docs/audit/findings-staging/2026-11-14-helix-score-eval-bucket-gap.md` — this file
