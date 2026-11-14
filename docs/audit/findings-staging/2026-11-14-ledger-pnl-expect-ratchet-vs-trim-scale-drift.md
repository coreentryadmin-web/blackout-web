> **kind:** FINDING

# `ledger-pnl-expect.mjs`'s stopped-row mirror ignored the frozen exit policy and used a hardcoded tranche threshold, drifting from production

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (meta-audit tooling — a false-mismatch risk in a production-board validation script, not a product bug) |

## Root cause

`scripts/audit/lib/ledger-pnl-expect.mjs`'s `expectedLedgerPnlPct` is a hand-maintained mirror of
`src/lib/zerodte/marks-math.ts`'s real `reconcileLedgerLivePnlPct` / `directionalClosedDisplayPnlPct`
/ `trimScaleBlendedPnlAtStop`, used by three live-board audit scripts
(`scripts/zerodte-logic-audit.mjs`, `scripts/grid-rth-all-day-audit.mjs`,
`scripts/zerodte-integration-audit.mjs`) to assert every served ledger row's `live_pnl_pct` matches
what production should have computed. It had drifted from production in two ways, both only on the
`closed_reason === "stopped"` branch:

1. **Missing the exit-mode gate entirely.** Production's `directionalClosedDisplayPnlPct` checks
   `exitMode` FIRST: *"Only a row COMMITTED under trim_scale may be credited with banked tranches"*
   — a row frozen under `ratchet` (the default exit mode for C-tier/untiered 0DTE plays, per
   `resolveExitModeForTier`) or with an unknown/legacy policy pins FLAT to the mechanical `-50%`
   stop, banking nothing on the way up. The mirror never read `row.exit_policy_at_commit` at all —
   it unconditionally ran the trim-scale blend math against ANY stopped row whose peak cleared its
   threshold, regardless of which policy the row was actually committed under.
2. **A hardcoded `[25, 50]` tranche-threshold pair that matches none of production's three regime
   tables.** `marks-math.ts`'s real `TRIM_SCALE_TRANCHES` is regime-conditioned: `trend: [40, 80]`,
   `neutral: [20, 50]`, `range: [15, 40]`. The mirror's flat `[25, 50]` is off by 5 points on the
   closest table (`neutral`) and structurally wrong for `trend`/`range` rows, and it never read
   `row.trim_regime` to pick the right one.

Both fields the fix needs — `exit_policy_at_commit` and `trim_regime` — are already present on
every live ledger row (`src/lib/platform/zerodte-service.ts` stamps them at lines 595/597/613/614),
so this was a pure mirror bug, not a missing-data gap.

### Blast radius

One function, one file, three callers (all of which just call `ledgerPnlMatches(row)` on the raw
live board row, so the extra field reads are backward compatible and need no caller change):
`scripts/zerodte-logic-audit.mjs`, `scripts/grid-rth-all-day-audit.mjs`,
`scripts/zerodte-integration-audit.mjs`. The condor branch and the non-stopped directional branch
were already correct and are untouched.

### Why this matters despite being audit-only tooling

A real production row frozen under `ratchet` that peaked past +25% and then stopped out (a common
shape — ratchet is the default for the plays most likely to never reach trim_scale's own tranches)
would report the CORRECT `-50%` on the live board, but this mirror computed a blended, less-negative
"expected" value for it — a false mismatch that would have flagged a healthy production row as
broken the next time any of the three callers ran against a real stopped ratchet row with that peak
shape.

## Fix

- Replaced the flat `TRIM_TRANCHE_PCTS = [25, 50]` with the real regime-conditioned
  `TRIM_SCALE_TRANCHES` table (`trend`/`neutral`/`range`), selected by `row.trim_regime ??
  "neutral"` — same default production uses.
- Added the exit-mode gate: for a stopped row, `row.exit_policy_at_commit !== "trim_scale"` now
  pins flat to `-50` immediately, exactly mirroring `directionalClosedDisplayPnlPct`'s own
  "ratchet/unknown pins to the stop" rule, before ever touching the tranche math.
- Left the condor and non-stopped directional branches untouched — they already matched
  `condorSellerPnlPct`/`pinnedLivePnlPct` exactly.

## Evidence

Added `scripts/audit/lib/ledger-pnl-expect.test.mjs` (none existed before). RED proven against
`git show origin/main:scripts/audit/lib/ledger-pnl-expect.mjs` in isolation (5/8 new tests fail —
a ratchet-mode stopped row with a +60% peak was computed as `8.33` instead of the real `-50`, and
the neutral-regime trim_scale blend used the wrong thresholds). GREEN post-fix, 8/8 pass. Also ran
`node --check` on all three caller scripts to confirm the new field reads don't break anything
syntactically — no caller change was needed.

## Fix rationale

Mirrored production's own two real exported helpers (`directionalClosedDisplayPnlPct`'s stopped
branch, `trimScaleBlendedPnlAtStop`'s regime table) rather than inventing a different
approximation — this file's whole purpose is to catch production drifting from itself, so the
mirror has to track the SAME rules, not a simplified subset of them. `src/lib/zerodte/` itself was
only read for byte-for-byte comparison, never imported or edited (hard-excluded decision-logic
directory).
