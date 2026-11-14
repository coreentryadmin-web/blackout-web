> **kind:** FINDING

## `splitByDateHalves` split same-calendar-date rows across BOTH walk-forward halves, contradicting its own documented tie guarantee — FIXED

| | |
|---|---|
| **Status** | FIXED |
| **Area** | `scripts/audit/lib/swing-exit-optimization-eval.mjs`'s `splitByDateHalves` — the walk-forward/holdout date split used by `swing-exit-optimization-study.mjs`, `banger-exit-headtohead-validation.mjs`, and `banger-exit-trail-optimization-grid.mjs` |
| **Severity** | P3 (audit-tooling correctness — introduces a holdout-split data leak in offline backtests; no production/trading code touched) |
| **Found by** | Round 578, continuing the `scripts/audit/lib/*-eval.mjs` bug-hunt sweep (rounds 574/576/577) |

## Root cause

`splitByDateHalves`'s own doc comment states: *"Ties on the median date go to the earlier half."*
The implementation sorted rows by timestamp and then sliced by **array position**
(`withDates.slice(0, mid)` / `.slice(mid)`), never by the actual date **value** — so whenever a
duplicate date straddled the cut index, some of that date's rows landed in `early` and the rest in
`late`, directly contradicting the documented guarantee.

Confirmed live (pre-fix):

```js
const rows = [
  { id: 1, d: "2026-08-01" },
  { id: 2, d: "2026-08-05" },
  { id: 3, d: "2026-08-05" },
  { id: 4, d: "2026-08-05" },
  { id: 5, d: "2026-08-10" },
];
splitByDateHalves(rows, r => r.d);
// -> early: [1, 2, 3]   late: [4, 5]
// rows 2/3/4 all share the SAME date "2026-08-05" but 2/3 land in `early` while 4 lands in `late`.
```

This is not a rare edge case: every real caller passes **day-level** granularity
(`sessionDate`/`session_date`, or a `committedAt` ISO stamp whose date-prefix is what drives the
sort order when many rows commit on the same session day), so many real rows legitimately share an
exact calendar date. The function exists specifically to answer "does the early winner still win
late" for a walk-forward holdout — splitting one calendar day's population across both the "early"
and "late" cohorts is a genuine leak for that exact question: a row from a given session day is
judged as part of two different distributions depending on which array slot it happened to land in
after a stable sort, not on anything about when it actually occurred relative to the split boundary.

Worth noting: the existing test for this function, despite being named *"ties go to the earlier
half,"* used four rows with **four entirely distinct dates** — it never actually exercised a tie at
all, so the gap between the documented guarantee and the real behavior had no regression coverage.

## Fix

Cut on the **boundary date value** itself, not on array position: resolve `boundaryT` as the
timestamp of the nominal median row (`Math.ceil(n/2)`-th sorted row, same as before), then partition
by `t <= boundaryT` (early) / `t > boundaryT` (late). Every row sharing the boundary date now lands
together in `early`, exactly as documented, regardless of how many rows share it. For the common
case of all-distinct dates this produces the identical split as before (confirmed by the pre-existing
test still passing unchanged).

## Evidence

- RED proof: restored the pre-fix function (`git show origin/main:...`) and confirmed the new test
  (`early` should contain all three `2026-08-05` rows) failed — `early` only contained two of the
  three, with the third misrouted into `late`.
- GREEN: same test passes after the fix; full `swing-exit-optimization-eval.test.mjs` 20/20, run
  alongside `banger-exit-trail-grid-eval.test.mjs` + `swing-exit-simulation-eval.test.mjs` (46/46
  combined), Node 20 with `--experimental-test-module-mocks`.
- No `.ts` files touched — `tsc --noEmit` not applicable to this change.

## Blast radius

`splitByDateHalves` has exactly one implementation and three live callers
(`swing-exit-optimization-study.mjs` for both the native-swing and Banger populations,
`banger-exit-headtohead-validation.mjs`, `banger-exit-trail-optimization-grid.mjs`) — all three
read only `early.length`/`late.length` counts and the row arrays themselves (never an exact
`mid`-derived count), so the fix is a drop-in replacement with no call-site changes needed. No
other `.mjs` file in `scripts/audit/lib/` reimplements this date-split logic (checked via grep for
`splitByDateHalves`).
