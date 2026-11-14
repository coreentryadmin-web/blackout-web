> **kind:** FINDING

# Discord burst buffer (Helix + Darkpool): unlocked GET-modify-SET drops alert items under concurrent same-ticker ingestion

| Field | Value |
|---|---|
| **Status** | FIXED |
| **Area** | HELIX + Darkpool Discord alert fan-out — `src/lib/discord-burst-buffer.ts` (shared by `src/lib/helix-discord-notify.ts` and `src/lib/darkpool-discord-notify.ts`) |
| **Severity** | P2 (a real alert item for a live, actively-alerted ticker can silently vanish and never post to Discord, with no error logged anywhere) |
| **Found by** | Round 611, Angle A (TOCTOU / race-condition sweep) |

## Root cause

`ingestDiscordBurst` (and the per-channel `trackBurstIndex` beside it) collapse rapid same-ticker
prints into one Discord embed by keeping a small per-`(channel, ticker)` buffer in the shared
cache. Both were a plain read-modify-write pair — two separate Redis round trips with **no
atomicity between them**:

```ts
const existing = await sharedCacheGet<DiscordBurstBuffer<T>>(bufKey);
const { flush, next } = ingestBurstItemPure(existing, ticker, item, nowMs, windowSec);
await sharedCacheSet(bufKey, next, windowSec + 120);
```

This is exploitable because BOTH real call sites can legitimately have two invocations for the
SAME ticker in flight at once — and a busy, repeat-hit contract is exactly the case this buffer
exists to collapse:

1. **Helix**: `flow-persist.ts`'s per-row publish path calls `void notifyDiscord(event)`
   **fire-and-forget**, not awaited. Two flow-alert rows for the same ticker arriving close
   together (routine for a ticker getting hit repeatedly — the exact scenario
   `HELIX_STACK_MILESTONES`'s 3rd/5th/10th-hit dedup is built for) run as two concurrent,
   unserialized calls into `ingestDiscordBurst`.
2. **Darkpool**: `uw-socket.ts`'s WS `message` handling feeds `notifyDarkpoolDiscordPrints`, which
   itself processes one batch sequentially — but the WS library's own `message` event is not
   backpressured against a slow async handler, so two separate message batches (each internally
   sequential) can still be concurrently in flight relative to EACH OTHER if messages arrive
   faster than one batch finishes processing.

Two concurrent calls on the same `bufKey` both read the SAME `existing` buffer, each
independently compute a `next` state with its own item appended, and whichever `sharedCacheSet`
lands second silently **overwrites** the first — a classic lost update. One of the two real alert
items is dropped from the buffer and never reaches Discord, with no error, no log, and no symptom
other than a missing post a human would have to notice was missing.

## Fix

Added `withBurstMutex` — a short, best-effort spin-wait mutex (`sharedCacheSetNx` acquire with a
5s TTL, `sharedCacheDel` release, up to 500ms of retry before falling through) — and wrapped the
ENTIRE read-modify-write cycle of both `ingestDiscordBurst`'s buffer write and `trackBurstIndex`'s
index update in it, keyed per `(channel, ticker)` and per `channel` respectively. A losing
concurrent caller now waits for the winner's full get→modify→set cycle to commit before starting
its own, so the second caller always builds its `next` state from the first one's committed write
— no lost update. On sustained contention past the wait budget, the call falls through and runs
WITHOUT the lock rather than blocking indefinitely or dropping the alert outright — strictly the
pre-existing (racy) behavior, never a regression below today's floor.

This is deliberately a short spin-wait mutex, not the full fenced-lock machinery in
`leader-lock-fencing.ts` — that machinery exists to survive a stalled HOLDER past its TTL for a
long-lived, singular cluster-leadership role; this lock is held for a handful of Redis round trips
(a few ms) around a per-ticker/per-channel key, so a short TTL is itself the safety margin.

`ingestDiscordBurst` and the new `BurstBufferDeps` type now take an optional `deps` parameter
(defaulting to the real `shared-cache.ts` functions), matching the dependency-injection pattern
already used elsewhere in this repo (e.g. `welcome-sequence.ts`'s `Deps`) so the race could be
tested with forced interleaving against a real-semantics fake store rather than mocked modules.

## Evidence

RED→GREEN, `src/lib/discord-burst-buffer.test.ts` (4 new subtests added to the existing 4, run on
Node 20.20.0):

- **RED**: `oldUnlockedIngest` (the exact pre-fix shape, reproduced inline in the test, with a
  `setImmediate` standing in for the real async gap production has between the GET and the SET)
  run twice concurrently on the same ticker — the final buffer has only **1** item, not 2: one
  of the two real alerts was lost.
- **GREEN**: the same forced interleaving through the fixed `ingestDiscordBurst` — the final
  buffer has **both** items, in either order.
- A third test proves two DIFFERENT tickers' mutexes don't serialize against each other
  (independent locks, no unnecessary cross-ticker contention).
- A fourth proves the mutex key is actually released (not left stuck) after a 3-way race on the
  same ticker, and all 3 items survive.

`npx tsc --noEmit` clean (no caller changes needed — the new `deps` parameter is optional); full
`npm test` run on Node 20.20.0 (no new failures — see this PR's description for the exact run).

## Blast radius

Fixes BOTH consumers of this shared module (`helix-discord-notify.ts` and
`darkpool-discord-notify.ts`) at the one shared root — no change needed at either call site, since
`ingestDiscordBurst`'s public signature is unchanged for callers that don't pass `deps`. Left
`flushStaleDiscordBursts` (the cron safety-net sweep) untouched: it is a single sequential loop,
not called concurrently with itself in the way `ingestDiscordBurst` is, so it was out of scope for
this fix. A sibling, structurally identical GET-then-SET dedup race was found and fixed separately
in `gex-alerts/route.ts` this same round (kept as its own PR per the repo's "one issue per PR"
policy, since the two call sites and blast radii are unrelated).

## Fix rationale

A mutex around the existing pure `ingestBurstItemPure`/read-modify-write logic was chosen over
re-deriving the buffer as an atomic Redis list (`sharedListAppend`/RPUSH already exists and is
atomic) because the buffer's semantics are richer than a plain append — it needs to read the
PRIOR buffer to decide whether the window rolled and a flush is due, which an append-only
primitive can't express without duplicating that decision logic into Lua. Serializing the existing
TypeScript logic keeps the one place that decision is made in one language, tested the same way
it already was, while still closing the race.
