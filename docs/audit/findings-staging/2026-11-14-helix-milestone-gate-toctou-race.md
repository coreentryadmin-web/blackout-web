> **kind:** FINDING

# HELIX repeat-hit milestone gate: unlocked GET-then-SET can double-post the same "Nth hit" alert

| Field | Value |
|---|---|
| **Status** | FIXED |
| **Area** | Helix Discord repeat-hit milestone gate — `src/lib/helix-discord-milestone.ts` (consumed by `src/lib/helix-discord-notify.ts`) |
| **Severity** | P2 (a real, live-active member-facing Discord alert path can double-post the same "3rd/5th/10th hit" milestone embed; `HELIX_STACK_MILESTONES` exists specifically to collapse repeat prints, so a duplicate is the one outcome it was built to prevent) |
| **Found by** | Round 614, TOCTOU/race-condition sweep (round 2, sibling of round 611's `claim-and-send-once.ts`/`discord-burst-buffer.ts` fixes, #8058/#8059) |

## Root cause

`resolveHelixMilestoneGate` decides whether a repeat-hit flow print should post a "Nth hit"
milestone embed by reading a per-contract counter, computing the next milestone, and writing the
counter back — a plain read-modify-write pair with **no atomicity between the two Redis round
trips**:

```ts
const prev = (await sharedCacheGet<MilestoneState>(key)) ?? { lastPosted: 0, hitCount: 0 };
const hitCount = Math.max(hitCountHint ?? 0, prev.hitCount + 1, flow.stack_hits?.length ?? 0);
const milestone = hitMilestoneForCount(hitCount, prev.lastPosted);
const post = milestone != null;
...
await sharedCacheSet(key, { lastPosted: milestone ?? prev.lastPosted, hitCount }, MILESTONE_TTL_SEC);
```

This is exploitable because the real call site is genuinely concurrent on the same contract key.
`notifyHelixDiscordFlow` (which calls `resolveHelixMilestoneGate`) is invoked from
`flow-persist.ts`'s per-row publish path via `void notifyDiscord(event)` — **fire-and-forget, not
awaited** — the EXACT same concurrency hazard round 611 already found and fixed one function call
later in the same stack, in `ingestDiscordBurst` (`discord-burst-buffer.ts`, PR #8059). A busy,
repeat-hit contract (getting hit a 3rd/4th time close together) is exactly the scenario
`HELIX_STACK_MILESTONES` exists to collapse — and it is exactly the scenario that makes two
concurrent calls on the SAME contract routine, not theoretical.

Two concurrent calls racing on the same `milestoneKey(contract)` can both read the SAME `prev`
state before either writes, both independently cross the SAME milestone threshold, and both
`post: true` — a duplicate Discord embed for one real milestone crossing, with no error and no
log (same "silent, no symptom but a human noticing a duplicate post" shape as the already-fixed
burst-buffer bug).

Why not caught earlier: `resolveHelixMilestoneGate` was added and later corrected for a different,
unrelated bug (the strike-quantization collision noted in this file's own doc comment) without
anyone revisiting its concurrency shape — the sibling burst-buffer fix shipped in the SAME file's
caller stack this same round-611 session, but this function one call removed from it was not
checked at the time.

## Fix

Added `withMilestoneMutex` — the identical short, best-effort spin-wait mutex shape as
`discord-burst-buffer.ts`'s `withBurstMutex` (`sharedCacheSetNx` acquire with a 5s TTL,
`sharedCacheDel` release, up to 500ms of retry before falling through unlocked) — reproduced here
rather than imported because that helper is module-private to its own file and this call site
needs its own per-contract key (`helix-discord-milestone-lock:${contract}`). Wrapped the entire
read-modify-write cycle of `resolveHelixMilestoneGate` in it. A losing concurrent caller now waits
for the winner's full get→decide→set cycle to commit before starting its own, so the second caller
always builds its decision from the first one's committed write — no duplicate post. On sustained
contention past the wait budget, the call falls through and runs WITHOUT the lock rather than
blocking indefinitely — strictly the pre-existing (racy) behavior, never a regression below
today's floor.

`resolveHelixMilestoneGate` now takes an optional `deps: HelixMilestoneDeps` parameter (defaulting
to the real `shared-cache.ts` functions), the same dependency-injection pattern
`discord-burst-buffer.ts`'s fix used, so the race can be tested with forced interleaving against a
real-semantics fake store rather than mocked modules. The public signature is otherwise unchanged
for the one real caller (`helix-discord-notify.ts`), which passes no `deps` and is unaffected.

## Evidence

RED→GREEN, `src/lib/helix-discord-milestone.test.ts` (4 new subtests added to the existing 6, run
on Node 20.20.0):

- **RED**: `oldUnlockedResolve` (the exact pre-fix shape, reproduced inline in the test, with a
  `setImmediate` standing in for the real async gap production has between the GET and the SET)
  run twice concurrently on the SAME contract, both with `hitCountHint=3` against a seeded
  `{lastPosted:0, hitCount:2}` state — **both** calls return `post: true, milestone: 3`: the
  milestone the gate exists to post exactly once is posted twice.
- **GREEN**: the same forced interleaving through the fixed `resolveHelixMilestoneGate` (gap
  injected inside the now-locked `get` call) — exactly **one** of the two concurrent callers
  returns `post: true`; the final cache state shows `lastPosted: 3`.
- A third test proves the mutex is actually released (not left stuck) — a sequential follow-up
  call for a higher milestone succeeds without hanging.
- A fourth proves two DIFFERENT contracts' mutexes don't serialize against each other.

`npx tsc --noEmit` clean (no caller changes needed — the new `deps` parameter is optional); full
`npm test` run on Node 20.20.0 (no new failures).

## Blast radius

Scoped to `helix-discord-milestone.ts`'s one exported decision function — no caller changes
needed (`helix-discord-notify.ts`'s `notifyHelixDiscordFlow` passes no `deps` and is unaffected by
the signature addition). This closes the milestone-gate sibling of the burst-buffer race already
fixed in the SAME call stack this round (round 611, #8059) — the two functions sit one call apart
(`notifyHelixDiscordFlow` calls `resolveHelixMilestoneGate` then `ingestDiscordBurst`) and share
the identical fire-and-forget concurrency hazard from `flow-persist.ts`.

## Fix rationale

A mutex around the existing read-modify-write was chosen over re-deriving the counter as an
atomic Redis `INCR` because the decision needs BOTH the previous `lastPosted` threshold AND the
running `hitCount` read together to decide which (if any) milestone was just crossed — a single
atomic counter can't express "was this the first read to cross 3, 5, or 10" without the same
decision logic duplicated into Lua. Serializing the existing TypeScript logic (identical shape to
the already-shipped, already-tested `withBurstMutex`) keeps the one place that decision is made in
one language while still closing the race — the same fix rationale the burst-buffer fix gave for
choosing a mutex over an atomic primitive.
