> **kind:** `FINDING`

## SwingAnalyticsPanel/NighthawkAnalyticsPanel collapsed "fetch failed" into "genuinely no data yet" — FIXED

| **Status** | FIXED |
|---|---|
| **Area** | Night Hawk — Swing/0DTE session analytics panels |
| **Files** | `src/features/nighthawk/components/SwingAnalyticsPanel.tsx`, `src/features/nighthawk/components/NighthawkAnalyticsPanel.tsx` |
| **Severity** | P3 — display/trust defect, no trading-decision impact |

### Root cause

Both panels' SWR fetcher resolved a non-ok HTTP response to a bare `null`:

```ts
const json = (u: string) => fetch(u, { cache: "no-store", credentials: "same-origin" }).then((r) => (r.ok ? r.json() : null));
```

That is byte-identical to the shape a REAL, successful fetch produces when the record is
genuinely thin/absent (`{available: false}` or `data == null`). Both panels then gated their
"Building track record…" copy on exactly that shape (`!data?.available || !sampleOk`), so a
member could never tell "the record endpoint is down" from "not enough graded plays/chains yet
— working as designed." Worse, a genuine network-level throw (not just a non-2xx status) would
populate SWR's own `error`, but neither component ever read it.

This is the exact `isBoardDegraded`/`data.board == null` distinction already established
elsewhere in this same codebase (`src/features/nighthawk/command-deck/zerodte-sources.ts`'s
`isBoardDegraded`, and `containers.tsx`'s `HorizonDeck`: *"fetchNightHawkHorizons fail-softs a
network/upstream error to `{board: null}` — otherwise indistinguishable from a genuinely-empty
lane... surface that distinction here the same way ZeroDteDeck's isBoardDegraded does"*) and in
`VectorPickLogBoard.tsx`'s `fetchVectorBoard` (throws on non-ok → `if (error || data?.degraded)`
renders a distinct "Vector board unavailable... will retry automatically" state) — neither of
these two analytics panels had ever adopted it.

### Evidence

```js
// Pre-fix behavior, reproduced directly:
const json = (u) => fetch(u, {...}).then((r) => (r.ok ? r.json() : null));
// A 500/503 from /api/market/swing/record (or /zerodte/record) resolves to `null` —
// identical to a genuinely successful { available: false } response. Neither the panel's
// `!data?.available` check nor its rendered copy can tell them apart.
```

### Fix

Both panels now throw on non-ok (`if (!r.ok) throw new Error(...)`), matching
`VectorPickLogBoard.tsx`'s `fetchVectorBoard` idiom, so SWR populates a real `error`. Each panel's
four top-level states (`loading` / `unavailable` / `building` / `ready`) are now decided by a
single, exported, pure function — `swingAnalyticsPanelState()` / `nighthawkAnalyticsPanelState()`
— checked in that priority order (a real fetch failure is surfaced BEFORE the thin-sample
"building" copy, never folded into it). These mirror the file's own existing pattern of extracting
pure render-decision helpers (`avgChainTone`, `pnlTone`) specifically because this repo has no
`renderHook` test harness, so a real SWR `error` state is most reliably tested as a pure function
input rather than via a full synchronous SSR render (`SWRConfig`'s `fallback` only seeds `data`,
never `error`).

### Blast radius

Two files, each with one new exported pure function and one new render branch (checked between
the existing `loading` and `building` branches — neither of which changed meaning). No change to
either endpoint, the data shapes they serve, or any other consumer of `/api/market/swing/record`
/ `/api/market/zerodte/record`. `PlayHistoryTable.tsx` (named alongside these two in the original
audit) was investigated and found to need NO separate change: it is a purely presentational
component fed `record.plays` by its parent `NighthawkAnalyticsPanel.tsx` (its own header comment:
*"it fetches nothing on its own"*) and is only ever rendered once the parent has already passed
the `building`/`unavailable` gate — fixing the parent transitively fixes it, since it can no
longer be reached while a fetch failure is in flight or unresolved.

### Fix rationale

Extracting a pure decision function (rather than inlining the extra `if (error)` branch, which
would also have worked) was chosen to match this file's own established testability pattern and
to make the four states' priority order (loading > unavailable > building > ready) a single,
directly-unit-testable fact rather than something only verifiable by reading three separate `if`
statements in the right order.

### Test (RED → GREEN proven via file-copy isolation, not `git stash`)

Added unit tests for both new pure functions (`swingAnalyticsPanelState`/
`nighthawkAnalyticsPanelState`) covering: a real error reads `unavailable` even with stale cached
data present; `loading` wins on the very first render; a genuinely-thin/absent sample with no
error still reads `building`; a sufficient sample with no error reads `ready`.

Pre-fix (component files reverted to `origin/main`'s copy via `git show origin/main:<path> >
<path>`, tests kept, then restored): `SwingAnalyticsPanel.test.ts` 5/9 pass, 4/9 fail (the
function doesn't exist pre-fix); `NighthawkAnalyticsPanel.test.ts` 10/14 pass, 4/14 fail (same
shape). Post-fix (restored): 9/9 and 14/14 pass respectively.

`npx tsc --noEmit` clean on Node 20 (`/opt/node20/bin`). Full `npm test` run clean (see PR).
