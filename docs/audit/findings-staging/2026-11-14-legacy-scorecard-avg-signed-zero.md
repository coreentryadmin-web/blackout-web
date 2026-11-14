> **kind:** FINDING

# Night Hawk Legacy scorecard line printed a self-contradictory "avg -0%"

| **Status** | FIXED (PR pending) |
|---|---|

## Root cause

`legacyScorecardLine` (`src/features/nighthawk/lib/legacy-board-detail-copy.ts`) builds the
historical-track-record line shown on the Legacy board detail rail / technicals rail
(`LegacyPlayTechnicalsRail.tsx`, via `legacy-board-columns.tsx`), e.g. `"63% WR (95% CI 40-80%) ·
avg +3% · n=14"`.

The `avg` field (`play.scorecard.avg`, a genuinely-signed historical average return — can be a
small negative for a losing bucket) was formatted as:

```ts
`${wr}% WR${ci} · avg ${sc.avg >= 0 ? "+" : ""}${sc.avg.toFixed(0)}% · n=${sc.n}${scope}`
```

The `+`/`""` sign prefix was read off the RAW value (`sc.avg >= 0`), but the displayed digits came
from a SEPARATE `sc.avg.toFixed(0)` call on that same raw value. Native `toFixed` preserves the
original sign of the number even when the rounded magnitude is exactly zero:

```
(-0.3).toFixed(0) === "-0"
```

So any average whose magnitude rounds to 0 at this precision (e.g. `avg: -0.3`) rendered the
self-contradictory `"avg -0%"` — a minus sign on a value that reads as no average return at all.
The mirror-image small positive case (`avg: 0.3`) was *also* wrong in the other direction:
`sc.avg >= 0` is true, so the code prepended `"+"`, and `(0.3).toFixed(0)` is `"0"`, producing
`"avg +0%"` — a plus sign on literal zero.

This is the same bug class already fixed at `fmtPct` (`src/lib/fmt-money.ts`) and this same
feature's own `formatReturnPct`/`cockpit.ts`'s `round1`: round the magnitude first, then reapply
sign from the ROUNDED value (which collapses correctly to IEEE `-0`/`0`, and `(-0).toFixed(0)` is
`"0"` with no stray minus — verified, not assumed).

## Evidence

Before (reproduced directly against the shipped code, Node 20):

```
> const sc = { avg: -0.3 };
> `avg ${sc.avg >= 0 ? "+" : ""}${sc.avg.toFixed(0)}%`
'avg -0%'
```

Regression test added to `legacy-board-detail-copy.test.ts`:
- `legacyScorecardLine({ scorecard: { winRate: 50, avg: -0.3, n: 6 } }))` — before: `"50% WR · avg
  -0% · n=6"`; after fix: `"50% WR · avg 0% · n=6"`.
- `legacyScorecardLine({ scorecard: { winRate: 50, avg: 0.3, n: 6 } }))` — before: `"50% WR · avg
  +0% · n=6"`; after fix: `"50% WR · avg 0% · n=6"`.

Both failures confirmed RED against the pre-fix source (file-copy isolation, not `git stash`), then
GREEN after applying the fix. Existing tests (`avg: 3.4` → `"avg +3%"`, `avg: -1.2` → `"avg -1%"`)
still pass unchanged — the fix only changes behavior at the near-zero boundary.

## Blast radius

Single call site inside `legacyScorecardLine` — `legacyScorecardBadge` (the compact table-row
variant) never renders `avg` at all, so it was unaffected. Both of `legacyScorecardLine`'s real
consumers (`legacy-board-columns.tsx`, `LegacyPlayTechnicalsRail.tsx`) just render the returned
string verbatim, so no downstream parsing depends on the old (wrong) format.

## Fix rationale

Pre-round the magnitude via `Math.sign(sc.avg) * Math.round(Math.abs(sc.avg))` (yielding a literal
IEEE `-0` exactly when the rounded magnitude is zero), then derive both the `+`/`""` prefix and the
displayed digits from that single rounded value instead of two independent reads of the raw input.
This mirrors the already-shipped fix pattern at `fmtPct`/`round1` elsewhere in this codebase rather
than inventing a new one. Left `legacyScorecardBadge` untouched (it doesn't render `avg`), and left
the win-rate/CI rounding alone (`Math.round(sc.winRate)` etc. — those are non-negative percentages,
not subject to this bug class).
