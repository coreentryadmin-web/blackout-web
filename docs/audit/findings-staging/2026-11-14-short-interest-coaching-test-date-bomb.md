> **kind:** FINDING

| Field | Value |
| --- | --- |
| **Title** | verify RED: shortInterestCoaching test date bomb (CI 43635567985) |
| **Status** | FIXED |

## Root cause

`as_of: "2026-09-15"` crossed `FUNDAMENTALS_ANCIENT_CEILING_MS` (~60d) by Nov 2026; `shortInterestCoaching` returned null and `assert.match` failed.

## Fix

Use rolling `readMs` + 5-day-old `as_of`, matching the sibling ctx.readMs freshness test.