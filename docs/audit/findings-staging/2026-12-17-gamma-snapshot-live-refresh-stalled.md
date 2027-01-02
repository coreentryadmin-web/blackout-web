> **kind:** FINDING

| Field | Value |
| --- | --- |
| **Title** | `/tools/gamma-snapshot`'s public gamma-flip/wall data has been frozen ~60+ minutes during live RTH, across every supported ticker |
| **Status** | OPEN — likely root-caused and fixed in **#8148** (see update below); not independently re-verified live from this sandbox |
| **Severity** | P1-ish (credibility, not ranking) — a public, unauthenticated page is showing visitors a stale snapshot while implicitly presenting it as live |

## What broke

`GET /api/public/gex-snapshot?ticker={SPY,QQQ,SPX}` — the backing API for the public
`/tools/gamma-snapshot` page (refreshes client-side every 5s per its own design) — is self-reporting
`"degraded": true` with `"degraded_note": "Live refresh has stalled — showing the most recent
computed snapshot (NNm old)."` for **all three supported tickers**, discovered live during genuine
RTH (Thu 2026-12-17, ~10:33-10:40 ET, `market_session: "OPEN"`).

Confirmed genuinely stalled, not a one-off blip, by calling the same endpoint twice ~2 minutes
apart and observing the IDENTICAL `calculation_id`/`calculated_at` both times while
`snapshot_data_age_seconds` climbed in step with real elapsed wall-clock time (3476 → 3586, i.e.
+110s for +110s of real time) — the age counter itself works correctly; the underlying snapshot
computation has not re-run.

Evidence (SPY, first call):
```json
{"available":true,"ticker":"SPY","spot":696.15,"market_session":"OPEN","as_of_et":"2026-12-17 10:36 ET",
 "calculation_id":"SPY:1797518325870","calculated_at":"2026-12-17T14:38:45.870Z",
 "degraded":true,"degraded_note":"Live refresh has stalled — showing the most recent computed snapshot (58m old).",
 "snapshot_data_age_seconds":3476}
```
Second call, ~2 min later, same `calculation_id`/`calculated_at`, age advanced to 3586s (60m old).

All three supported tickers degraded at roughly the same magnitude:
- SPY: `degraded=true`, age ≈ 3476-3586s (~58-60m)
- QQQ: `degraded=true`, age ≈ 3558s (~59m), `calculated_at: 2026-12-17T14:40:20.471Z`
- SPX: `degraded=true`, age ≈ 3871s (~65m), `calculated_at: 2026-12-17T14:35:08.122Z`

(IWM correctly returns `{"error":"Unsupported ticker — SPX, SPY, or QQQ only"}` — not part of this
finding, confirms the endpoint itself is reachable and responding normally otherwise.)

## Why this matters

This is exactly the check the SEO lane's standing RTH-wake mandate calls out `/tools/gamma-snapshot`
for: it's the one PUBLIC, unauthenticated page whose correctness can only be verified live, and "a
public page serving a stale or incorrect number is a credibility problem, not a ranking one." The
API is honest about the staleness (the `degraded`/`degraded_note` fields exist precisely for this),
but that only helps if the frontend surfaces it visibly to visitors — this was NOT independently
confirmed visually in a real browser this cycle (no Chromium/tunnel check run), so whether a visitor
sees a "data may be stale" indicator or just sees numbers with no warning is still open.

## Not investigated (explicitly out of reach from here)

- **Root cause of the stall** — why the live-refresh pipeline/cron behind this snapshot stopped
  updating ~1 hour ago. No AWS/CloudWatch credentials are available in this sandbox session, so the
  actual cron/worker logs cannot be inspected from here (per this repo's own documented sandbox
  limitation). This needs an engineer with AWS access.
- **Whether the frontend visibly warns visitors** — the `degraded`/`degraded_note` fields are present
  in the page's embedded JSON payload, but whether the rendered UI actually shows a visible staleness
  banner to a human visitor was not confirmed with a real browser render this cycle.
- **Whether this correlates with the Cloudflare origin-DNS outage that resolved earlier today**
  (see `docs/audit/RUN-LOG.md`'s 2026-12-17 entry) — plausible timing (the backend may have only
  just finished its own warm-up/reconnect cycle after being unreachable for days), but not confirmed.

## Suggested next step

An engineer with AWS/CloudWatch access should check whatever cron/worker computes the gamma-snapshot
(likely the same family as the GEX/depth-ladder crons documented elsewhere in `CLAUDE.md`) for
errors or a stopped schedule in the last ~1-2 hours, and independently confirm (ideally with a real
browser, not just the raw API) whether `/tools/gamma-snapshot`'s UI visibly flags the stale state to
visitors or silently presents old numbers as current.

## Update (2026-12-31) — likely root cause found and fixed in #8148

The intermittent stall pattern this finding documents (self-reports `degraded:true`, frozen
`calculation_id`, age climbing in step with real time, self-heals unpredictably — reconfirmed
live multiple times in `docs/audit/RUN-LOG.md` through 2026-12-31, once for a full ~28 minutes)
matches exactly what **#8148** ("Stop the market-open freezes...") found and fixed, independently
of this finding, using a freeze recorder against the live market-worker:

- `gexLadderAtSpot`/`getLiveGexHeatmap` was rebuilding an `Intl.DateTimeFormat` twice per contract
  per time column to get the NY UTC offset — three real stalls recorded in 30 minutes (20s, 10s,
  8s), all in that one call. Fixed by memoizing the offset per date: 2,100 contracts × 78 columns
  went from 26,200ms to 38ms.
- `buildGexDepthLadder` filtered and copied the whole option chain again for each of ~100
  evaluations — an 8s stall at 10:43 ET. Fixed by filtering once: 12,000 contracts went from
  2,054ms to 466ms.
- A Redis lease read that times out was read as "no lease," so a frozen standby market-worker
  overwrote the live worker's lease 14 times in 30 minutes — fixed with a `SET NX` claim instead.

These are exactly the shape of defect that would make the SAME worker process responsible for the
public gamma-snapshot block for multi-second stretches, repeatedly, with a standby worker
periodically and incorrectly displacing a healthy one — which would produce precisely the
intermittent "computes occasionally, stalls for a while, self-heals" pattern this finding
documents, rather than a simple dead cron. **Not independently confirmed from this sandbox that
the public gamma-snapshot computation specifically calls these functions** (no AWS/CloudWatch
access here, same limitation as the original finding) — flagging the connection for whoever reviews
or folds this finding, and recommending a live re-check of `/tools/gamma-snapshot` once #8148
deploys, rather than assuming it's resolved on this evidence alone.
