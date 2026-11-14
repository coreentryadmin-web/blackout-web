## Night Hawk Command Deck adapter's peak/trough premium-excursion percent (and the condor
seller-P&L excursion that shares its formula) ties toward +Infinity, understating drawdowns — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Area** | Night Hawk Command Deck adapter layer — `src/features/nighthawk/command-deck/adapters.ts` (pure, display-only TerminalPlay mapping; no gating/commit/management decision touched) |
| **Status** | FIXED (PR, round 536) |
| **Severity** | P3 — display-layer only, no trading/data impact |

### Root cause

`adapters.ts`'s peak/trough-excursion math — `terminalPlayFromZeroDte`'s `peakDisplay`/
`troughDisplay`/`sellerPct` (directional AND condor-seller branches) and `terminalPlayFromHorizon`'s
`peakPctForThesis`/`peakDisplay`/`troughDisplay` for SWING/LEAPS — computed a signed percentage
(`(premium / entry − 1) × 100`, or the condor-seller mirror `((entry − mark) / entry) × 100`) and
rounded it with a plain `Math.round(n * factor) / factor`. ECMA-262's `Math.round` ties toward
+Infinity: `Math.round(0.5) === 1` (correct, rounds away from zero) but `Math.round(-0.5) === -0`
(wrong — rounds TOWARD zero), so a NEGATIVE excursion sitting exactly on a display-precision tie
printed a smaller-looking magnitude than the identical positive excursion would. This is the same
sign-bias rounding-tie bug class fixed ~35 other times this session (candidate-r-multiple.ts,
candidate-forward-grade.ts, rank-bucket-analysis.ts, rank-bucket-analysis-extended.ts,
trade-excursion-graphic.ts, fmt-money.ts's `fmtPct`, etc. — all in this same `nighthawk`
tree) — this file had six more live, un-fixed instances of the identical formula, copy-pasted
across the 0DTE and SWING/LEAPS adapter branches.

This is a pure DISPLAY transform of the already-latched raw premiums (the file's own comment at the
0DTE call site: *"Peak/trough excursion is a DISPLAY transform of the RAW latched premiums the
payload carries ... NOT as signed P&L"*) feeding only `TerminalPlay.peak`/`.trough` (rendered in the
command-deck terminal) and, for swing, `computeSwingThesisHealth`'s round-trip-since-commit check
(a display/narrative input, not a gate) — never a commit/management/gating decision, so it is
squarely the display/record-layer carve-out, not the hard-excluded nighthawk-core decision path.

### Evidence

Verified these are GENUINE bit-exact IEEE-754 ties (not a fabricated/synthetic-only fixture),
reachable with realistic option premiums — cheap/early-stage 0DTE and swing contracts routinely
trade at sub-25-cent prices, where this ratio lands on an exact `.5`-at-precision tie far more often
than it would at a normal multi-dollar entry:

- **0DTE directional (0dp):** `entry_premium=$0.08`, `trough_premium=$0.01` → raw
  `(0.01/0.08 − 1) × 100 === -87.5` exactly. Pre-fix `Math.round(-87.5)` → `-87`; post-fix → `-88`.
- **0DTE condor seller-P&L (1dp):** `entry_premium=$0.64`, mark `$0.76` → raw
  `((0.64 − 0.76) / 0.64) × 100 === -18.75` exactly. Pre-fix → `-18.7`; post-fix → `-18.8`.
- **SWING/LEAPS (1dp):** `entryPremium=$0.16`, `troughPremium=$0.01` → raw
  `(0.01/0.16 − 1) × 100 === -93.75` exactly. Pre-fix → `-93.7`; post-fix → `-93.8`.

Added 3 regression tests to `adapters.test.ts`, each asserting the bit-exact tie value FIRST
(`assert.equal((0.01/0.08 - 1) * 100, -87.5)`, etc.) before asserting the adapter's output — RED
proven via `git stash` isolation of `adapters.ts` alone (test file kept): all 3 new tests failed
with the OLD (understated) values, nothing else in the 168-test file regressed; GREEN after
restoring the fix, same 168/168 pass. `npx tsc --noEmit` clean on Node 20.

### Blast radius

All 6 call sites sharing this exact formula, in one file, fixed together (same root cause, same
copy-pasted pattern — not scope creep):

1. `sellerPct` (condor seller-P&L excursion, both peak and trough use this one function)
2. `peakDisplay` directional branch, `terminalPlayFromZeroDte`
3. `troughDisplay` directional branch, `terminalPlayFromZeroDte`
4. `peakPctForThesis`, `terminalPlayFromHorizon` (feeds `computeSwingThesisHealth`'s round-trip
   check only — a narrative/display input, confirmed not a pillar-scoring input by the file's own
   adjacent comment)
5. `peakDisplay`, `terminalPlayFromHorizon` (SWING/LEAPS)
6. `troughDisplay`, `terminalPlayFromHorizon` (SWING/LEAPS)

Audited but found to need NO change (same file, same formula shape, different inputs that are
structurally always non-negative so the sign-bias bug cannot manifest): `rrFromPlan` (guarded
`target <= stop → null`, so `target − stop` is always positive).

### Fix rationale

Added one local, documented helper, `roundSignSafePct(n, decimals = 0)` —
`(Math.sign(n) * Math.round(Math.abs(n) * factor)) / factor` — and pointed all 6 call sites at it,
rather than inlining the sign-safe expression 6 times (the existing in-repo convention, per
`fmt-money.ts`'s `fmtPct`/`trade-excursion-graphic.ts`/`rank-bucket-analysis.ts`'s own local
helpers, is a documented local helper per file rather than a new cross-file shared module). `decimals`
defaults to 0 to match the 0DTE whole-percent display unchanged; the three 1dp swing/condor call
sites pass `1`. Deliberately left `rrFromPlan` untouched — it has no negative-input branch, so
"fixing" it would be a no-op change with no test to justify it.

### Two leads this round traced and explicitly declined to touch (see PR body for the full trace)

- `src/lib/market-internals.ts`'s `estimateTickFromBreadth` — traced its actual call sites
  (`spx-desk.ts` → `spx-signals.ts`'s `computeSpxConfluence` scoring, AND `nighthawk/cortex/fetch.ts`'s
  Cortex veto-layer fan-out) and confirmed its output feeds a real SPX trade-decision score and the
  nighthawk-core Cortex veto, both hard-excluded. Left unfixed.
- `src/features/nighthawk/lib/debrief-aggregate.ts`'s `gatePublishedMirror` — confirmed this IS
  record-layer (a post-hoc retrospective debrief report, not live decision logic — the file's own
  header: "this module never grades anything itself, so the report is a pure read"), so not
  excluded on SCOPE. But exhaustively verified (brute-force over every reachable 1-decimal
  percentage pair, k1,k2 ∈ [0,1000]/10) that `delta_win_rate_pts`/`delta_unfilled_rate_pts` — a
  difference of two values ALREADY rounded to 1 decimal by `round1` — can NEVER land on a genuine
  bit-exact `.5`-at-1dp tie; zero ties found across the full domain. Unlike this PR's option-premium
  ratios (which routinely hit exact ties because option prices are themselves cent-denominated),
  differencing two already-quantized-to-0.1 numbers structurally cannot produce the floating-point
  coincidence this bug class needs. No live bug exists there — correctly declined rather than
  shipping a fix with a fabricated test fixture.
