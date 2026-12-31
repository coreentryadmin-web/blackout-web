## 2026-12-31 — [P3] Night Hawk radar showed every name as HEAVY FLOW — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED |
| **Where** | `src/lib/nighthawk/radar-build.ts` (`withHeat`) |

**Root cause.** The radar reads the latest 80 prints for each name, then ranked names by the dollars in
those prints on a log scale. Every name had 80 prints and a similar total, so heat came out 0.94 to 1.00
for all eight (live, 20:52 UTC): all on the outer ring, all labelled HEAVY FLOW.

**Fix.** Rank by pace: dollars an hour over those prints. A name that printed them in five minutes is
busier than one that took all day. The signal feed also now shows one row per contract with its hits
added up. It was filling with the same SPX put.
