> **kind:** FINDING

# `fetchBenzingaCatalysts`/`fetchBenzingaAfterHoursMovers`: an in-loader catch cached a genuine upstream failure as a confirmed-empty "no catalysts" result for the full TTL window

| Field | Value |
|---|---|
| **Status** | FIXED |
| **Area** | Shared Polygon/Benzinga provider (`src/lib/providers/polygon.ts`) — fans out to Vector pick enrichment, Night Hawk dossier/scorer/market-wide, Meridian earnings-enrich/catalyst-enrich/fda-history, SPX's mega-cap catalyst shadow factor, and Largo's `get_catalysts` tool |
| **Severity** | P2 (correctness/observability — a real upstream outage was silently indistinguishable from a genuine "no catalysts" fact, for every consumer on the platform, for the entire TTL window, with no CloudWatch signal) |
| **File** | `src/lib/providers/polygon.ts` (`fetchBenzingaCatalysts`, `fetchBenzingaAfterHoursMovers`) |
| **Found by** | Round 610, silent-error-swallowing sweep |

## Root cause

Both functions wrapped their fetch in a `try { ... } catch { return []; }` placed **inside** the
loader passed to `serverCache(key, TTL.NEWS, loader)`:

```ts
return serverCache(`benzinga:catalysts:v2:${sym}`, TTL.NEWS, async () => {
  try {
    const articles = await fetchBenzingaNews(...);
    return articles.map(...).filter(...).sort(...).slice(0, limit);
  } catch {
    return [];
  }
});
```

`server-cache.ts`'s `refreshCache()` only ever writes a value into the Redis/in-memory store on
the loader's **success** branch (`.then`); a rejection instead increments `failureCount` and, past
`FAILURE_THRESHOLD`, marks the key `degraded` and logs a `CRITICAL` line. Catching inside the
loader defeats all of that: the loader *always* resolves (with `[]` on failure), so every genuine
upstream failure — a 5xx, a rate-limit 429, or the real, live **2026-11-07 Benzinga entitlement 403
outage already documented in this repo's own `CLAUDE.md`** ("every variant re-tested now 403s...
not fixable from code") — got written into the cache as a confirmed "this ticker/the market has no
catalysts right now" result, for the full `TTL.NEWS` window (2 minutes), and reset the
consecutive-failure counter so server-cache's own degraded-upstream monitoring never fired either.

This is the exact same bug class `meridian-opex-grouped-daily.ts`'s header documents as already
found and fixed twice before in this codebase (`meridian-peer-reactions.ts`'s `loadOnePeerReaction`,
`dossier.ts`'s `fetchFinancialsBundle`) — and the live example named in this round's own task
description (`helix-signal-outcomes`'s `serverCache` loader caching a thrown failure as empty
forever). This particular instance had already been **named as a known, unfixed limitation** in a
code comment: `spx-signal-log.ts`'s `logMegaCapCatalystShadowFactors` doc comment states outright
*"AVAILABILITY: fetchBenzingaCatalysts swallows its own fetch errors and returns `[]` on failure...
so it cannot itself signal 'the fetch broke' vs 'no catalysts.'"* — confirming this was a real,
observed gap, not a hypothetical one.

## Fix

Moved the `try/catch` **outside** the `serverCache(...)` call in both functions, so the loader's
rejection propagates through `serverCache` untouched — a real failure is never written into the
cache, and the next request (or server-cache's own SWR background refresh) actually retries. The
outer catch still gives every caller the same graceful `[]` fallback they relied on before, but now
also logs the real failure via `console.error` so it is visible in CloudWatch instead of invisible.

## Evidence

RED→GREEN, file-copy isolation (`git show origin/main:<path>` into a `.bak`, never `git stash`):

- New test file `src/lib/providers/polygon-benzinga-catalysts-cache-poison.test.ts` (5 subtests),
  mocking `./polygon-rate-limiter`/`./config`/`../server-cache` via node:test's
  `--experimental-test-module-mocks` (same established pattern as
  `polygon-macro-fetch-failure.test.ts`) so the real `serverCache`-wrapping decision runs, not a
  re-implementation of it.
- **Pre-fix** (`polygon.ts` as it stood on `main`): 3 of 5 subtests fail — a genuine upstream 500
  for `fetchBenzingaCatalysts` and a genuine 503 for `fetchBenzingaAfterHoursMovers` both got
  written into the mocked cache-write map as a confirmed `[]`, and a failed-then-recovered retry
  under the same key never actually re-fetched (served the poisoned empty cache entry instead).
- **Post-fix**: all 5 subtests pass — a genuine failure returns `[]` to the caller but is never
  recorded in the cache-write map, a genuine success is still cached normally, and a failure
  followed by a recovered upstream call genuinely re-fetches rather than reusing a poisoned entry.
- `npx tsc --noEmit` clean.
- Related existing suites unaffected: `spx-signal-log-catalyst-shadow.test.ts`,
  `catalyst-awareness.test.ts` (Night Hawk), `meridian-benzinga-earnings.test.ts` — all green,
  unchanged behavior for the success path.
- Full `npm test` run on Node 20.20.0 (`/opt/node20/bin`), not the sandbox's default Node 22.

## Blast radius

One shared root cause, two call sites in `polygon.ts`, both fixed identically. Every downstream
consumer benefits without any change on their end (they already treat `[]` as "no catalysts" and
already wrap their own call in `.catch(() => [])` as defense-in-depth, which stays harmless — it
now simply never fires on a genuine failure instead of masking one):
`src/features/vector/lib/vector-pick-enrichment.ts`, `src/features/nighthawk/lib/dossier.ts`,
`src/features/nighthawk/lib/scorer.ts`, `src/features/nighthawk/lib/market-wide.ts`,
`src/lib/meridian/meridian-earnings-enrich.ts`, `src/lib/meridian/meridian-catalyst-enrich.ts`,
`src/lib/meridian/meridian-fda-history.ts`, `src/lib/meridian/meridian-benzinga-earnings.ts`,
`src/features/spx/lib/spx-signal-log.ts` (explicitly named this exact limitation in its own doc
comment), `src/lib/largo/run-tool.ts`'s `get_catalysts`/`get_afterhours_movers` tools.

## Fix rationale

Same fix shape as the two prior instances of this bug class in this codebase
(`meridian-opex-grouped-daily.ts`'s `loadOpexGroupedDailyOrEmpty`) — catch outside the cached call,
not inside — rather than inventing a new idiom. Deliberately did **not** change the public
signature or the graceful `[]` fallback any caller sees on failure (every downstream consumer
already treats an empty catalyst list as a legitimate, if uninteresting, result) — the fix is about
*what gets cached*, not about changing the contract callers already depend on. Left the
`console.error` logging un-rate-limited (same as every other provider-level failure log in this
file) since `TTL.NEWS` (2 minutes) already bounds how often a sustained outage can re-trigger it per
key.
