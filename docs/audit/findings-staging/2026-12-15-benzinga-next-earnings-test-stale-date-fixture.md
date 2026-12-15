> **kind:** FINDING

| Field | Value |
| --- | --- |
| **Title** | `loadNextEarningsFromBenzinga` test used a hardcoded calendar date that silently goes stale |
| **Status** | FIXED |
| **Severity** | P3 (tooling — test-only, no production code touched; false-red CI, not a product defect) |

## What broke

`src/lib/meridian/meridian-benzinga-earnings.test.ts`'s `"loadNextEarningsFromBenzinga: a real
future row still parses correctly (no regression)"` hardcoded its fixture's earnings `date` as the
literal string `"2026-12-10"`, standing in for "a future earnings date." `loadNextEarningsFromBenzinga`
compares that date against the real (not mocked) wall clock via `todayEtYmd()` and only returns rows
that are still in the future. Once the real calendar passed 2026-12-10 (observed failing live on
2026-12-15, in CI for PR #8068, a completely unrelated docs-only change), the fixture date read as
past-due, the loader correctly filtered it out, and the assertion failed with `actual: undefined` vs
`expected: '2026-12-10'` — a false regression caused entirely by the fixture's age, not by any code
change.

## Fix

Computed the fixture date relative to `Date.now()` (`+60` days) instead of hardcoding a literal
string, so the test stays green regardless of when it runs; the assertion now checks against that
same computed `futureDate` rather than a second hardcoded literal.

## Verify

`npx tsx --experimental-test-module-mocks --test src/lib/meridian/meridian-benzinga-earnings.test.ts`
— 10/10 pass. `npx tsc --noEmit` — clean.
