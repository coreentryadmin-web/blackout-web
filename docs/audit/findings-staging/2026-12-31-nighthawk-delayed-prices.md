## 2026-12-31 — [P1] Night Hawk 0DTE committed nothing for 30 days: it was reading 15-minute-old prices — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED (needs a live check at the next open) |
| **Where** | `src/lib/zerodte/scan.ts`, `live-marks.ts`, `thesis/contract-attach.ts` |
| **Seen** | `GET /api/market/zerodte/record`: 0 sessions in 30 days. 0 commits on Dec 22, 23, 24, 28, 29, 30, 31. |

**Root cause.** Our Massive plan now sends stocks and options about 15 minutes late and without a bid
or ask. The SPY bar behind the market-bias gate was 1041 s old, so it failed the 15-minute limit
(`no_market_bias`) and the 5-minute sync limit (`input_desync_underlying`). With no bid or ask,
the plan gate failed too (`plan_quote_invalid`). The gates were right; their inputs were late.
The snapshot reader also stamps `observedAtMs` with the fetch time, so late prices looked new.

**Fix.** `src/lib/providers/live-prices.ts` lays Unusual Whales' live quote, stock price and 1-minute
bars over the Massive ones while the market is open, and keeps the source's own timestamps. If UW
has nothing live, the old answer stands and the gates still refuse it. No threshold changed.
An open play is now marked only from a two-sided quote during the session, so a late last price can't
alternate with a live one and trigger a false exit. The cost is that it holds through a UW outage.

**Checked.** UW live at 20:35 UTC Dec 31: SPY price 3 s old, TSLA and SPXW quotes 1 s old.

**Check at the open.** `no_market_bias` and `input_desync_underlying` should nearly vanish from
`/api/admin` rejections. SPX has no live index price from UW, so SPX setups keep the flow print's price.
Watch the UW rate limiter for queue timeouts.
