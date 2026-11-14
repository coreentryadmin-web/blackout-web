> **kind:** FINDING

# `flow-anomaly-scope.ts` (the HELIX flow-anomaly shadow-recompute) hardcodes the one-sided-book sentinel instead of importing it — a latent false-positive landmine in the correctness tooling itself

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (correctness-of-the-auditor — a maintenance hazard that would produce a false `flag` on the data-correctness cron the next time an unrelated constant is retuned, not an active flag today) |

## Root cause

`src/lib/correctness/flow-anomaly-scope.ts` is the shadow-recompute sibling of `gex-odte-scope.ts`
for the HELIX flow-ANOMALY detector (`flow-anomaly-detection.ts`, task #132): a from-scratch
re-implementation of `detectFlowAnomalies`'s classification loop, used by `flows-verifier.ts` to
independently confirm the real detector's output. Its own header comment states the design
discipline explicitly:

> "It DOES import the four exported THRESHOLD CONSTANTS from flow-anomaly-detection.ts... Duplicating
> the numbers instead of importing them would make a DELIBERATE threshold change... look like a bug
> here until this file was separately edited — a maintenance hazard, not an independence gain."

The file imported `LARGE_PRINT_THRESHOLD`, `LARGE_PRINT_NEAR_MISS_FLOOR`, `SKEW_RATIO_THRESHOLD`,
`SKEW_RATIO_NEAR_MISS_FLOOR`, and `SKEW_MIN_TOTAL_PREMIUM` from the real module — but the real
detector has a FIFTH exported constant this file never imported: `ONE_SIDED_RATIO` (= 99), the
sentinel `detectFlowAnomalies` substitutes for an undefined call/put ratio when the opposite side
of a ticker's flow book has zero premium (division by zero is otherwise undefined). Instead of
importing it, `classifyFlowAnomalies` had the bare literal `99` hardcoded in two places:

```ts
const callRatio = putPrem > 0 ? callPrem / putPrem : callPrem > 0 ? 99 : 0;
const putRatio = callPrem > 0 ? putPrem / callPrem : putPrem > 0 ? 99 : 0;
```

Because `ONE_SIDED_RATIO` happens to equal `99` today, this was completely silent — exactly the
same shape of bug the file's own comment warns about for the other four constants, just one the
original author missed when writing the warning. If `ONE_SIDED_RATIO` is ever retuned (a
perfectly reasonable, independent change — e.g. lowering it so a one-sided print renders a less
extreme-looking ratio, per the detector's own `skewDetail()` comment about not misrepresenting the
sentinel as a measurement), this shadow recompute would silently fall out of step with the real
detector on every one-sided-book ticker. `flows-verifier.ts`'s cross-tool diff
(`diffClassifiedLists`/`classificationDiffIsClean`, feeding `describeClassificationDiff`) would
then report a `valueMismatch` and FLAG the data-correctness cron — a false positive entirely
manufactured by this auditor file's own drift, not a real regression in `detectFlowAnomalies`.
Per the task brief for this round: a false positive in audit tooling wastes a future cycle chasing
a phantom "bug" that is actually healthy production behavior.

## Fix

Import `ONE_SIDED_RATIO` alongside its four threshold siblings and use it in place of both
hardcoded `99` literals:

```ts
import {
  LARGE_PRINT_THRESHOLD,
  LARGE_PRINT_NEAR_MISS_FLOOR,
  SKEW_RATIO_THRESHOLD,
  SKEW_RATIO_NEAR_MISS_FLOOR,
  SKEW_MIN_TOTAL_PREMIUM,
  ONE_SIDED_RATIO,
} from "@/app/api/cron/market-regime-detector/flow-anomaly-detection";
...
const callRatio = putPrem > 0 ? callPrem / putPrem : callPrem > 0 ? ONE_SIDED_RATIO : 0;
const putRatio = callPrem > 0 ? putPrem / callPrem : putPrem > 0 ? ONE_SIDED_RATIO : 0;
```

No behavior changes today (99 === 99); the fix only removes the drift risk for the next time the
real constant changes, matching the documented import-not-duplicate discipline the file already
applies to the other four constants.

## Evidence (RED → GREEN)

New test file `src/lib/correctness/flow-anomaly-scope-sentinel.test.ts` (isolated from the existing
`flow-anomaly-scope.test.ts`, which statically imports the module under test and so can't retroactively
apply a `mock.module()` call). It mocks `flow-anomaly-detection.ts`'s named exports — the real values
for the four untouched thresholds, and a deliberately different `ONE_SIDED_RATIO: 42` — then
dynamically imports `flow-anomaly-scope.ts` *after* the mock is registered (per
`--experimental-test-module-mocks`, relative specifier, same convention as
`flow-gex-enrichment.test.ts`/`relative-volume-source.test.ts`) and feeds `classifyFlowAnomalies` a
single one-sided call print ($600k, no puts).

- **RED** (pre-fix source, restored via `git show origin/main:<path>` and tested in isolation, never
  `git stash`): `anomalies[0].metric_value` is `99` regardless of the mock →
  `AssertionError: 99 !== 42`.
- **GREEN** (post-fix): `anomalies[0].metric_value` is `42`, tracking the mocked constant.

Ran on Node 20 (`/opt/node20/bin`) via
`npx tsx --experimental-test-module-mocks --test <file>`:
- New test alone: 1/1 pass post-fix (0/1 pre-fix).
- Full `src/lib/correctness/*.test.ts` suite: **109/109 pass**, no regressions.
- `npx tsc --noEmit`: clean.

## Blast radius

One file, two expressions. `classifyFlowAnomalies` is used by `flows-verifier.ts`'s flow-anomaly
shadow-recompute check and by this file's own test suite; no other consumer. This is meta-level
audit tooling (`src/lib/correctness/**`, explicitly in-scope per this round's carve-out) that
checks the HELIX flow-anomaly detector — the detector itself (`flow-anomaly-detection.ts`) and its
`ONE_SIDED_RATIO`/threshold constants are untouched; this fix only changes what the *verifier*
reads, not what production serves.

## Files

- `src/lib/correctness/flow-anomaly-scope.ts` — import + two expressions
- `src/lib/correctness/flow-anomaly-scope-sentinel.test.ts` — new regression test (new file)
- `docs/audit/findings-staging/2026-11-14-correctness-flow-anomaly-sentinel-hardcoded.md` — this file
