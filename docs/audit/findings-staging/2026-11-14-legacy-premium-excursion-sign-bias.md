> **kind:** FINDING

## Night Hawk Legacy's live option-premium excursion % ties toward +Infinity, understating losses — FIXED

**Where:** `premiumExcursionFromLiveState()` in `src/features/nighthawk/lib/play-outcomes.ts` —
computes `premium_mfe_pct`/`premium_mae_pct` (the live-managed OPTION-premium peak/trough
excursion vs entry for a Legacy position, sourced from `discord_live_state`, Phase 1.7 signal
intelligence). Both fields are stored on `NighthawkPlayOutcomeRow` for every Legacy play that has
had a live-sync poll.

**Root cause:** the file's local `round2` helper was a plain
`Math.round(n * 100) / 100`. ECMA-262 `Math.round` ties toward **+Infinity** regardless of sign,
so on a negative value sitting exactly on a 2dp tie, it rounds **toward zero** (understating the
magnitude) instead of away from it. `premium_mae_pct = (premium_trough / entryPremium - 1) * 100`
is the obvious case (a losing position's trough sits below entry, so the raw value is typically
negative) — but `premium_mfe_pct` (the peak-based field) is signed too: a position can be
underwater at BOTH its peak and its trough if it has never traded above its entry premium, so the
same tie-direction bug reaches that branch as well.

Same bug class, same fix, already shipped many times this session (`fmtPct`/`fmtSurprisePct`,
Vector's `pctDist`, this feature's own `adapters.ts`/`cockpit.ts` — PRs #7932/#7933) — this is a
further, previously-unaudited instance in the same neighborhood (`src/features/nighthawk/lib/`),
on a function with its own independent local `round2`.

**Evidence (RED → GREEN, isolated via a scratch patch-diff of the source file, new test
assertions left in place):**
- Brute-force search over realistic cents-denominated entry/trough pairs ($0.05–$20.00) confirmed
  genuine 2dp ties exist in this domain, e.g. entry=$0.32, trough=$0.01 →
  `(0.01/0.32 - 1) * 100 === -96.875` exactly (bit-exact tie, verified in Node). Old
  `round2(-96.875)` → `-96.87` (toward zero); correct round-half-away-from-zero result is
  `-96.88`.
- RED (pre-fix source, new test in place): `premiumExcursionFromLiveState` with
  `entry_premium: 0.32`, `peak_premium: 0.32`, `trough_premium: 0.01` returned
  `premium_mae_pct: -96.87` — test failed.
- GREEN (post-fix): returns `premium_mae_pct: -96.88`. Full file: 37/37 passing
  (`npx tsx --experimental-test-module-mocks --test src/features/nighthawk/lib/play-outcomes.test.ts`).
- `npx tsc --noEmit` clean on Node 20 (`/opt/node20/bin`).

**Fix:** mirrors the established pattern exactly — round the MAGNITUDE first
(`Math.round(Math.abs(n) * 100)`), then reapply the original sign via `Math.sign(n)`.

**Fix rationale:** kept the fix local to this file's own `round2`, the same discipline the earlier
rounds in this session used (e.g. `candidate-r-multiple.ts`, `rank-bucket-analysis.ts`,
`debrief.ts` all carry their own independently-fixed `round2`/magnitude-based rounders rather than
a single shared helper) — the two call sites here (`premium_mfe_pct`/`premium_mae_pct`) are the
only consumers of this file's `round2`.

**Blast radius:** both `premium_mfe_pct` and `premium_mae_pct` are written to
`NighthawkPlayOutcomeRow` on every outcome-sync pass (`resolveOutcome`) and are read back by
`regrade-stuck.ts`. A repo-wide grep for the two field names found no current UI consumer in
`src/features/nighthawk/command-deck/**` yet, so this is a data-correctness fix at the storage
layer ahead of (not yet reached by) display — the same scope discipline the Command Deck sweep
otherwise targets, since a wrong value written to the row today becomes a wrong value displayed
the moment a future PR wires it into a panel.

| **Status** | FIXED |
