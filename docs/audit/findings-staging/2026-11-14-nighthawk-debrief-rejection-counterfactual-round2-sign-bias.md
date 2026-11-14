## 2026-11-14 — [FINDING, nighthawk debrief] debrief-persist.ts's gradeRejectedPlay round2 ties toward +Infinity, understating a blocked play's counterfactual LOSS vs an identical-magnitude counterfactual WIN

> **kind:** FINDING

| Field | Value |
| --- | --- |
| **Title** | `debrief-persist.ts`'s local `round2` had the same sign-bias rounding-tie bug fixed ~32 other times this session, here applied to `realized_return_pct` — the counterfactual return `debrief-aggregate.ts` compares directly against the published record's win/loss distribution |
| **Status** | FIXED |

## What broke

`src/features/nighthawk/lib/debrief-persist.ts` defined its own
`round2 = (v) => Math.round(v * 100) / 100` and used it to compute
`realized_return_pct` on `gradeRejectedPlay` — the counterfactual direction-aware percent return
("what the publish-gate-blocked play would have realized, close vs published entry mid") that
`docs/audit/0DTE-RESEARCH.md`'s "blocked_value" comparison and `debrief-aggregate.ts`'s
`gatePublishedMirror` read to argue whether a gate is correctly screening losers or discarding
winners.

`Math.round` breaks an exact `.5` tie toward **+Infinity** per ECMA-262 (`Math.round(12.5) === 13`
but `Math.round(-12.5) === -12`), which is harmless for an unsigned magnitude but biased this
genuinely signed value: a counterfactual **win** on an exact 2dp tie rounded correctly (away from
zero), while the mirror-image **loss** of identical magnitude rounded toward zero, understating it
by one cent. Concretely (verified bit-exact, not a float-residue artifact):

```
mid = 32, close = 33 (LONG, win):  raw = (33-32)/32*100 = +3.125 → round2 = 3.13  (correct)
mid = 32, close = 31 (LONG, loss): raw = (31-32)/32*100 = -3.125 → round2 = -3.12 (should be -3.13)
```

This is the same bug class this session has fixed ~32 times elsewhere (P&L%, delta, return%
rounding toward +Infinity regardless of sign). Here it specifically corrupts a cross-cohort
comparison: `gradeRejectedPlay`'s own in-code comment (the `would_have_won` assignment, added
2026-08-06 after a prior measurement artifact) already documents that this counterfactual return
is deliberately scored under the SAME predicate as the published record so the two cohorts can be
compared honestly — a one-cent asymmetric understatement of every tied loss (and none of the tied
wins) systematically nudges the blocked-cohort's realized-return distribution to look slightly
better than it really is, in the exact direction that would again read as "the gate discarded
value" rather than "the gate correctly screened a loser."

## Fix

Changed the local `round2` to the sign-safe form already standard across this session's fixes:
`Math.sign(v) * Math.round(Math.abs(v) * 100) / 100`. Added an explanatory code comment at the
definition site (the WHY, since this is non-obvious). Kept it local rather than importing a shared
helper — this file has no existing shared-rounding import, and the fix is a one-line change, same
discipline as the sibling `closed-plays.ts` finding this session.

## Blast radius

Grepped for other `realized_return_pct` consumers/producers: `debrief-persist.ts` is the only
writer (repo-wide `grep -rln "realized_return_pct" src`), so there is no duplicated rounding logic
elsewhere to fix in the same PR. `entryPremium`/`premium_peak`/`premium_trough` in the sibling
`play-outcomes.ts` file use the SAME `round2` name but are unsigned premiums (never a negative
input in practice) — not affected by this bug and intentionally left untouched (scope discipline:
fix the signed call site, not every `round2`-named function in the codebase).

## Verify

```
npx tsx --experimental-test-module-mocks --test src/features/nighthawk/lib/debrief-persist.test.ts
```

New test: `gradeRejectedPlay: realized_return_pct ties round SYMMETRICALLY, not biased toward zero
on a loss` — RED pre-fix (`-3.12 !== -3.13`, confirmed via `git stash` isolation), GREEN post-fix,
13/13 passing in the file. Sibling `debrief-aggregate.test.ts` (110/110), `debrief.test.ts`,
`play-outcomes.test.ts` all pass unchanged. `npx tsc --noEmit` clean.

Full `npm test` was not run this round — this sandbox had multiple other concurrent audit rounds
(527/528/529/...) running full-suite `tsx --test` processes simultaneously, so a full-suite number
here would not be trustworthy evidence (per this repo's own CLAUDE.md guidance on sandbox CPU
contention); relying on scoped test-file + `tsc --noEmit` evidence instead, disclosed here and in
the PR body.
