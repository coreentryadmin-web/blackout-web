> **kind:** FINDING

# `grading-agreement-eval.mjs`'s "record" side read the member-facing ROUNDED `plan_pnl_pct`, manufacturing false win/loss disagreements at the rounding boundary

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (audit-tooling correctness — a false alarm in a mirror/oracle-parity audit, not a production defect) |

## Root cause

`scripts/audit/lib/grading-agreement-eval.mjs`'s `evaluatePlayAgreement` compares two labels for
one graded 0DTE play, pulled off a live `GET /api/market/zerodte/record` payload:

- **`feature_store_label`** — the REAL `labelFromPlanOutcome` (`src/lib/zerodte/feature-store.ts`,
  imported live), which delegates to `record.ts`'s `isZeroDteWin` over a row carrying the play's
  `entry_context`. Because `entry_context` is present, `officialPlanPnlPct` (`record.ts`) reads the
  **RAW, unrounded** `entry_context.executable.plan_pnl_pct` whenever that blob exists — this value
  is stamped straight off the grading engine by `scan.ts`'s `executableBlob` (`plan_pnl_pct:
  execGrade.pnl_pct`), with no rounding applied at write time.
- **`record_label`** (pre-fix) — computed by this module's own hand-rolled
  `isOfficialGraded`/`officialWinLabel`, which read `play.plan_pnl_pct` — the field `record.ts`'s
  `toPlay()` builds as `round2(officialPlanPnlPct(r))` (2-decimal-place display rounding,
  `record.ts:913-914`) before `/record` ever serves it.

For any row whose TRUE official `plan_pnl_pct` sits in `(0, 0.005)` — reachable in practice: a
near-breakeven `time_stop` exit, not a contrived value, since nothing in the grading engine or the
write path rounds or floors that value before it is stored — `round2` sends the *displayed* value
to `0.00` (`round2(v) = sign(v) * round(abs(v)*100)/100`, and `round(abs(v)*100)` is `0` for any
`abs(v) < 0.005`). The pre-fix mirror then computed `0.00 > 0 === false` and called the row a
**loss**, while the real `isZeroDteWin` — reading the same row's raw `entry_context` value directly
— correctly calls it a **win**. The two real production functions actually agree (both read the
same raw number once `entry_context` is available); only the audit's rounded-field proxy for the
"record" side disagreed with itself. This is the identical "a non-faithful call site measures a
path nobody runs" failure shape already documented once in this same file (the NH-R14 two-arg
`labelFromPlanOutcome` false-alarm, see the file's own header comment) — found a second time, one
layer further down, in the same module.

This was never a production bug: every real call site of `isZeroDteWin`/`isGradedZeroDteRow`
(`feature-store.ts`, `calibration-rail-graduation.ts`, `largo/evidence-eval.ts`) passes a row built
from raw DB/`entry_context` data, never the externally-rounded `/record` display field. It was
purely a drift between the audit's hand-rolled "record" proxy and the real functions it claimed to
mirror — precedent: PR #8010 (`swing-persistence-eval.test.mjs`) and PR #8011
(`cortex-condor-oppose-eval.test.mjs`), both earlier this session, for the same "claims oracle
parity but the comparison path silently diverges from the real function" bug class.

## Fix

`evaluatePlayAgreement` now accepts the REAL `isZeroDteWin`/`isGradedZeroDteRow` (imported live
from `record.ts`, never reimplemented — same discipline as the existing `labelFromPlanOutcome`
parameter) and calls them over a row that carries `entry_context`, so the "record" side reads the
exact same raw executable value the "feature-store" side already does, instead of the rounded
display field. `outcome-grading-audit.mjs` (the live caller) now imports and passes both. The old
`isOfficialGraded`/`officialWinLabel` helpers are kept (marked deprecated-fallback in their
doc-comments) only as the degenerate path for a caller that doesn't supply the real functions, and
are still unit-tested as exactly that — a documented historical behavior, not the live path anymore.

## Evidence (RED → GREEN)

New regression test in `scripts/audit/lib/grading-agreement-eval.test.mjs`, using the concrete
boundary value `plan_pnl_pct: 0.0031` inside `entry_context.executable` (realistic: unrounded
engine output) against a displayed `play.plan_pnl_pct: 0` (what `/record`'s `toPlay()` would have
served):

- RED (pre-fix `grading-agreement-eval.mjs`, verified by swapping in `origin/main`'s copy of the
  file via `git show origin/main:... > file.bak` — never `git stash`, which is shared across
  concurrent worktrees in this sandbox): `record_label` computed `'loss'`, `agree` computed
  `false` — `AssertionError: 'loss' !== 'win'`.
- GREEN (post-fix): `feature_store_label === 'win'`, `record_label === 'win'`, `both_graded ===
  true`, `agree === true`.

Ran on Node 20 (`npx tsx --experimental-test-module-mocks --test
scripts/audit/lib/grading-agreement-eval.test.mjs`): 9/9 pass post-fix (was 8/9 pre-fix, the new
test being the one failure). `npx tsc --noEmit` clean (no `.ts` production files touched — this
fix is confined to `scripts/audit/lib/grading-agreement-eval.mjs`,
`scripts/audit/outcome-grading-audit.mjs`, and the test file).

## Blast radius

Only `outcome-grading-audit.mjs` calls `evaluatePlayAgreement` in this repo (grepped); no other
script imports `isOfficialGraded`/`officialWinLabel`. No production (`src/`) code changed.
