> **kind:** FINDING

## Night Hawk PlayHistoryTable printed a self-contradictory "+0%" on a -0 managed P&L / move — FIXED

| **Status** | FIXED |
|---|---|
| **Area** | Night Hawk Command Deck — 0DTE play history table + detail drawer |
| **File** | `src/features/nighthawk/components/PlayHistoryTable.tsx` |
| **Severity** | P3 — display/trust defect, no trading-decision impact (pure display) |

## Root cause

`PlayHistoryTable.tsx` has two local formatters, `fmtSignedPct(v)` (backs the row's "P&L" cell,
fed by `p.managed_pnl_pct`) and `fmtMovePct(v)` (backs the detail drawer's "Underlying move"
field, fed by `p.move_pct`). Both checked the sign prefix with `v >= 0 ? "+" : ""`, which is
`true` for the JS value `-0` (`-0 >= 0` is `true`, even though `Object.is(-0, 0)` is `false`).

Both inputs can genuinely be `-0`:
- `managed_pnl_pct` is `src/lib/zerodte/record.ts`'s `managed.pnl_pct`, which is
  `round2(clampManagedPnlToPeak(exit.pnl_pct, exit.peak_pnl_pct))`, and `round2` there is
  `Math.sign(v) * (Math.round(Math.abs(v) * 100) / 100)` — the standard sign-safe rounding
  pattern, with the same residual `-0` edge case as the other findings filed alongside this one:
  a genuinely negative P&L whose magnitude rounds to exactly 0.00 at 2dp (e.g. a real
  `flat_theta_bleed` scratch exit at -0.003%) produces `-1 * 0 = -0`.
- `move_pct` goes through the same `round2` in `record.ts` (`move_pct: r.move_pct != null ?
  round2(r.move_pct) : null`), with the identical risk for a near-flat intraday move.

So a real scratch-loss row rendered **"+0%"** in the P&L column — directly contradicting this
same file's own `pnlTone(p.managed_pnl_pct)`, which already used strict `v > 0`/`v < 0` and
correctly colored that cell flat (neither green nor red). The text and the color were disagreeing
about the same field's sign.

## Evidence

```js
function fmtSignedPct(v) { return `${v >= 0 ? "+" : ""}${v}%`; }
fmtSignedPct(-0);   // "+0%"  <- the bug
```

Live repro added as a test fixture: a play with `managed_outcome: "flat_scratch"`,
`managed_pnl_pct: -0`, `move_pct: -0` rendered `<td class="... nh-history-pnl is-flat">+0%</td>`
pre-fix — `is-flat` (the correct tone) sitting right next to a "+0%" that asserts a gain.

## Fix

Changed the prefix check from `v >= 0` to `v > 0` (strict) in both `fmtSignedPct` and
`fmtMovePct`. `${v}%` alone was already safe (`-0` stringifies as `"0"`), so this is the minimal
fix, matching the established pattern used across this repo's just-merged siblings
(`LegacyMacroStrip.tsx` #7931 et al.).

`fmtMovePct` was additionally exported (this file already exports several pure helpers —
`commitScoreFor`, `humanizeOutcome` — for the same reason): `move_pct` only renders inside the
row's tap-to-expand detail drawer, which is gated on React `useState` and therefore unreachable
from a static `renderToStaticMarkup` SSR test, so the fix on that formatter is proven directly
against the exported pure function instead.

## Blast radius

Single file, two formatters, each with exactly the call sites named above — no other component
imports or duplicates these helpers (both are explicitly documented in this file as deliberate
duplicates of similarly-named helpers in sibling files, which were swept independently — see the
`VectorBoardScorecard`/`SwingAnalyticsPanel`/`PlayHistoryCalendar` findings filed alongside this
one). `src/lib/zerodte/record.ts`'s `round2` was left unchanged (correct sign-safe rounding;
`-0` is an inherent, cosmetic-only byproduct of `Math.sign(x) * Math.round(...)`, and the display
layer is the right place to absorb it, matching every other sibling instance of this bug class).

## Test (RED → GREEN proven via file-copy isolation)

Added to `src/features/nighthawk/components/PlayHistoryTable.test.ts`:
- a scratch-loss row with `managed_pnl_pct: -0` renders a bare `"0%"` P&L cell, never `"+0%"`.
- real signed P&L values (`+84.2%`, `-48.5%`, pre-existing fixtures) still render correctly.
- `fmtMovePct(-0)` and `fmtMovePct(0)` both return `"0%"`.
- `fmtMovePct(-1.2)`/`fmtMovePct(3.1)` still return the correct signed strings.

Pre-fix (component reverted via file-copy, test kept): 3/22 fail — the P&L-cell assertion with
the exact `"+0%"` contradiction, plus two `TypeError`s (the pre-fix file has no exported
`fmtMovePct`, itself a valid RED signal). Post-fix: 22/22 pass.

`npx tsc --noEmit` clean on Node 20.
