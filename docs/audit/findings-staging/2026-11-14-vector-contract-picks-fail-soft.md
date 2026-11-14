> **kind:** `FINDING`

## Vector's contract-pick pool collapsed a real rank-fetch failure into "no contract cleared the bar" — FIXED

| **Status** | FIXED |
|---|---|
| **Area** | Vector — contract-pick rail (`PLYS` card) |
| **Files** | `src/features/vector/lib/use-vector-contract-picks.ts`, `src/features/vector/lib/use-vector-actionable-picks.ts`, `src/features/vector/components/VectorContractPicksCard.tsx`, `src/features/vector/components/VectorPageShell.tsx`, `src/features/vector/components/VectorComparePlayStrip.tsx` |
| **Severity** | P3 — display/trust defect, no trading-decision impact |

### Root cause

`useVectorContractPicks`'s fetch effect collapsed a real network/upstream failure to the exact
same shape a genuinely-empty, successful response produces:

```ts
.then((res) => { ...; setPicks(res.pool?.length ? res.pool : (res.picks ?? [])); })
.catch(() => { ...; setPicks([]); })   // <- indistinguishable from a real empty pool
```

The hook's return type (`{ picks, loading }`) had no `error` field at all, so neither its sibling
hook `useVectorActionablePicks` (which forwards `{ active, closed, loading }` up to the UI) nor
its eventual consumer, `VectorContractPicksCard.tsx`, had any way to know the difference. The card
renders a specific, confident claim in the empty case — *"No contract in the chain cleared our
setup-quality bar for this play right now"* — which is an honest, real finding when the fetch
genuinely succeeded with zero qualifying contracts, but a false one when the fetch never
completed at all. A member watching a real outage would be told something specific and wrong
about every candidate contract in the chain, rather than told the rank check itself was down.

### Evidence

Traced the exact same shape as the already-fixed `VectorPickLogBoard.tsx`/`fetchVectorBoard`
(`if (!res.ok) throw ...` → `error` populated → `if (error || data?.degraded)` renders a distinct
"Vector board unavailable... will retry automatically" state) — that sibling component already
had the correct pattern; `useVectorContractPicks` never adopted it. Confirmed `fetchVectorContractPicks`
(`src/lib/api.ts`, via the shared `marketFetch` helper) DOES throw on a non-ok response after
retries, so the `.catch` here genuinely receives a real `Error` on failure — it was just being
discarded rather than surfaced.

### Fix

1. `useVectorContractPicks`: added a real `error` boolean state — set `true` in `.catch`, cleared
   (`false`) on a subsequent success AND on the "no directional play"/neutral-bias early return
   (a genuine absence is not a failure and must not leave a stale error flag stuck on). Returned
   alongside `picks`/`loading`.
2. `useVectorActionablePicks`: threads `error` straight through from `useVectorContractPicks`
   (destructured, added to its own `VectorActionablePicks` return type and `useMemo` deps) —
   never drops it, never invents its own.
3. `VectorContractPicksCard.tsx`: accepts the new optional `error` prop; when the active+closed
   pool is empty, checks `error` BEFORE the confident "no contract cleared the bar"/pivot-waiting
   copy (but still after `loading`, so an in-flight retry keeps its own loading state) and renders
   a distinct *"Contract rank unavailable right now — retrying automatically…"* message instead.
4. Both real call sites (`VectorPageShell.tsx`'s action rail, `VectorComparePlayStrip.tsx`'s
   per-ticker play rail) updated to destructure and pass the new `error` prop through — the same
   two call sites this file's own `VectorContractPicksCard.test.ts` already tracks as "blast
   radius" for a prior, analogous fix (`liveSession` threading).

### Blast radius

Five files: the two hooks, the card, and its two live call sites. No change to
`fetchVectorContractPicks`/`marketFetch` (the actual network layer) or to any other consumer of
either hook. `useVectorPickLiveMonitor` (downstream of the pool, handles live quote monitoring
once picks exist) is untouched — it only ever sees a non-empty pool, so it was never exposed to
this gap.

### Fix rationale

Threading a real boolean through three layers (hook → hook → card → two call sites) rather than,
say, having the card infer "probably an error" from some heuristic, because the actual signal
(a thrown `Error` in the `.catch`) already exists at the source — it was just being discarded.
Matches this repo's own established idiom exactly (`VectorPickLogBoard.tsx`), so a future reader
finds the same shape in both places rather than two different ways of expressing the same
distinction.

### Test (RED → GREEN proven via file-copy isolation, not `git stash`)

Added regression tests to all three existing test files, matching each file's own established
idiom (source-text assertions via `readFileSync` — this repo has no `renderHook`/hook-rendering
harness, same discipline the files' own pre-existing tests already follow):
- `use-vector-contract-picks.test.ts`: the `.catch` must `setError(true)`, the `.then` must
  `setError(false)`, the no-play early return must also clear a stale error, and the return type
  must declare `error: boolean`.
- `use-vector-actionable-picks.test.ts`: must destructure `error` off the sibling hook's return
  and forward it, unchanged, in its own return value and type.
- `VectorContractPicksCard.test.ts`: the error branch must be checked after `loading` but BEFORE
  the quality-bar-empty branch, must not reuse that branch's confident copy, and both real call
  sites must thread the new prop through.

Pre-fix (each file reverted to `origin/main`'s copy via `git show origin/main:<path> > <path>`,
tests kept, then restored — never `git stash`, to avoid any risk from this sandbox's documented
shared-working-directory/background-process traps):
- `use-vector-contract-picks.test.ts`: 2/4 pass, 2/4 fail.
- `VectorContractPicksCard.test.ts`: 6/7 pass, 1/7 fail (the one checking the error branch itself;
  the "blast radius" test on the two call sites still passed, since those two files were never
  reverted — they already carried the prop-threading half of the fix).

Post-fix (restored): all three files' full suites pass (14/14 across the three files combined for
the new+pre-existing tests in this cluster). `npx tsc --noEmit` clean on Node 20
(`/opt/node20/bin`). Full `npm test` run clean (see PR).
