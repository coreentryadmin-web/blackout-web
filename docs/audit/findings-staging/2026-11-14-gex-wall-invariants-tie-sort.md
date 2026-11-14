> **kind:** FINDING

## `gex-wall-invariants.mjs`'s `wallsFromStrikeTotals` didn't sort before scanning — diverges from production on an exact gamma tie — FIXED

| **Status** | FIXED |
|---|---|

**Where:** `scripts/audit/lib/gex-wall-invariants.mjs` (`wallsFromStrikeTotals`), the pure helper
behind `data-validator.mjs`'s/`full-site-deep-audit.mjs`'s GEX-wall definitional check
(`checkWallInvariants`).

**Root cause.** Production's `wallsFromStrikeTotals` (`src/lib/providers/gex-cross-validation-core.ts`)
explicitly sorts `Object.entries(strikeTotals)` **ascending by numeric strike before** the
strict `g > maxPos` / `g < maxNeg` argmax/argmin scan. Its own comment explains why: non-integer-
index string keys (SPX's `"7700.5"` decimal-strike shape) enumerate via `Object.entries()` in
**insertion order**, not numeric order — only canonical integer-index keys (`"100"`) sort
automatically per the JS spec. Without a prior sort, an exact tie between two strikes' net GEX
resolves to whichever one the payload happened to insert first, not to anything about the actual
data — the same tie-flicker bug class `kingFromStrikeTotals` was fixed for. Production's sort
makes the tie-break deterministic: the **lower** strike always wins.

This audit-side copy (`gex-wall-invariants.mjs`) — whose own header literally says it "MUST STAY
BYTE-FOR-BYTE EQUIVALENT to production's `wallsFromStrikeTotals`... An audit check that derives
the expected value by a DIFFERENT rule than the code under test is not a check, it is a second
implementation — and the disagreement it reports is its own. That is precisely the bug this file
shipped." — iterated `Object.entries(strikeTotals || {})` directly with **no sort step at all**,
re-introducing exactly that bug class in its own mirror copy.

**Consequence:** whenever a real payload serves an exact tie on decimal strikes (plausible on
SPX/SPY's 0.5-wide chains — the same key shape production's own comment names), this helper can
pick a different wall than production's deterministic (sorted, lower-strike-wins) choice, through
no fault of production at all — `checkWallInvariants` would then report a confident `fail`
("swapped/stale/off-chain wall") on genuinely healthy, correctly-served data, purely as an
artifact of whatever order the JSON payload's keys happened to arrive in.

**Fix:** sort `Object.entries(strikeTotals || {})` ascending by `Number(strike)` before the scan,
byte-for-byte mirroring production's own sort step and comment rationale.

**Evidence (RED → GREEN):** added a regression test building a tied-gamma payload with the
higher-strike decimal key inserted first (`{"7700.5": 5e9, "7650.5": 5e9, "7800.5": 1e9}` for the
call wall, and the mirror case for the put wall) — pre-fix, `wallsFromStrikeTotals(...).callWall`
returned `7700.5` (the first-inserted key); post-fix it returns `7650.5` (the lower strike),
matching production's deterministic rule. Full suite: `npx tsx --experimental-test-module-mocks
--test scripts/audit/lib/gex-wall-invariants.test.mjs` — 17/17 pass (16 pre-existing + 1 new).

**Blast radius:** only this one pure helper; its two consumers (`data-validator.mjs`,
`full-site-deep-audit.mjs`) call `checkWallInvariants`/`wallsFromStrikeTotals` as black boxes and
need no change.

**Fix rationale:** copy production's exact sort step rather than inventing a different
tie-breaking rule, per this file's own standing discipline that the audit copy must track
production's real definition byte-for-byte.
