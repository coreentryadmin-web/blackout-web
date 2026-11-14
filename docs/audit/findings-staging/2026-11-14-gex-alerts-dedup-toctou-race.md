> **kind:** FINDING

# `gex-alerts` cron: GET-then-SET dedup is a TOCTOU race that can double-broadcast a gamma-regime push

| Field | Value |
|---|---|
| **Status** | FIXED |
| **Area** | Heat Maps / GEX regime-alert cron — `src/app/api/cron/gex-alerts/route.ts` |
| **Severity** | P2 (duplicate member-facing push notification; currently gated inert by `GEX_ALERTS_PUSH`/VAPID, so no live member impact yet, but the same shape ships live-active in other callers) |
| **Found by** | Round 611, Angle A (TOCTOU / race-condition sweep) |

## Root cause

`GET /api/cron/gex-alerts` has **no overlap guard at all** — confirmed by grepping every cron
route for `tryAdvisoryLock`/`sharedCacheSetNx`/`pg_advisory`: `gex-alerts` is one of the few with
none. Two overlapping invocations (a manual trigger landing next to a scheduled tick, a retried
Lambda invocation, two replicas firing the same tick) can both enter the route body at once.

Inside the per-event loop, the dedup that is supposed to make a regime cross alert only ONCE per
ET-date was a plain read-then-write pair:

```ts
const already = await sharedCacheGet<{ at: string }>(key);
if (already) continue;

const result = await sendWebPush({ ... }, {});           // the async gap

await sharedCacheSet(key, { at: ev.at }, ALERT_DEDUP_TTL_SEC);
```

The gap between the `GET` and the `SET` is exactly the width of `sendWebPush`'s network round
trip. Two concurrent invocations racing on the same `dedupKey(ticker, ev, day)` can both pass the
`GET` before either has executed the `SET`, so both call `sendWebPush` — a duplicate broadcast
push to every subscriber for the same gamma-flip/regime-flip/net-GEX-sign-flip cross. This is
precisely the failure mode `sharedCacheSetNx`'s own doc comment in `shared-cache.ts` calls out
("duplicate swing discovery, double-incremented accumulation memory") — the cron just never
adopted that primitive here.

Why not caught earlier: the route is currently INERT by default (`GEX_ALERTS_PUSH` env flag +
VAPID keys both required), so nothing in CI or production has ever exercised the send path twice
concurrently. The defect is in the code shape, not (yet) in an observed double-send.

## Fix

Added `src/lib/claim-and-send-once.ts` — a small, reusable `claimAndSendOnce(key, claimValue,
ttlSec, send, deps?)` that claims the dedup key ATOMICALLY (`sharedCacheSetNx`, Redis `SET NX`)
**before** running `send`, so a losing concurrent caller never calls `send` at all. On a thrown
`send`, the claim is released (`sharedCacheDel`) so a later tick can still retry — preserving the
pre-existing "a failed send is retried next cycle" behavior (the old code's catch block skipped
the `sharedCacheSet` write entirely on a throw).

`gex-alerts/route.ts` now calls `claimAndSendOnce(key, { at: ev.at }, ALERT_DEDUP_TTL_SEC, () =>
sendWebPush(...))` in place of the GET-then-SET pair. Behavior is otherwise unchanged: a cross is
still marked "evaluated" even when `sent === 0` (no subscribers yet), matching the pre-existing
comment's intent.

## Evidence

RED→GREEN, `src/lib/claim-and-send-once.test.ts` (4 subtests, run on Node 20.20.0):

- **RED**: `oldGetThenSetClaim` (the exact pre-fix shape, reproduced inline in the test) run
  twice concurrently (`Promise.all`) on the same dedup key, with `send()` standing in for
  `sendWebPush`'s real async gap (`setImmediate`) — `sendCalls` is asserted `2`: both callers
  observe "absent" and both send.
- **GREEN**: the same forced interleaving through `claimAndSendOnce` — `sendCalls` is asserted
  `1`; exactly one caller wins the atomic claim.
- A third test proves the claim is released on a thrown `send`, so a later tick can retry the
  same key. A fourth proves a key already claimed never calls `send` again (no interleaving
  needed for that one — simple sequential re-check).

`npx tsc --noEmit` clean; full `npm test` run on Node 20.20.0 (no new failures — see this PR's
description for the exact run).

## Blast radius

Scoped to `gex-alerts/route.ts` plus the new shared `claim-and-send-once.ts` helper (net-new
file, no other call sites yet). Left every OTHER `sharedCacheGet`-then-`sharedCacheSet` dedup site
in the repo untouched in this PR — several have the same shape (e.g. the Discord burst buffer,
fixed separately in a sibling PR this round) and are tracked as follow-ups rather than bundled
into one large change, per the repo's "one issue per PR" policy.

## Fix rationale

Claim-then-send (rather than send-then-claim) is required for the guarantee: claiming AFTER
sending reopens the identical gap (two callers could both pass a pre-send check before either
claims). A generic helper (rather than a one-off fix inline in the route) was chosen because the
exact same shape recurs elsewhere in the codebase and a tested, documented primitive is cheaper to
reuse correctly than to re-derive per call site.
