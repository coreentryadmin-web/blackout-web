> **kind:** `FINDING`

## Night Hawk chart and prices ran 15 minutes late — FIXED for stocks

| Field | Value |
| --- | --- |
| **Severity** | P2 |
| **Status** | FIXED |

**Broken:** `radar.ts` read minute bars and prices only from the market data plan, which is 15 minutes late during the session. #8150 gave the 0DTE engine live prices but not this page.

**Fix:** during cash hours the seven stocks take Unusual Whales minute bars (`fetchSharedLiveBars`), joined to the late feed where the live ones start. One answer is shared by all viewers for 30 s, so it costs about 14 of the 120 requests a minute, and only while the page is open. If UW fails, the page falls back to the late bars and says how far behind they are.

**Left as is:** SPX. UW has no price for it, and SPXW alerts carry no underlying price (0 of 500 checked 2026-12-31). The chart keeps showing how late it is.

**Tests:** `radar-build.test.ts` (`joinBars`, `atPrice`).
