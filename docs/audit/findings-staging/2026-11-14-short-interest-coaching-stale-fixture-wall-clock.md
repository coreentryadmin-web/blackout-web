> **kind:** FINDING

# Swing `shortInterestCoaching` test used a hardcoded absolute `as_of` with no `ctx.readMs`, so it aged into "ancient" and started failing on the real wall clock

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (test-only — no production bug; a real production regression was correctly ruled out before this fix) |

## Root cause

`src/lib/swing/play-brief-narrative-coaching.test.ts`'s test `"shortInterestCoaching: renders for
a fresh DTC read"` built its fixture with a hardcoded absolute date and no `ctx.readMs` override:

```ts
ecosystem: {
  ticker: "NRG",
  arsenal: {
    fundamentals: { days_to_cover: 6.1, short_volume_ratio: 0.4, price_target: null, as_of: "2026-09-15" },
  },
},
```

The production function it exercises, `shortInterestCoaching` (`play-brief-narrative-coaching.ts`),
correctly judges staleness via `ctx.readMs ?? Date.now()`:

```ts
if (fundamentalsAncient(fund.as_of, ctx.readMs ?? Date.now())) return null;
```

— with `FUNDAMENTALS_ANCIENT_CEILING_MS = 60 * 24 * 60 * 60 * 1000` (60 days,
`play-brief-absence.ts`). Because the test never set `ctx.readMs`, `shortInterestCoaching` fell
back to the **real wall clock**. The fixture's `as_of: "2026-09-15"` was genuinely fresh when this
test was written, but as real time advanced past 2026-11-14 — exactly 60 days later — the real
`Date.now()` read crossed `FUNDAMENTALS_ANCIENT_CEILING_MS`, `fundamentalsAncient` started
returning `true`, and `shortInterestCoaching` started correctly returning `null` per its own
(unchanged, correct) logic. The test still asserted a non-null `/Short interest/i` match, so it
failed — with zero code change on either side, purely from the passage of real time.

This is the exact `#5351/#5353/#5355`-class bug the production function's own comment names
(`"Same #5351/#5353/#5355-class fix: prefer ctx.readMs over a fresh Date.now() sample."`), and the
very next test in the same file — `"shortInterestCoaching: uses ctx.readMs, not the real wall
clock, to judge DTC-read freshness"` (added 2026-09-21) — already applies the correct pattern with
rolling relative dates. The broken test simply wasn't written with that same discipline.

## Evidence

- Discovered via a `check_run.completed` webhook reporting `verify` CI `failure` on PR #8023
  (an unrelated docs-only PR touching `thermal-wall-divergence-probe.mjs`). Full CI log pulled and
  grepped for the failing test:
  ```
  not ok 13476 - shortInterestCoaching: renders for a fresh DTC read
    error: 'The "string" argument must be of type string. Received type object (null)'
  ```
- **Before assuming this was PR #8023's fault**, reproduced independently against `origin/main`
  directly (`git checkout --detach origin/main`, run the same test file alone) — the failure
  reproduced identically (210 pass / 1 fail) with no relation to #8023's own diff, proving this is
  a pre-existing bug on `main`, not something that PR introduced or needs to fix.
- RED→GREEN, same branch, same file, Node 20:
  - **RED** (before fix): `npx tsx --experimental-test-module-mocks --test
    src/lib/swing/play-brief-narrative-coaching.test.ts` → `# pass 210` / `# fail 1`
    (`shortInterestCoaching: renders for a fresh DTC read` failing).
  - **GREEN** (after fix): same command → `# pass 211` / `# fail 0`.
- `npx tsc --noEmit` clean after the fix.

## Fix rationale

Pin `ctx.readMs` to one day after the fixture's `as_of` (`"2026-09-16T00:00:00.000Z"`), matching
the exact pattern already used by the sibling `readMs` test in the same file and by the
production function's own documented fix class. This makes the test's notion of "now" independent
of the real wall clock, so "renders for a fresh DTC read" stays true regardless of when the suite
actually runs — the same discipline the neighboring test already follows. No production code was
touched; `shortInterestCoaching` and `fundamentalsAncient`/`FUNDAMENTALS_ANCIENT_CEILING_MS` are
correct as they stand and were deliberately left unchanged.

## Blast radius

Single test file, single test. No other call site shares this exact fixture. A broader audit for
the same pattern (hardcoded absolute `as_of`/date fixtures with no `readMs` override, anywhere a
function reads `ctx.readMs ?? Date.now()`) across the swing narrative-coaching test suite is a
reasonable follow-up but out of scope for this single-issue fix.
