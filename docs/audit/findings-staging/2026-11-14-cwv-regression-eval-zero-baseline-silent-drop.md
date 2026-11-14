> **kind:** FINDING

# `cwv-regression-eval.mjs`'s `compare()` silently drops every regression away from a perfect (zero) baseline metric

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (audit-tooling correctness — a measurement-instrument defect, not a member-facing defect) |

## Root cause

`scripts/audit/lib/cwv-regression-eval.mjs`'s `compare()` detects a Core Web Vitals regression on
each timing metric (`lcpMs`/`clsScore`/`tbtMs`/`fcpMs`/`speedIndexMs`) via a relative-% formula:

```js
for (const [metric, val] of Object.entries(current.metrics)) {
  const base = baselinePage.metrics?.[metric];
  if (base == null || val == null || base === 0) continue;
  const pctChange = (val - base) / base;
  if (pctChange > METRIC_TOLERANCE_PCT) { regressions.push(...); }
}
```

`base === 0` was added to avoid a division-by-zero crash, but it unconditionally `continue`s past
the metric instead of handling the zero case — which silently drops the metric from consideration
no matter how badly it has regressed. A literal `0` baseline is not a hypothetical edge case for
two of these five metrics: `clsScore` (Cumulative Layout Shift) and `tbtMs` (Total Blocking Time)
can both legitimately measure a true, exact `0` on a genuinely good page (a perfectly static page
with zero measured layout shift, or an extremely fast page with zero main-thread blocking) — and
`0` is literally this same file's own default test-fixture value for both (`cwv-regression-eval.
test.mjs`'s `fakePsi()` helper hard-codes `cumulative-layout-shift: { numericValue: 0 }` and
`total-blocking-time: { numericValue: 50 }`, the latter also easily reaching `0` on a fast page).

Confirmed with a direct probe against the real function: a baseline of `clsScore: 0, tbtMs: 0`
regressing to a badly broken `clsScore: 0.35, tbtMs: 900` (CLS 0.35 is well past Google's own
"poor" 0.25 threshold; TBT 900ms is a severe main-thread-blocking regression) returns **zero
regressions** — `compare(baseline, current)` → `[]`.

## Fix

Split the `base === 0` case out instead of skipping it: any nonzero `val` against a true-zero
baseline is an unambiguous regression (no division needed, since there is no meaningful "percent
increase from zero" to compute, but the direction is unambiguous), so it is flagged directly.

```js
if (base === 0) {
  if (val > 0) {
    regressions.push(`${metric} regressed ${base} -> ${val} (from a perfect baseline of 0)`);
  }
  continue;
}
```

A zero baseline that stayed at zero (`val === 0`) still correctly reports no regression.

## Evidence (RED → GREEN)

Probed the live function directly (not just the test suite) against both the pre-fix source
(`git show origin/main:scripts/audit/lib/cwv-regression-eval.mjs`, saved to a scratch file — never
`git stash`, which is shared across concurrent worktrees in this sandbox) and the fixed source:

- RED (pre-fix): `compare({metrics:{clsScore:0,tbtMs:0}}, {metrics:{clsScore:0.35,tbtMs:900}})` →
  `[]` — zero regressions reported despite a severe CLS/TBT blowout.
- GREEN (post-fix): same call → `["clsScore regressed 0 -> 0.35 (from a perfect baseline of 0)",
  "tbtMs regressed 0 -> 900 (from a perfect baseline of 0)"]`.

Added two regression tests to `scripts/audit/lib/cwv-regression-eval.test.mjs`:
1. `"compare flags a regression away from a perfect (zero) baseline instead of silently skipping
   it"` — asserts both the `clsScore` and `tbtMs` regressions above are flagged.
2. `"compare does not flag a zero baseline that stayed at zero"` — guards against a trivial
   always-flag regression in the fix itself.

Ran `npx tsx --experimental-test-module-mocks --test scripts/audit/lib/cwv-regression-eval.test.mjs`
on Node 20: 8/8 pass (was 6/6 pre-fix, no regressions in the existing 6). `npx tsc --noEmit`: clean
(this file and its test are plain `.mjs`, untyped, but nothing else in the repo was touched).

## Blast radius

One function (`compare()`), one caller: `scripts/audit/seo-cwv-monitor.mjs` (the live Core Web
Vitals regression monitor — audit tooling, not product SEO decision logic). `extractMetrics()` and
the category-score half of `compare()` (the `CATEGORY_TOLERANCE` loop) are untouched — this bug was
specific to the metric-timing loop's zero-baseline short-circuit. Every other metric (`lcpMs`,
`fcpMs`, `speedIndexMs`) is realistically always nonzero in practice (page-load timings don't hit a
literal `0ms`), so in practice this gap mattered for `clsScore`/`tbtMs` specifically, though the fix
is general to any metric that can legitimately baseline at exactly zero.

## Files

- `scripts/audit/lib/cwv-regression-eval.mjs` — `compare()`, zero-baseline case split out and handled
- `scripts/audit/lib/cwv-regression-eval.test.mjs` — two new regression tests
- `docs/audit/findings-staging/2026-11-14-cwv-regression-eval-zero-baseline-silent-drop.md` — this file
