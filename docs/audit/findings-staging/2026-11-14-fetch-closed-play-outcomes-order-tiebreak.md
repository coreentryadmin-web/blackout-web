> **kind:** FINDING

# `fetchClosedPlayOutcomes`'s `ORDER BY closed_at DESC NULLS LAST LIMIT $1` has no tiebreaker — a real, reproducible non-determinism at the row-500 boundary

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (correctness — a false-positive risk in the `track-record-verifier.ts` cross-check, not a member-facing defect) |

## Root cause

`src/lib/db.ts`'s `fetchClosedPlayOutcomes(limit = 500)` runs:

```sql
SELECT id, open_play_id, ..., opened_at, closed_at
FROM spx_play_outcomes
WHERE outcome <> 'open'
ORDER BY closed_at DESC NULLS LAST
LIMIT $1
```

Postgres does not guarantee a stable row order among ties on the sort key alone. Without a
secondary sort key, two rows tied on `closed_at` can come back in either relative order from one
query execution to the next — and at a `LIMIT`-bounded read, a tie sitting exactly at the cutoff
(row 500 vs row 501) can mean the 500-row *set* itself differs between two calls, not just its
internal order.

Ties here are not hypothetical — this codebase manufactures them. `closePlayEntryAtomic` (`db.ts`,
the force-close path that supersedes a stale open play when a new session's play is recorded) runs
its force-close loop **inside one transaction**:

```ts
await client.query("BEGIN");
const closed = await client.query(`UPDATE spx_open_play SET status='closed', closed_at = NOW() ...`);
for (const prev of closed.rows) {
  await client.query(
    `UPDATE spx_play_outcomes SET outcome='superseded', exit_action='force_close', closed_at = NOW() ...`,
    [prev.id]
  );
}
```

Postgres's `NOW()` returns the **transaction's start time**, not a per-statement clock read — so
every row this loop force-closes in one transaction gets the *exact same* `closed_at` value. Any
session date with more than one stale open play at once produces a genuine, reproducible
`closed_at` tie, not a one-in-a-billion coincidence.

### Why this is reachable as a real false positive, not just a theoretical non-determinism

`track-record-verifier.ts`'s L1 shadow-recompute calls `fetchClosedPlayOutcomes(500)` **directly**
and then separately calls `fetchPlayOutcomeStats()` (the "desk path" it cross-checks against) —
which calls `fetchClosedPlayOutcomes(500)` **again**, as its own, separate DB round-trip, moments
later. If the table has grown past 500 closed rows and a tie happens to straddle the row-500
cutoff, these two back-to-back reads can each resolve the tie differently and return slightly
different 500-row sets. The verifier's independent recompute (`myWins`/`myLosses`/`myScratch`)
would then disagree with the desk-stats path's own aggregation over a *different* subset of the
same healthy ledger — exactly the "ledger disagrees with itself" flag the verifier exists to raise
for a real bug, firing here on a perfectly healthy ledger instead.

## Fix

Add `id` (the table's PK — unique, monotonic) as a secondary sort key:

```sql
ORDER BY closed_at DESC NULLS LAST, id DESC
```

This fully determinizes both the row order and the `LIMIT` cutoff for a fixed snapshot of the
table, at zero cost (no new index needed — `id` is the primary key). Nothing else about the query
changes.

## Evidence (RED → GREEN)

Added `src/lib/db.test.ts`: `"fetchClosedPlayOutcomes: ORDER BY carries a deterministic
tiebreaker, not closed_at alone"` — a static-source assertion (matching this file's own existing
test style for SQL-shape regressions) that the `ORDER BY` clause carries `, id DESC` after
`closed_at DESC NULLS LAST`.

- RED (pre-fix, `git show origin/main:src/lib/db.ts`): test fails — `ORDER BY closed_at DESC NULLS
  LAST` has no `id DESC` tiebreaker.
- GREEN (post-fix): test passes; full `src/lib/db.test.ts` 49/49 pass (no regressions).

Also ran `src/features/spx/lib/spx-play-outcomes-stats.test.ts`,
`spx-play-outcomes-classify.test.ts`, and `src/lib/correctness/track-record-verifier.test.ts`:
12/12 pass. `npx tsc --noEmit`: clean.

## Blast radius

One query, one function (`fetchClosedPlayOutcomes`). Every caller gets the same deterministic
order for free: `track-record-verifier.ts` (the cross-check this fix protects),
`fetchPlayOutcomeStats`/`fetchPlayOutcomeStatsForWindow` (`spx-play-outcomes.ts`, the public/desk
track-record aggregation), `bie/calibration.ts`, `bie/ecosystem-context.ts`, and the public
`/api/track-record/plays` route. None of their own aggregation logic changes — they all compute
set-based counts (wins/losses/sums) that do not depend on row order, so the only thing this fixes
is which 500 rows the set contains when the table has grown past 500 and a tie straddles the
cutoff; a table with fewer than 500 closed rows is unaffected either way, since nothing gets cut.

Not touched: `fetchRecentPlayOutcomeRows` (a sibling function, `ORDER BY opened_at DESC` with the
same missing-tiebreaker shape) — out of this finding's scope (the task was specifically
`fetchClosedPlayOutcomes`), but a natural follow-up for a future round if `opened_at` ties turn
out to be reachable the same way (not investigated here).

## Files

- `src/lib/db.ts` — `fetchClosedPlayOutcomes`'s `ORDER BY` clause, one line + a comment
- `src/lib/db.test.ts` — one new regression test
- `docs/audit/findings-staging/2026-11-14-fetch-closed-play-outcomes-order-tiebreak.md` — this file
