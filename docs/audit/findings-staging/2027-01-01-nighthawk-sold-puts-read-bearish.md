> **kind:** `FINDING`

## Night Hawk called every put bearish and every call bullish — FIXED

| Field | Value |
| --- | --- |
| **Severity** | P1 |
| **Status** | FIXED |

**Broken:** the radar, signals, chart flags and "% bullish" read `flow_alerts.direction`, which is only the option type: call = bullish, put = bearish. A put that was SOLD is a bullish trade and showed as bearish; a call that was sold showed as bullish. HELIX already had the right rule (`flowDirection`: option type and who was the aggressor). This page did not use it.

**Fix:** `leanOf` in `radar-build.ts` goes through `flowDirection`. Trades filled in the middle have no clear side: they count as money, never as bullish or bearish, and the page says "No clear side".

**Also fixed:** the page showed 8 names while the tape held 216 on 2026-12-31 (about 4,700 big trades). MU had $118M that day and appeared nowhere. The new scan covers all of them.

**Not changed:** play scoring and gates. They have their own direction logic.

**Tests:** `radar-build.test.ts` ("a sold put is bullish"), `scan-build.test.ts`.
