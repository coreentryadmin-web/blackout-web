> **kind:** FINDING

## vector-bead-probe.mjs read `/api/admin/health` at field paths that have never existed — FIXED

| | |
|---|---|
| **Area** | `scripts/audit/vector-bead-probe.mjs` (admin-route API-contract drift, round 599 "unwired admin scripts" sweep) |
| **Severity** | P3 — tooling integrity, not a live product bug |
| **Status** | FIXED |

### What's actually wrong

`vector-bead-probe.mjs` (not referenced from any `package.json` script value, and not imported or
spawned by any other script — confirmed by a repo-wide grep — so nothing ever re-runs it to catch
drift, the same unwired-tooling pattern round 597 found in `prod-admin-login-smoke.mjs`, PR #8027)
mints a temp admin Clerk session, hits `GET /api/admin/health`, and reports:

```js
report.admin = {
  status: health?.status,
  gex_strike_expiry: health?.body?.uw?.gex_strike_expiry_active_tickers
    ?? health?.body?.sockets?.gex_strike_expiry_active_tickers,
  process_role: health?.body?.process?.role ?? health?.body?.process_role,
};
```

`AdminHealthPayload` (`src/lib/admin-health.ts`) has never had a top-level `uw`, `sockets`, or
`process` key — its real top-level shape is `generated_at/health_ok/counts/issues/ai_spend/
provider_health/websockets/rate_limiters/route_errors/db_pool/market_health_ok/redis_degraded/
launch_status/ops_config/vector_wall_writes`. The real GEX strike/expiry tracker list this probe
is actually trying to read lives three levels deeper, under the UW websocket's own health block:
`websockets.unusual_whales.stores.gex_strike_expiry_active_tickers` (`getUwSocketHealth`,
`src/lib/ws/uw-socket.ts`). Both of the script's candidate paths miss it, so
`report.admin.gex_strike_expiry` resolved to `undefined` on every single run — a bead-density
probe silently losing the one cross-check it was trying to add on top of its per-ticker wall-
history sampling.

`process_role` is worse: neither `process.role` nor a bare `process_role` key exists anywhere in
this payload, under either spelling, in the current source **or in this repo's full (non-shallow)
git history** — it was never a real field this route served. It read as a live field being lost to
drift; it was actually a guess that never resolved to anything.

### Live evidence (confirmed against production, not just read from source)

Minted a real temporary Clerk admin session via the same `mintClerkPremiumSession` helper this
toolkit's other scripts use, and called the real route directly:

```
GET https://blackouttrades.com/api/admin/health  (real admin __session cookie, via NODE_USE_ENV_PROXY=1)
status: 200
top-level keys: generated_at, health_ok, counts, issues, ai_spend, provider_health, websockets,
                 rate_limiters, route_errors, db_pool, market_health_ok, redis_degraded,
                 launch_status, ops_config, vector_wall_writes
body.uw           -> undefined
body.sockets      -> undefined
body.process      -> undefined
body.websockets.unusual_whales.stores.gex_strike_expiry_active_tickers -> [] (real field, present,
  empty off-hours — confirms the path exists and resolves, unlike either stale fallback)
```

Temp user deleted immediately after (confirmed via a second sweep against the Clerk API showing
zero matching temp users remaining), per the standing "Access reality" policy.

### Why this matters

Same class as #8027: an ad-hoc, not-npm-wired admin probe silently losing the one field it exists
to add on top of its primary (wall-history) measurement. Nobody running this script by hand would
notice `gex_strike_expiry: undefined` in the JSON report unless they went looking for it — it
doesn't fail the script, doesn't throw, and the rest of the report (per-ticker bead stats, stream
growth) still looks complete.

### The fix

Corrected the real path and dropped the `process_role` field entirely rather than keeping a
placeholder that can never resolve, with a comment recording the live-verified shape so this
doesn't silently drift back:

```js
// `AdminHealthPayload` (src/lib/admin-health.ts) has never carried a top-level `uw`, `sockets`,
// or `process` key — the real GEX strike/expiry tracker list lives at
// `websockets.unusual_whales.stores.gex_strike_expiry_active_tickers` (uw-socket.ts's
// getUwSocketHealth), confirmed live 2026-11-14. Both prior fallback paths here always resolved
// to `undefined`, so this probe's `gex_strike_expiry` field was silently dead on every run.
// `process_role` never existed anywhere in this payload under either spelling — dropped rather
// than kept as a permanently-undefined placeholder.
report.admin = {
  status: health?.status,
  gex_strike_expiry: health?.body?.websockets?.unusual_whales?.stores?.gex_strike_expiry_active_tickers,
};
```

No product code touched — this is purely the audit script's own stale assumption about a route it
does not own. `node --check scripts/audit/vector-bead-probe.mjs` confirms the file still parses;
the script is not wired to `npm test`/`tsc` (plain `.mjs`, driven manually per its own header), so
there is no automated regression test to add here beyond the live-verified comment — consistent
with how this toolkit treats other ad-hoc, not-npm-wired prod probe scripts (see #8027's own
write-up for the same reasoning).

### Blast radius

Single call site, single file. No other script in this sweep reads `/api/admin/health` at these
paths — the sibling checks in `scripts/audit/tier-access-e2e.mjs` and
`scripts/audit/vector-phase1-rth-monitor.mjs` (both also found in this same sweep) use that route
and `/api/admin/cron-health` respectively via different, correctly-matching field reads (see the
round's own report for the full list of routes checked clean).
