> **kind:** `FINDING`

## Night Hawk treated market holidays as trading days — FIXED

| Field | Value |
| --- | --- |
| **Severity** | P2 |
| **Status** | FIXED |

**Broken:** `lastSessionDate` skipped weekends but not holidays, so from 9:30 ET on a weekday holiday (next: Fri 2027-01-01) the radar asked for bars of a day with no trading. Every chart and small line would be empty. The page clock had the same gap and would read "Scanning live".

**Fix:** `lastSessionDate` uses `isTradingDayEt`. The clock moved to `market-clock.ts`, which knows holidays and early closes and counts down to the next bell.

**Also fixed:** the "biggest trades" on the chart came from only the newest 80 prints of each name, so they bunched up at the close. They now come from the session's largest prints.

**Tests:** `market-clock.test.ts`, `radar-build.test.ts`.
