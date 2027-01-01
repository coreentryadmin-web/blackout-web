> **kind:** `FINDING`

## Night Hawk's record said "made money" about the stock's direction — FIXED

| Field | Value |
| --- | --- |
| **Severity** | P2 |
| **Status** | FIXED |

**Broken:** the next-session view (#8162) labelled `profitable_rate_edge_pct` "Made money, last 90 days". That field is the share of plays whose **stock** closed on the play's side of its fill edge. The option could have lost on the same day.

**Fix:** the label is now "Stock went our way, 90 days".

**Seen alongside, live on 2027-01-01 (12 plays, 2026-12-28 to 12-31):** 0 reached the target and 0 reached the stop. 9 of 12 targets sat 1.75 to 4.57 ATR14 away, where `TARGET_REACHABILITY_TABLE` measures under 2.1% of sessions touching. Replaying with targets at 0.25 to 1.0 ATR did not lift the average stock return meaningfully (-0.14% to +0.02%, against -0.09% held to the close), so nearer targets alone are not shown to help. Longs closed right 1 of 8, shorts 4 of 4. Four sessions is too few to act on. No scoring, target or gate changed.
