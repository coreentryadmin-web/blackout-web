> **kind:** FINDING

| Field | Value |
| --- | --- |
| **Title** | verify RED: shortInterestCoaching test used stale fixed as_of |
| **Status** | FIXED |

## What broke

CI run **43635567985** on `main` @ `315d51004`: `shortInterestCoaching: renders for a fresh DTC read` failed — `fundamentalsAncient("2026-09-15")` now true in Nov 2026, line was null.

## Fix

Use rolling `as_of` + `readMs` in the test (same pattern as the ctx.readMs test below it).

## Verify

`npx tsx --test src/lib/swing/play-brief-narrative-coaching.test.ts` in CI.