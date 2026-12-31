# Live GEX heatmap froze the market-worker for up to 20 seconds — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P1, latency |

**What was wrong.** `yearsToExpiry` built a new `Intl.DateTimeFormat` (twice) to find New York's UTC offset, and `gexLadderAtSpot` called it once per contract per time column. Built on the main thread, one chain blocked everything else.

**Evidence.** The freeze recorder logged three stalls in the first 30 minutes of 2026-12-31 (20 s, 10 s, 8 s), all with the same stack: `getLiveGexHeatmap` → `reconstructGexHeatmapGrid` → `gexLadderAtSpot` → offset lookup. CPU went from 0.35 to 1.0 core at 9:30 and stayed there. In the same window the worker lost its UW and stocks socket leads and Unusual Whales calls timed out in the queue.

**Fix.** The offset is remembered per date, and each ladder works out the time to expiry once per expiry. 2,100 contracts by 78 columns: 26,200 ms before, 38 ms after, same grid.
