# Night Hawk radar card called the latest 80 trades a "Total" — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED |
| **Where** | `src/features/nighthawk/components/command/NameDetail.tsx` |

Seen live after #8168: SPX showed "$61M an hour" beside "Total $35M in 80 trades". `getNightHawkRadar` reads each name's 80 most recent trades (`limit: 80, order: "recent"`), so `premium` and `prints` are not the day's total. The card now says "Latest 80 trades". The numbers themselves were right and are unchanged.
