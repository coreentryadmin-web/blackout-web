# Night Hawk said "No play for Monday" while AMZN was the play — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED |
| **Where** | `src/features/nighthawk/hooks/useTonight.ts`, `TomorrowView.tsx` |

Seen live right after the #8164 deploy. `/api/market/nighthawk/edition` gives up after 500 ms and answers `available: false, degraded: true`. The page read that as "no plays", showed NVDA with "No play for Monday", and did not ask again for 120 seconds. A second request 17 seconds later returned AMZN LONG.

Fix: a degraded, empty answer counts as "don't know yet". The page asks again every 3 seconds, the opening scan holds on its last name for up to 10 seconds, and the words say the play is loading.
