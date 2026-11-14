## Night Hawk Command Deck cockpit's Session P&L Tape (realizedR/openR/totalR) ties toward
+Infinity, understating a losing session's R-tape — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Area** | Night Hawk Command Deck cockpit header math — `src/features/nighthawk/command-deck/cockpit.ts` (pure, display-only, per the file's own header) |
| **Status** | FIXED (PR, round 536 follow-up) |
| **Severity** | P3 — display-layer only, no trading/data impact |

### Root cause

`cockpit.ts`'s `sessionTape()` sums each contributing play's `pnlPct / R_STOP_ABS_PCT` (the
0DTE −50%-stop-derived "R" unit) into `realizedR` (CLOSED rows) and `openR` (working rows), then
rounds both — and their sum, `totalR` — through the file's local `round1` helper:
`Math.round(n * 10) / 10`. ECMA-262's `Math.round` ties toward +Infinity:
`Math.round(5.5) === 6` (correct, away from zero) but `Math.round(-5.5) === -5` (wrong — toward
zero), so a **negative session R-tape sitting exactly on a 1dp tie understated its own loss**
relative to the identical positive case. Same sign-bias rounding-tie bug class fixed ~36 other
times this session elsewhere in this repo (most recently `adapters.ts`'s peak/trough excursion
math, PR #7932, in this exact same `command-deck` directory), found here as a 7th un-fixed
instance one file over.

The file's own header is explicit: *"COMMAND DECK — cockpit header math (pure, display-only)"*
and *"PURE — no React, no IO — so the whole strip is unit-tested against fixtures"* — `realizedR`/
`openR`/`totalR` feed only the rendered "SESSION P&L TAPE" figure in the cockpit strip, never a
commit/management/gating decision. Squarely the display/record-layer carve-out.

`deployedR`/`limitR` (same `round1` helper, `deployedRisk()`) are sums of `sizingWeight()`
outputs (`0`, `0.5`, or `1` — never negative), so they are unaffected either way; fixing the one
shared `round1` definition is correct for both call sites rather than needing two helpers.

### Evidence

Genuine bit-exact tie, verified before trusting the test: `pnlPct = -27.5` (a perfectly ordinary
percentage for a 0DTE play that hasn't yet reached the −50% stop) → `-27.5 / 50 === -0.55` exactly,
and `-0.55 * 10 === -5.5` exactly — lands precisely on the `round1` tie boundary. Pre-fix
`Math.round(-5.5)` → `-5` → `realizedR = -0.5`; post-fix → `-6` → `realizedR = -0.6`. The
asymmetry is real, not hypothetical: the identical-magnitude WINNING session (`pnlPct = +27.5`)
already rounded correctly to `+0.6` even pre-fix (`Math.round(5.5) === 6`), so a losing session's
R-tape used to print a smaller number than its exact mirror-image winner.

Added 1 regression test to `cockpit.test.ts`, asserting the bit-exact ratio (`-27.5/50 === -0.55`)
and tie boundary (`-0.55*10 === -5.5`) FIRST, then both the losing (`-0.6`) and winning (`+0.6`)
cases. RED proven via `git stash` isolation of `cockpit.ts` alone (test file kept staged): the new
test failed with the old understated `-0.5`, nothing else in the 13-test file regressed; GREEN
after restoring the fix — 13/13 pass. `npx tsc --noEmit` clean on Node 20.

### Blast radius

One shared `round1` definition, two call sites in the same file:

1. `sessionTape()`'s `realizedR`/`openR`/`totalR` — the signed sums this bug actually affects.
2. `deployedRisk()`'s `deployedR`/`limitR` — audited, confirmed always non-negative
   (`sizingWeight` only returns `0`/`0.5`/`1`), so this change is a provable no-op there.

### Fix rationale

Redefined the one local `round1` helper at its shared root (round-by-magnitude, then reapply
sign — `(Math.sign(n) * Math.round(Math.abs(n) * 10)) / 10`) rather than splitting it into a
separate "safe" variant for `sessionTape` only: since the change is a no-op for every
non-negative input, there is no reason to keep two helpers with one of them permanently
unsafe-by-construction. Matches the documented convention this bug class already uses
elsewhere in this session (`fmt-money.ts`'s `fmtPct`, `adapters.ts`'s `roundSignSafePct`,
`rank-bucket-analysis.ts`'s `roundSignSafe2`, etc.).

### Provenance note (sandbox hygiene, not a product finding)

This fix was built in a `git worktree` whose `.git` object store — and therefore its `stash`
ref — is **shared** with every other worktree/session on this sandbox's single clone (not
documented as a distinct hazard from the already-known "concurrent agents share one working
directory" trap in `CLAUDE.md`, but the same underlying cause: one shared `.git`). A
`git stash push -- cockpit.ts` followed shortly by `git stash pop` round-tripped through a
different, concurrently-stashed, UNRELATED change (another session's `GexMatrixShiftBadge.tsx`/
`GexShiftLeadersStrip.tsx`/`shift-math.ts` edit) instead of this session's own stash entry — a
race on the shared stash LIFO stack, not a tooling bug in this fix. Recovered cleanly: the foreign
changes were re-stashed (never discarded) with a clear message, and this session's own fix was
found already recovered and re-stashed by a *different* concurrent session
(`fix/round539-signprefix-sweep`, labeled `recovered-round536-cockpit-fix-do-not-drop-belongs-to-
another-session`) — popped that exact entry to restore this fix intact. No data was lost on
either side. Worth a `CLAUDE.md` addendum for a future round: `git stash` is unsafe across
concurrent worktree sessions on this sandbox; prefer a scratch commit (`git commit --no-verify`
to a throwaway ref, or just committing straight to the branch) over `git stash` when isolating a
change for a RED/GREEN proof.
