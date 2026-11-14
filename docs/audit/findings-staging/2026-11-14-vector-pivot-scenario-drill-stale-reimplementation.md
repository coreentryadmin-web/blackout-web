> **kind:** FINDING

## `vector-pivot-scenario-drill.mjs` tested a hand-rolled reimplementation of `effectivePickBias` that had already drifted from production (wrong epsilon, missing `setup` guard) — FIXED

**Where:** `scripts/audit/vector-pivot-scenario-drill.mjs` (Phase 1 offline logic), claimed
complete in `docs/audit/VECTOR-PHASE2-STATUS.md` ("Summary — All Scripts Complete ✓", item 4).

**Context — why this file, now:** part of round 593's sweep of every script this status doc marks
"DONE", triggered by an earlier round finding `vector-gex-depth-consistency.mjs` entirely fictional
despite the same "DONE" claim.

**Root cause:** the script's header comment claimed its local `effectivePickBias` was "the same
logic as in vector-play-candidates.ts" — but it never imported anything from production; it
reimplemented the function inline with its own `PIVOT_PICK_COMMIT_EPS = 0.001` constant and its own
single-argument `play.spot`/`play.gammaFlip` shape. The real production function
(`src/features/vector/lib/vector-pick-effective-bias.ts`) differs in two concrete, checkable ways:

1. **Wrong epsilon**: the real exported `PIVOT_PICK_COMMIT_EPS` is `0.0008`, not `0.001` — the
   script's hardcoded value was off by 25%, so its "committed long/short" scenarios used margins
   (2% above/below flip) wide enough that the drift never showed up in any of the 4 scenarios.
2. **Missing guard**: the real function's FIRST check is `if (play.setup !== "pivot") return
   null;` — a non-pivot play never derives a side from spot/gammaFlip, no matter how far spot has
   moved. The reimplementation never had a `setup` field or check at all, so a non-pivot play with
   raw `bias: "neutral"` would have been silently misclassified by the drill's own logic, and the
   drill could never have caught this because it was only ever comparing its own code to itself —
   not fictional in the "hardcoded hardcoded comparison" sense of the sibling findings, but
   disconnected from the real function it claimed to validate in the same practical way: a passing
   result proved nothing about production.

**Blast radius:** not wired into `package.json` with an `--import tsx` flag needed to import real
`.ts` — confirmed the existing `validate:vector-pivot-scenario` npm script ran plain `node` with no
tsx loader, which is moot for the old version (pure JS reimplementation, no real import) but would
have failed outright had anyone tried to fix the import without also fixing the npm script (fixed
here too).

**Fix rationale:** unlike the sibling tautology findings, this script's offline-logic approach is
legitimate in principle — testing a pure function with hardcoded scenario inputs is normal unit-test
style. The actual defect is narrow: it tests a *copy* instead of the *real function*. The fix is a
direct import, not a rebuild — `effectivePickBias`/`PIVOT_PICK_COMMIT_EPS` are both already exported
from production for exactly this kind of consumption (other real call sites already import them:
`VectorContractPicksCard.tsx`, `use-vector-contract-picks.ts`, `use-vector-actionable-picks.ts`,
`vector-play-candidates.ts`).

**Fix:**
- `scripts/audit/vector-pivot-scenario-drill.mjs`: removed the local reimplementation and hardcoded
  epsilon; imports the real `effectivePickBias`/`PIVOT_PICK_COMMIT_EPS` from
  `src/features/vector/lib/vector-pick-effective-bias.ts`. Scenarios 2-4 now use a margin derived
  from the REAL epsilon (`PIVOT_PICK_COMMIT_EPS * 1.5`) rather than an arbitrary 2%, so the test
  actually exercises the real commit boundary. Added Scenario 5 (non-pivot setup with raw bias
  `"neutral"` must stay `null`) to cover the guard the old reimplementation didn't know existed.
- `package.json`: `validate:vector-pivot-scenario` now runs `node --import tsx ...` (required to
  resolve the real `.ts` import) — this previously ran plain `node`, which would have thrown on the
  new import path without this change.
- `docs/audit/VECTOR-PHASE2-STATUS.md`: corrected the "Pivot Play Scenarios" table and the "Scripts
  delivered" summary line with a dated note; Phase 2 (live RTH validation) is still genuinely
  unimplemented and the correction says so explicitly rather than implying it's covered.

**Evidence (RED → GREEN):**
- GREEN (post-fix): `npm run validate:vector-pivot-scenario` → 5/5 pass, exit 0.
- RED proof the fix actually exercises production (not a second copy of itself): temporarily
  commented out the real function's `if (play.setup !== "pivot") return null;` guard in
  `vector-pick-effective-bias.ts`, re-ran the same command — Scenario 5 failed ("Expected null, got
  long"), exit 1, 4 pass / 1 fail. Reverted the production file (`git checkout --`) and confirmed
  clean/no diff, then re-ran to confirm 5/5 pass again. This is the exact behavior the old
  reimplementation could never have shown, since it never touched the real file at all.

| **Status** | FIXED |
|---|---|
