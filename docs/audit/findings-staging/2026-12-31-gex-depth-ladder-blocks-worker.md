# Depth ladder filtered the whole chain again at every price level — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P1, latency |

**What was wrong.** `buildGexDepthLadder` filtered its contracts once, then handed them to `dealerDeltaShares` and `netDollarGammaAt`, which filtered and copied them all again (two date parses each) for each of about a hundred evaluations. Each band's gamma was also worked out twice.

**Evidence.** Freeze recorder, 2026-12-31 10:43 ET: main thread blocked 8 s inside this filter.

**Fix.** The ladder filters once and reprices that list; time to expiry is worked out once per expiry. 12,000 contracts: 2,054 ms before, 466 ms after, byte-identical ladder.
