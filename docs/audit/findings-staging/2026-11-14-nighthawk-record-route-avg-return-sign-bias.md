## 2026-11-14 — [FINDING, Night Hawk record route] avg_return_pct/avg_return_pct_edge rounded with a sign-biased tie, understating a losing window's average return

> **kind:** FINDING

| Field | Value |
| --- | --- |
| **Title** | `GET /api/market/nighthawk/record`'s `avg_return_pct`, `avg_return_pct_edge`, and `segments.*.avg_return_pct` used the naive tie-toward-+Infinity `Math.round(v * 100) / 100`, the same rounding-tie bug class fixed ~29 times elsewhere this session — here on the member-facing average-return headline itself |
| **Status** | FIXED |

## What broke

`src/app/api/market/nighthawk/record/route.ts` is the member-facing Night Hawk track-record
route. `avg_return_pct` and `avg_return_pct_edge` are the window's average realized return
percentage across resolved plays — `analytics.ts`'s `realizedReturnPct`/`realizedReturnPctEdge`
are direction-signed (`direction === "LONG" ? (close - entry) / entry : (entry - close) / entry`,
times 100), averaged over every resolved play including losers, so the aggregate is **genuinely
signed**: a window with more/larger losers than winners reports a negative average, exactly the
figure a member reads to judge whether the product is net profitable.

The route rounded all three of these fields with plain `Math.round(v * 100) / 100`:

- line 46 (`segmentWire`, `current`/`legacy` segments): `Math.round(seg.avg_return_pct * 100) / 100`
- line 88: `Math.round(metrics.avg_return_pct * 100) / 100`
- line 94: `Math.round(metrics.avg_return_pct_edge * 100) / 100`

`Math.round` ties toward +Infinity (`Math.round(-12.5) === -12` but `Math.round(12.5) === 13`), so
whenever the raw average landed exactly on a 2dp tie (e.g. `-0.125`, an exact binary fraction —
`-0.125 * 100 === -12.5` bit-exact, not a float-residue artifact), a **losing** window's average
rounded to a *smaller* magnitude (`-0.12`) than an identically-sized **winning** window's average
rounded to (`0.13`). The route silently flattered a losing average relative to its mirror-image
winning one, on the single number most directly used to judge the product's net track record.

This is the same bug class this session already fixed ~29 times across the repo (zerodte/record.ts's
own `round2`, fmt-money.ts's `fmtPct`, board.ts's `computeLedgerGrade`, swing's `closed-plays.ts`,
etc.) — this specific route was flagged by a prior round (529) as "not yet checked" and explicitly
called out as "plausibly signed."

## Fix

Added a sign-preserving `round2` helper at the top of `route.ts`, matching the convention already
established across the codebase this session:

```ts
const round2 = (v: number): number => Math.sign(v) * (Math.round(Math.abs(v) * 100) / 100);
```

and switched all three call sites (`segmentWire`'s `avg_return_pct`, and the top-level
`avg_return_pct`/`avg_return_pct_edge`) to use it instead of the naive pattern. `pct` (used for
`win_rate_pct`, `profitable_rate_pct`, Wilson bounds) was deliberately left untouched — every value
it rounds is a rate/probability in `[0, 1]`, never signed, so it carries no instance of this bug.

## Blast radius

Checked every other file a prior round flagged as not-yet-checked for this bug class:

- `src/lib/market-internals.ts` — `estimateTickFromBreadth`'s `Math.round((net / total) * 750)`
  IS genuinely signed (a TICK-like breadth reading, -1000..+1000) but was left unchanged this
  round: fixing it would be a second, independent instance and the task scope is one fix per
  round. Flagged here for a future round rather than silently skipped.
- `src/lib/correctness/flow-anomaly-scope.ts`'s `round2` rounds only skew RATIOS (`callPrem /
  putPrem`, always >= 0 by construction — premiums are non-negative) — not signed, clean.
- `src/features/nighthawk/lib/debrief-aggregate.ts`'s `round1`/`round2` round win-rate
  percentages, shares, and deltas gated to only run when the delta is already known-positive
  (`if (delta > 10)`) or are themselves only computed from `[0,100]` rates before being
  subtracted — `delta_win_rate_pts`/`delta_unfilled_rate_pts` in `gatePublishedMirror` ARE
  genuinely signed (documented "positive means..."), a second real candidate for a future round,
  not touched here to keep this round single-issue.
- `src/features/nighthawk/lib/debrief-persist.ts`'s `round2`, used for `realized_return_pct` in
  `gradeRejectedPlay` (a direction-signed counterfactual return), is a third real candidate —
  also left for a future round.
- `src/features/nighthawk/lib/play-outcomes.ts` and `publish-gates.ts` — no rounding of any
  signed field found (publish-gates.ts does gating-decision math on non-negative distances/ATR
  multiples only).
- `src/features/nighthawk/lib/banger-track-record.ts` — decision/discovery-adjacent file per the
  hard exclusion list; not touched.

## Fix rationale

Fixed the member-facing route (`record/route.ts`) rather than one of the three other real
candidates found during this sweep (`market-internals.ts`, `debrief-aggregate.ts`'s mirror
deltas, `debrief-persist.ts`'s counterfactual return) because it is the most directly
member-visible: `avg_return_pct`/`avg_return_pct_edge` is the headline average-return number on
the Night Hawk track record a member reads directly, whereas the other three feed admin-only
analytics/debrief tooling or a minor breadth proxy. The other three are genuine, named findings
for a follow-up round, not force-fit into this one.

## Verify

```
npx tsx --experimental-test-module-mocks --test src/app/api/market/nighthawk/record/route.test.ts
```

New tests added to `route.test.ts`:
- a source-scan asserting the sign-preserving `round2` pattern is present and the naive
  `Math.round(metrics.avg_return_pct[_edge]? * 100) / 100` / `Math.round(seg.avg_return_pct * 100)
  / 100` patterns are gone — RED against the pre-fix `route.ts` (confirmed via a local
  stash/restore), GREEN after the fix.
- a pure-logic test proving the rounding rule itself is sign-preserving at the exact `-0.125`/
  `0.125` tie (`-0.13`/`0.13`, equal magnitudes) and explicitly naming the pre-fix asymmetric
  behavior (`-0.12`/`0.13`) it replaces.

`npx tsc --noEmit` clean (Node 20, `/opt/node20/bin`).
