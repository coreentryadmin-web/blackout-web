# Night Hawk radar card called the latest 80 trades a "Total" — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED |
| **Where** | `NameDetail.tsx` (removed), replaced by the facts in `PlayAhead.tsx` |

Seen live after #8168: SPX showed "$61M an hour" beside "Total $35M in 80 trades". `getNightHawkRadar` reads each name's 80 most recent trades (`limit: 80, order: "recent"`), so `premium` and `prints` are not the day's total. That card is gone: a tapped name now shows its price, likely move, lean, money per hour and biggest trade, and no total.
