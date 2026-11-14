> **kind:** FINDING

## `thermal-matrix-validator.mjs`'s "faithful ports" of `zeroGammaFlip`/`wallsFromStrikeTotals` had drifted from the real production functions — FIXED

**Where:** `scripts/audit/thermal-matrix-validator.mjs` (`npm run validate:thermal-matrix`).
Its own module header says plainly: *"These MUST mirror the server exactly — this validator's
whole point is comparing the server's reported flip/zero_level against an independent recompute,
so any drift here would silently defeat the check rather than catch a real bug."* This script is
not named in any `docs/audit/*STATUS*.md`/`*PLAN*.md` file, so it had never been cross-checked
against its own claim before this round — the "ungoverned script" pattern this round's sweep
targeted (round 594's hypothesis that a script invoked only via `npm run validate:*`, with no
status-doc claim inviting scrutiny, is more likely to have silently drifted).

**Context — why this file, now:** this is the 6th real bug this session's "oracle parity" sweep
has found (after #8010/#8011/#8012 and two earlier rounds), and the first found by picking
candidates specifically because no status/plan doc references them, confirming round 594's
hypothesis rather than refuting it.

**Root cause — two independent drifts in the same "faithful port" block, both now fixed:**

1. **`zeroGammaFlip` was missing the production function's plausibility filter and fallback.**
   The real `zeroGammaFlip` (`src/lib/providers/gex-cross-validation-core.ts:145-202`), when a
   lone per-strike sign crossing exists and lies beyond `FLIP_MAX_DIST_PCT` (12%) of spot, rejects
   it as a thin-far-strike artifact and falls through to a cumulative-sum crossing fallback (itself
   also plausibility-filtered), ultimately returning `null` if nothing plausible exists — the real
   function's own comment documents this was a MEASURED live bug (AMZN vexFlip=102.98 vs
   spot=249.98, 58.8% away). The validator's ported copy had no such filter: whenever ANY raw
   per-strike crossing existed, it returned the crossing nearest spot unconditionally, never
   consulting the cumulative fallback and never returning `null` for this case.
   **Live-shaped repro** (`strikeTotals={50:-10,55:2,90:9,96:2}`, `spot=100`): the real function
   correctly returns `null` (the only per-strike crossing, ~54.17, is 46% from spot; the
   cumulative-sum fallback crossing, ~86.11, is 13.9% away — both beyond the 12% band). The
   pre-fix mirror returned `54.17` — a fabricated, clearly-wrong flip level. In the validator's own
   comparison logic (`reported==null` vs `recomputed=54.17`), this would report a **false FAIL** on
   a production response that was in fact behaving correctly per the exact anti-artifact guard the
   real code was built for — i.e. the validator could not validate the one scenario its own commit
   history exists to handle, and would cry wolf on a healthy server.

2. **`wallsFromStrikeTotals` was missing the production function's deterministic tie-break sort.**
   The real `wallsFromStrikeTotals` (same file, lines 39-101) explicitly sorts `Object.entries()`
   ascending by strike before scanning, with its own comment explaining why: SPX-style decimal
   string keys (`"7700.5"`) enumerate in **insertion order**, not numeric order, so an unsorted
   scan lets an exact gamma tie between two strikes resolve to whichever one the caller happened to
   insert first — not a function of the actual gamma data — "the same flicker-risk bug class
   `kingFromStrikeTotals` was fixed for." The validator's ported copy never sorted.
   **Repro:** `strikeTotals={"710.5":100,"705.5":100,"700.5":-50}` (built with "710.5" inserted
   first), `spot=650`. Real function (sorted, strict `>`): `callWall=705.5` (the lower tied
   strike, deterministically). Pre-fix mirror (unsorted): `callWall=710.5` — the wrong strike,
   picked purely because of object-key insertion order, not the gamma data.

**Blast radius:** confined to this one validator script (no other file imported these inline
copies — confirmed via grep). Both bugs bias the SAME direction: false FAILs on healthy production
responses in the specific edge cases (sparse/banded chains, exact gamma ties) the real production
code was deliberately hardened against. No member-facing code touched or at risk — the drift lived
entirely in an audit tool's own recompute, not in what the server serves.

**Fix rationale:** extracted the three ported functions (`zeroGammaFlip`, `cumulativeGammaFlip`,
`wallsFromStrikeTotals` — the third, `cumulativeGammaFlip`, was already faithful on inspection,
matching the real `cumulativeGammaFlipDetail` except for a disclosed, unavoidable gap: the real
function supports an optional previous-flip hysteresis argument this offline validator has no
access to) out of the script into `scripts/audit/lib/thermal-matrix-mirror.mjs`, so they are
directly unit-testable against the real production source — rather than patching the inline copies
in place, which would leave them untestable and able to drift again silently.

**Fix:**
- New `scripts/audit/lib/thermal-matrix-mirror.mjs`: the three ported functions, with
  `zeroGammaFlip`'s plausibility-filter/fallback restored and `wallsFromStrikeTotals`'s ascending
  sort restored, both matching the real source exactly.
- `scripts/audit/thermal-matrix-validator.mjs`: now imports from the new lib file instead of
  defining the (buggy) inline copies.
- New `scripts/audit/lib/thermal-matrix-mirror.test.mjs`: 9 tests, including ORACLE PARITY cases
  that import the REAL `zeroGammaFlip`/`cumulativeGammaFlip`/`wallsFromStrikeTotals` directly from
  `src/lib/providers/gex-cross-validation-core.ts` and assert the mirror matches them on the two
  repro cases above plus general-case/no-tie/no-spot coverage. RED→GREEN proven: reverting the
  fixed lib file back to the old inline logic (plausibility filter removed, sort removed) fails
  exactly the 3 tests tied to the two bugs (`npx tsx --experimental-test-module-mocks --test
  scripts/audit/lib/thermal-matrix-mirror.test.mjs`), restoring the fix returns 9/9 green.
- `npx tsc --noEmit` clean.

| **Status** | FIXED |
|---|---|
