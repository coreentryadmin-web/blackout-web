> **kind:** FINDING

## shortInterestCoaching fresh-DTC test drifted past 60-day ceiling — FIXED

| **Status** | Fixed |
| --- | --- |

**Symptom:** `verify` on `main` @ `315d5100` failed `shortInterestCoaching: renders for a fresh DTC read` — `assert.match` on `null`.

**Root cause:** Test used `as_of: "2026-09-15"` without `ctx.readMs`; wall clock Nov 14, 2026 crossed `FUNDAMENTALS_ANCIENT_CEILING_MS`.

**Fix:** Pin `readMs` one day after `as_of` (same pattern as sibling `ctx.readMs` test).