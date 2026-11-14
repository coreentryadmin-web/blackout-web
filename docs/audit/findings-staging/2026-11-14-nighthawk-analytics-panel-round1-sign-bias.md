> **kind:** FINDING

## Night Hawk analytics-panel.ts's shared round1 ties toward +Infinity AND leaked a self-contradictory -0 onto the History calendar strip — FIXED

| **Status** | FIXED |
|---|---|
| **Area** | Night Hawk Command Deck — 0DTE session analytics (tier win-rate, P&L curve, History calendar heat-strip) |
| **Files** | `src/features/nighthawk/lib/analytics-panel.ts`, `src/features/nighthawk/components/PlayHistoryCalendar.tsx` |
| **Severity** | P3 — display/trust defect, no trading-decision impact (pure display) |

## Root cause

Two stacked bugs, one feeding the other:

**1. `round1` (analytics-panel.ts) was not sign-safe (class-(a) tie bias).** It was plain
`Math.round(v * 10) / 10`, used for four genuinely bidirectional fields: `winRateByTier`'s
per-tier `avg_pnl_pct`, `sessionPnlCurve`'s `pnl_pct`/`cumulative_pct`, and `dailyPnlByDate`'s
`net_pnl_pct`. `Math.round` ties toward +Infinity (ECMA-262): `Math.round(-27.5) === -27`, not
-28, so a losing tier/session/day sitting exactly on a 1dp tie understated its own loss relative
to the identical-magnitude winning case — the same sign-bias bug class already fixed ~44+ times
this session elsewhere in this exact `lib/` directory (`command-deck/adapters.ts` #7932, the
cockpit Session P&L Tape #7933), but this sibling copy in `analytics-panel.ts` was never swept.

**2. `PlayHistoryCalendar.tsx`'s own `fmtSignedPct` then compounded it with class-(b) (self-
contradictory signed zero).** Even after making `round1` sign-safe, a small negative net
(`|v| < 0.05`, e.g. a real day that nets -0.03%) still correctly produces the numeric value `-0`
(`Math.sign(-0.03) * Math.round(0.3) = -1 * 0 = -0`). The calendar tile's `fmtSignedPct(v)`
checked `v >= 0 ? "+" : ""`, which is `true` for `-0`, so that real net-loss day rendered a
spurious **"+0%"** — directly contradicting the SAME tile's own tone, which was already correctly
`net < 0 ? "down" : ...` (strict).

## Evidence

```js
// (1) round1 tie bias, pre-fix:
Math.round(-27.5) / 10;  // -2.7  (should be -2.8 by symmetric away-from-zero rounding)
Math.round(27.5) / 10;   // 2.8   (the mirror-image positive case already rounds correctly)

// (2) the -0 text bug, independent of (1):
function fmtSignedPct(v) { return `${v >= 0 ? "+" : ""}${v}%`; }
fmtSignedPct(-0);  // "+0%"
```

Live repro: a single graded play with `managed_pnl_pct: -2.75` (an ordinary, realistic 0DTE
return) produced `dailyPnlByDate(...)[0].net_pnl_pct === -2.7` pre-fix; the correct, symmetric
value is `-2.8`.

## Fix

- `round1`: `Math.round(v * 10) / 10` → `Math.sign(v) * (Math.round(Math.abs(v) * 10) / 10)` —
  round by magnitude, reapply sign, the one shared definition every call site in this file already
  goes through (no call-site changes needed).
- `PlayHistoryCalendar.tsx`'s `fmtSignedPct`: `v >= 0` → `v > 0` (strict) — false for both `+0`
  and `-0`, matching the established pattern used across this repo's just-merged siblings.

## Blast radius

`round1` has exactly 4 call sites, all within `analytics-panel.ts` (`winRateByTier`'s
`avg_pnl_pct`/`win_rate_pct`, `sessionPnlCurve`'s `pnl_pct`/`cumulative_pct`,
`dailyPnlByDate`'s `net_pnl_pct`) — fixed once at the shared definition rather than splitting
signed/unsigned call sites (`win_rate_pct` is never negative in practice, since it's a
percentage of a non-negative count, so the fix is a no-op for it and only changes behavior for
the genuinely bidirectional fields). `PlayHistoryCalendar.tsx` is this module's only consumer
of `net_pnl_pct`'s *text* rendering (`PlayHistoryTable.tsx` reads `dailyPnlByDate` only to pass
buckets through, per the finding filed alongside this one for that file's own, independent `-0`
bugs on `managed_pnl_pct`/`move_pct`).

## Test (RED → GREEN proven via file-copy isolation)

Added to `src/features/nighthawk/lib/analytics-panel.test.ts`:
- a single play with `managed_pnl_pct: -2.75` (`*10 = -27.5`, a genuine bit-exact tie) must
  produce `net_pnl_pct === -2.8`, not -2.7.
- a small negative net that rounds to -0 is still classified `tone: "flat"`, never `"up"`.

New file `src/features/nighthawk/components/PlayHistoryCalendar.test.ts` (3 tests):
- a `-0` `net_pnl_pct` bucket renders the tile's visible net as a bare `"0%"`, never `"+0%"`,
  and the tile's own `title` text doesn't assert `"+0%"` either.
- real positive/negative nets still render their true sign.

Pre-fix (each file reverted independently via file-copy, tests kept):
- `analytics-panel.test.ts`: 1/10 fails with the exact tie-bias value (`-2.7` vs expected `-2.8`).
- `PlayHistoryCalendar.test.ts`: 1/3 fails with the exact `"+0%"` contradiction.

Post-fix: both files 100% pass (10/10, 3/3).

`npx tsc --noEmit` clean on Node 20. Full `src/features/nighthawk/{components,lib}/*.test.ts`
suite (1746 tests) run clean after this and the three sibling fixes in this round.
