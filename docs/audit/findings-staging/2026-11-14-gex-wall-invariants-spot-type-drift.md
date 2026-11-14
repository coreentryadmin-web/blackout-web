> **kind:** FINDING

## `gex-wall-invariants.mjs`'s "byte-for-byte equivalent" `wallsFromStrikeTotals` had an unverified, un-tested parity claim — and a real (if narrow) type-coercion drift — FIXED

**Where:** `scripts/audit/lib/gex-wall-invariants.mjs` (used by `data-validator.mjs`'s
`gex walls match their definition` check, and imported directly by `full-site-deep-audit.mjs`).
Its own module comment says plainly: *"MUST STAY BYTE-FOR-BYTE EQUIVALENT to production's
`wallsFromStrikeTotals` in `src/lib/providers/gex-cross-validation-core.ts`. An audit check that
derives the expected value by a DIFFERENT rule than the code under test is not a check, it is a
second implementation — and the disagreement it reports is its own. That is precisely the bug
this file shipped."* Despite that explicit warning (written after this exact bug class bit this
file once already, on 2026-08-21 — see the file's own history), its test file,
`gex-wall-invariants.test.mjs`, never once imported the real production function it claims to
mirror: every one of its 17 existing assertions only ran the local copy against itself. This is
the same "drift-protection is fictional" shape as `swing-persistence-eval.test.mjs` (#8010) and
`thermal-matrix-validator.mjs` (#8024) from earlier this session.

**Root cause — a real, demonstrable divergence in how `spot` is type-checked:**

The real `wallsFromStrikeTotals` gates side-constraining on a **strict type check**:
`typeof spot === "number" && Number.isFinite(spot) && spot > 0`. If `spot` is anything else —
including a numeric *string* like `"100"` — production treats the call as **unconstrained** and
returns the plain global argmax/argmin.

The audit mirror's `canConstrain`/`wallsFromStrikeTotals` instead ran `spot` through a lenient
local `num()` helper (`Number(v)` with a null/undefined/""-guard), which happily coerces a numeric
*string* into a number and treats it as a valid constraint — accepting a wider set of inputs as
"constrained" than production ever would.

**Concrete repro proving the two disagree** (now a permanent regression test): with
`strikeTotals = { 90: 5e9, 110: 3e9 }` and `spot = "100"` (a string):
- **Real production** (`typeof "100" !== "number"` → unconstrained): picks the strike with the
  larger magnitude overall → `callWall = 90`.
- **Pre-fix mirror** (`num("100")` → `100`, treated as constrained, `strike > 100` required):
  only `110` qualifies → `callWall = 110`.

Two different answers from the same input. No caller observed in this codebase today actually
passes a stringified `spot` — `data-validator.mjs` pre-coerces it through its own `num()` before
calling this module, and `full-site-deep-audit.mjs` passes a JSON-parsed number straight through —
so this specific divergence has not yet produced a wrong verdict in a real run. But the whole
point of a module whose header asserts "MUST STAY BYTE-FOR-BYTE EQUIVALENT" is that a *future*
caller (or a refactor of an existing one) can rely on that claim without re-deriving it — and until
this fix, the claim was false for this one input shape, unverified by any test, and would have
silently started serving wrong verdicts (false PASS/FAIL on `gex walls match their definition`,
in whichever direction the asymmetry happened to point) the moment any caller's `spot` ever
arrived unparsed.

A second, non-behavioral gap closed in the same pass: the mirror parsed each strike/value pair
through the same lenient `num()` helper instead of production's bare `Number(...)`. For every
input exercised by the existing test suite this makes no difference to the returned wall (the
accumulators start at 0 and a null/NaN `g` never beats that threshold either way), so it was not
a live bug — but it was still a second, unforced point of divergence from the function the header
claims to match exactly, so it is fixed too rather than left as a second "probably fine" gap.

**Blast radius:** confined to this one audit-lib module. `data-validator.mjs` and
`full-site-deep-audit.mjs` both import it but neither passes a stringified `spot`, so neither was
observed producing a wrong verdict from this specific gap. No member-facing code touched.

**Fix rationale:** tightened `canConstrain` to the exact production type check
(`typeof spot === "number" && ...`) and `wallsFromStrikeTotals`'s per-entry parsing to production's
bare `Number(...)`, rather than leaving the lenient `num()` coercion as a "probably harmless"
convenience — a module whose entire purpose is standing in for a specific production function
should not quietly accept a wider input contract than that function does.

**Fix:**
- `scripts/audit/lib/gex-wall-invariants.mjs`: `canConstrain` now requires `typeof spot === "number"`
  exactly like production; `wallsFromStrikeTotals` now parses strikes/values with bare `Number(...)`
  instead of the lenient local `num()` helper (kept, still used elsewhere in this module for the
  served wall values, which aren't claimed to mirror a specific production parse).
- `scripts/audit/lib/gex-wall-invariants.test.mjs`: added ORACLE PARITY tests that import the real
  `wallsFromStrikeTotals` directly from `src/lib/providers/gex-cross-validation-core.ts` and assert
  the mirror matches it across every existing fixture, a tied-strike case, and the numeric-string-
  spot repro above, plus a direct `canConstrain` parity check. RED→GREEN proven: reverting the lib
  file to its pre-fix version (`git show origin/main:scripts/audit/lib/gex-wall-invariants.mjs`)
  fails exactly the 2 new tests tied to this bug
  (`npx tsx --experimental-test-module-mocks --test scripts/audit/lib/gex-wall-invariants.test.mjs`
  → 19 pass / 2 fail), restoring the fix returns 21/21 green.
- `npx tsc --noEmit` clean.

| **Status** | FIXED |
|---|---|
