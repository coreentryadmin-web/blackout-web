> **kind:** FINDING

## verify RED — shortInterestCoaching fresh DTC test used frozen as_of — FIXED

| **Status** | FIXED |
| --- | --- |

**Symptom:** CI `verify` on main `315d510` — `shortInterestCoaching: renders for a fresh DTC read` failed (`assert.match` on `null`) because `as_of: "2026-09-15"` crossed `fundamentalsAncient` vs wall-clock `Date.now()` in Nov 2026.

**Fix:** Use rolling `readMs` + 2-day-old `as_of` in the test (same pattern as the adjacent ctx.readMs threading test).