# Night Hawk said "No play for Monday" while AMZN was the play, and hid its warning — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED |
| **Where** | `TomorrowView.tsx` and `useTonight.ts` (both removed), now `TonightPlays.tsx` and `edition-status.ts` |

Two defects seen live after the #8164 deploy.

1. `/api/market/nighthawk/edition` gives up after 500 ms and answers `available: false, degraded: true`. The page read that as "no plays" and did not ask again for 120 seconds. A second request 17 seconds later returned AMZN LONG. Now a degraded, empty answer counts as "don't know yet" and the page asks again after 3 seconds.
2. AMZN was `gate_promoted`: it failed a final check (day-old spot quote) and was shown as the best one left. The redesigned page dropped that warning. The play card now says so in plain words.

Regression test: `src/features/nighthawk/lib/edition-status.test.ts`.
