> **kind:** FINDING

## spx-tape-aggressor.mjs hand-copied the production aggressor rule it claimed to mirror, and its "shipped rule" baseline went stale the day the fix it justified shipped — FIXED

| | |
|---|---|
| **Area** | `scripts/audit/spx-tape-aggressor.mjs` (SPX tape aggressor measurement probe) |
| **Severity** | P3 — audit-tooling drift/staleness risk, not a live product bug |
| **Status** | FIXED |

### What's actually wrong

Two compounding issues in the same file, both the "mirror a named production rule with no
real verification" bug class this audit pass is hunting for:

1. **Hand-copied, unverified mirror.** The script's own comment said `/** Mirrors
   ASK_SIDE_BOUGHT_PCT / ASK_SIDE_SOLD_PCT in helix-flow-aggression.ts. */` and then hardcoded
   `BOUGHT_PCT = 60` / `SOLD_PCT = 40` locally, reimplementing the full four-way
   {CALL bought, CALL sold, PUT bought, PUT sold} → {bullish, bearish, bearish, bullish} table by
   hand instead of importing `aggressorSide`/`flowDirection` from the real, shared
   `src/features/helix/lib/helix-flow-aggression.ts`. There was no test file for this script at
   all, so nothing protected the claim from silently drifting if the real constants/table ever
   changed.

2. **Stale comparison baseline.** The script's header and the local `typeOnlyDirection` helper were
   explicitly commented `/** The rule shipping today: option type alone. */` — framing the whole
   probe as measuring a live defect in the SPX "Live tape" factor. That was true when the script
   was written (it is the measurement that justified and shipped **PR #2756**, "Fix SPX tape
   scoring: use aggressor, not type alone," same-day). But PR #2756 **already landed the fix** in
   the identical commit: `src/features/spx/lib/spx-signals.ts`'s "Live tape" factor now imports and
   calls the real `spxTapeSkew`/`spxTapeVerdict` (`src/features/spx/lib/spx-tape-direction.ts`),
   which itself imports the shared `flowDirection`. So `typeOnlyDirection` stopped being "the rule
   shipping today" the moment the fix it measured for shipped — yet the script (and its printed
   output) kept calling it that, meaning a future run's `windows_disagreeing` count would read as
   "the SPX desk still has this directional bug" when it actually means "here is how much would
   regress if PR #2756 were reverted."

### Why this matters

This is exactly the kind of tool CLAUDE.md's audit-toolkit section exists to keep trustworthy: a
probe whose own framing silently stopped describing production the day its fix shipped, with no
import-based protection against the underlying rule drifting further. A future audit session
re-running this script (or reading `docs/audit/0DTE-RESEARCH.md`/`INTENTIONAL-DESIGN.md`-style
docs that might cite it) could misread a nonzero disagreement count as live evidence of a bug that
was fixed over two months ago.

### The fix

- Imported `flowDirection` directly from the real `@/features/helix/lib/helix-flow-aggression`
  instead of hand-copying `ASK_SIDE_BOUGHT_PCT`/`ASK_SIDE_SOLD_PCT` and the four-way table — the
  "aggression-aware" side can no longer drift from production because it now calls production.
- Imported `spxFlowSkew`/`spxTapeVerdict` directly from the real
  `@/features/spx/lib/spx-tape-direction` and used them for the window-verdict comparison's "real
  rule" side, instead of reusing the local `tapeVerdict()` helper (which hardcoded the same
  $250K floor / 1.25x margin production uses) for both sides — only the genuinely-retired
  type-only rule still uses the local `tapeVerdict()` helper, since there is no production
  function left that implements it (PR #2756 removed it).
- Relabeled every "shipped rule" reference (header prose, `typeOnlyDirection`'s comment, console
  output column headers) to say RETIRED / pre-#2756, and added a "STATUS UPDATE (2026-11-14)"
  section to the header documenting exactly when and how the premise changed, so a future reader
  cannot repeat this mistake from the header alone.
- Updated the usage line to `node --import tsx scripts/audit/spx-tape-aggressor.mjs ...` (required
  once the script imports real `@/`-aliased TypeScript modules — the same convention
  `spx-pulse-session-replay.mjs` already documents for the identical reason).

### Evidence

Verified the real imports behave as the old local reimplementation did, on a representative
sample (bought call → bullish, sold call → bearish, bought put → bearish, sold put → bullish,
midpoint → undetermined; skew/verdict aggregation matches), via a scratch script run with
`node --import tsx`. Ran the fixed script live against prod (`--since-hours=1 --limit=5`): module
graph resolves cleanly (the `@/` aliased imports load without error) and the script completes its
normal control flow (reported `HARNESS: no SPX/SPXW prints in the last 1h` for the narrow window
used, i.e. it reached real network/auth logic, not an import-resolution failure).
`node --check` clean. No `.ts` files touched, so `tsc --noEmit` is unaffected.

### Blast radius

One file: `scripts/audit/spx-tape-aggressor.mjs`. No production code touched — this is a read-only
audit probe; the fix only changes where its comparison logic comes from (real imports vs. a hand
copy) and how its own documentation describes the current state of production.

### Fix rationale

Converting the "aggression-aware"/"real rule" side to call the actual production functions
directly (rather than just adding a parity test around the existing hand copy) is the stronger fix
here and was preferred because it eliminates the drift surface entirely rather than merely
detecting it after the fact — consistent with this round's other findings, where "the fix is
still valuable" even when the mirror currently matches production, because unprotected duplication
is the defect, not (necessarily) a present numeric mismatch. The genuinely-retired type-only rule
was deliberately left as a local, frozen historical baseline (there is no live production function
for it to import — PR #2756 removed it), with its comments corrected instead so it is not mistaken
for a currently-shipped rule.
