> **kind:** FINDING

## `vector-gex-depth-consistency.mjs` was marked "DONE" in a status doc while being 100% fictional (one scenario a literal self-vs-self tautology) — DELETED

**Where:** `scripts/audit/vector-gex-depth-consistency.mjs` (deleted by this PR), claimed complete
in `docs/audit/VECTOR-PHASE2-STATUS.md` ("Summary — All Scripts Complete ✓", item 6: "✓
`vector-gex-depth-consistency.mjs` — DONE") and referenced as the validation script for the
"Wall/GEX Depth Consistency" plan item in `docs/audit/VECTOR-PHASE2-VALIDATION-PLAN.md`.

**Context — why this file, now:** this round's "audit-fiction sweep" was launched after an earlier
round found this exact script and flagged the shape (a validator that CLAIMS live production
checking but is actually fabricated) as a more severe variant of the "fake oracle parity" bug class
from rounds 590-592 — not just unverified, but marked complete/live while entirely fictional. This
entry formally stages that finding and ships the fix (round 593 also separately checked the other
7 scripts the same status doc claims are "DONE"; see companion findings for the additional
instances found).

**Root cause:** the script's own header docstring claims it "Validates depth ladder against
production after #3141 fix" and "Requires live prod access and Polygon chains" — but the actual
body never fetches anything. Every one of its 5 scenarios operates on inline hardcoded literals,
with comments admitting it:

```js
// Scenario 1: Raw BS gamma vs Polygon gamma
// Placeholder: Real implementation fetches live chains from Polygon
// For now, demonstrate the consistency check logic
const scenarios = [
  { ticker: 'SPY', spot: 595, K: 600, T: 1/365, sigma: 0.18, polygonGamma: 0.00042 },
  ...
];
```

The most severe individual case is **Scenario 4 ("Anchor correctness post-#3141")**, which does not
even compute two independent values and compare them — it defines two hardcoded constants set to
the *same literal* and asserts they are close:

```js
const matrixGammaAtSpot = 0.00125;
const ladderSpotGamma = 0.00125; // Should match exactly (or within rounding)

if (Math.abs(matrixGammaAtSpot - ladderSpotGamp) < 1e-6) { ... pass ... }
```

This can structurally **never fail**, regardless of whether the real anchor-application logic in
production (`buildGexDepthLadder`) is correct or broken — it is not testing the anchor at all, it
is testing that `0.00125 === 0.00125`. The other 4 scenarios are weaker variants of the same thing:
hardcoded "ladder" objects, hardcoded "cumulative" arrays, and a hardcoded band object, none ever
touching a real Polygon chain or a real ladder-building function.

**Blast radius:** the script was never wired into `package.json` (no `npm run validate:*` entry), so
it was never part of the automated CI gate — the blast radius is confined to anyone who ran it by
hand, or trusted the status doc's "✓ DONE" claim, and believed Vector's GEX depth ladder had been
live-validated post-#3141 when it had not been touched by this script at all.

**Fix rationale — why deletion, not a rebuild:** checked whether the real check this script claims
to perform is already covered elsewhere before writing a replacement. It is:
`scripts/audit/gex-depth-validate.mjs` (documented in `CLAUDE.md`'s audit-toolkit inventory) already
runs the REAL `buildGexDepthLadder`/`netDollarGammaAt` functions against REAL live Polygon chains
and independently verifies: (1) closed-form BS gamma vs the provider's own gamma, measured RAW
*before* the anchor is applied (its own comment explicitly calls out comparing post-anchor as "a
tautology that reports PASS no matter how wrong the model is" — the exact trap this fictional
script fell into); (2) the ladder's internal shares-vs-gamma self-consistency; (3) a "0 usable
contracts" case reporting SKIP rather than a vacuous PASS. This is a strict superset of what
`vector-gex-depth-consistency.mjs` claimed to check. Rebuilding the fictional script with real data
plumbing would therefore duplicate an existing, already-correct validator for no gain — the honest,
safe fix is deletion plus correcting both docs' claims to point at the real script instead.

**Fix:**
- Deleted `scripts/audit/vector-gex-depth-consistency.mjs`.
- `docs/audit/VECTOR-PHASE2-STATUS.md`: struck through the false "✓ DONE" summary line and the
  UNKNOWN #2 "Wall/GEX Depth Consistency" script reference, both now explicitly pointing at
  `gex-depth-validate.mjs` with a dated correction note.
- `docs/audit/VECTOR-PHASE2-VALIDATION-PLAN.md`: updated both references (the plan-item validation
  script and the "scripts to build" appendix entry) to point at the real existing script instead of
  the now-deleted one.
- No test needed for a deletion + doc correction (no code path exercises the deleted file); verified
  nothing else in the repo imports or shells out to it (`grep -rn vector-gex-depth-consistency` —
  only doc references, now corrected).

| **Status** | FIXED (deleted + docs corrected) |
|---|---|
