> **kind:** FINDING

## Admin SPX dashboard "Avg PnL" tile derived tone AND text from the same raw, unrounded DB average — FIXED

| | |
|---|---|
| **Status** | FIXED |
| **Area** | Admin — `AdminSpxDashboard.tsx`, "Avg PnL" `MegaStat` tile (two render sites: `OverviewSection` and the top-level `AdminSpxDashboard` summary grid) |
| **Severity** | P3 (visual correctness/trust, admin-only — the underlying number was always correct, only the displayed text/color/trend were wrong) |
| **Found by** | Round 570, repo-wide `toFixed(0\|1)`-adjacent-sign-ternary grep (follow-up to round 569, PR #7982) |

## Root cause

`avg_pnl_pts` is a plain, **unrounded** Postgres `AVG()` aggregate — `db.ts`'s
`fetchSpxAdminRollups`: `avg_pnl_pts: Number(avgRes.rows[0]?.avg_pnl ?? 0)` — with no `ROUND()` in
the SQL and no rounding anywhere between the DB and the UI. Both render sites built their `"+"/""`
text prefix, their bull/bear **tone**, and (at the first site) their up/down **trend** arrow off
that same raw value, then independently truncated it via `.toFixed(1)` for display:

```tsx
value={`${data.analytics.avg_pnl_pts >= 0 ? "+" : ""}${data.analytics.avg_pnl_pts.toFixed(1)}`}
tone={data.analytics.avg_pnl_pts >= 0 ? "bull" : "bear"}
trend={data.analytics.avg_pnl_pts >= 0 ? "up" : data.analytics.avg_pnl_pts < 0 ? "down" : "flat"}
```

A real admin session whose closed SPX plays roughly cancel out (e.g. `avg_pnl_pts = -0.03`) is a
genuinely reachable value for an average over many trades — native `toFixed` preserves the
ORIGINAL sign even once the rounded magnitude is exactly zero (`(-0.03).toFixed(1) === "-0.0"`,
confirmed directly), so the tile rendered the self-contradictory **"-0.0"** inside a decisive
**"bear" (red)** tone with a **"down"** trend arrow — a flat session reading as a loser. The
mirror case (`+0.03`) renders a stray **"+0.0"** inside a **green "bull"/"up"** tile. The second
render site (`stats.avg_pnl_pts` in the top-level `AdminSpxDashboard` summary grid, same
underlying field) had the identical two-way `>= 0 ? "bull" : "bear"` shape, minus even the
unreachable `trend` "flat" branch (`>= 0 ? "up" : "down"`, no third option at all).

Note the first site's `trend` ternary already LOOKED three-way (`>=0 ? up : <0 ? down : flat`)
but `"flat"` was dead code for any finite input — every real number is either `>= 0` or `< 0`, so
`"flat"` could only ever be reached by `NaN` (`NaN >= 0` and `NaN < 0` are both `false`). The fix
makes `"flat"` actually reachable for the first time: a genuine near-zero average.

## Fix

Added three local pure helpers to `AdminSpxDashboard.tsx` (exported for direct unit testing,
matching this session's established convention in `fmt-money.ts`/`legacy-play-geometry.tsx`):

- `roundedSignedPts1(n)` — rounds the magnitude to 1dp and reapplies `Math.sign`, so a value whose
  magnitude rounds to zero collapses onto a signless `0` rather than preserving `toFixed`'s
  original-sign quirk.
- `fmtSignedPts1(n)` — the signed 1dp text, built from the SAME rounded value.
- `signedPts1Bucket(n)` — `"pos" | "neg" | "neutral"`, matching `fmtSignedPts1`'s exact rounding,
  so tone/trend can never disagree with the text for the same input.

Both render sites now derive text/tone/trend from these three shared helpers instead of the raw
value directly.

**Why a new local helper, not `pctSign`/`fmtPct` (`src/lib/fmt-money.ts`):** this value is in
**points**, not percent — `fmtPct` unconditionally appends a `%` suffix, which would be wrong
here (the UI labels this "Avg PnL"/"... pts", never "...%"). A points-specific formatter was
needed regardless; writing it locally (rather than only a tone-bucket companion to an existing
points formatter) mirrors how `legacy-play-geometry.tsx` added its own local `signedDistanceDollars`/
`signedDistancePct` pair earlier this same session for the one shape no existing shared helper
covered.

## Evidence

- Fixture: `(-0.03).toFixed(1) === "-0.0"` and `(0.03).toFixed(1) === "0.0"` both confirmed
  directly in Node.
- New test file `src/components/admin/AdminSpxDashboard.test.ts`, **14/14 passing**:
  - A "RED proof" section replays the OLD expressions verbatim (`oldAvgPnlRender`, copied from
    the pre-fix source) and confirms they would have rendered the self-contradictory
    `"-0.0"`/bear/down for `-0.03` and the stray `"+0.0"`/bull/up for `0.03`.
  - `roundedSignedPts1`/`fmtSignedPts1`/`signedPts1Bucket` each have their own near-zero,
    genuine-nonzero, and (for the rounding helper) non-finite-input tests.
  - A sweep test asserts `signedPts1Bucket` can never disagree with `fmtSignedPts1`'s own
    rendered sign across a range of magnitudes.
- Full `src/components/admin/*.test.ts`: **95/95 passing** (Node 20,
  `--experimental-test-module-mocks`) — no disturbance to any sibling admin suite.
- `npx tsc --noEmit` clean on Node 20.

## Blast radius

Both "Avg PnL" tiles in `AdminSpxDashboard.tsx` read the SAME underlying `avg_pnl_pts` field (via
two different payload paths — `data.analytics.avg_pnl_pts` and `stats.avg_pnl_pts`, confirmed to
be the identical `SpxAdminAnalytics.avg_pnl_pts` shape), so fixing only one would have left the
other half of the admin dashboard still showing the bug for the same session. No other file reads
`avg_pnl_pts` for display (checked: `calibration.ts`/`confluence-outcomes.ts`'s own same-named
fields are unrelated BIE-lane aggregates, not this SPX rollup).
