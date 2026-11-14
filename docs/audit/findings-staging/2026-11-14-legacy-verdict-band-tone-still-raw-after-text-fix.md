> **kind:** FINDING

## Legacy verdict-band / header-stream P&L tone still derived from the RAW value after the text itself was fixed — FIXED

**Where:** the same three render sites `2026-11-14-legacy-verdict-band-signed-zero.md` (this
same day, this toolkit's own earlier-this-session fix) already migrated to the sign-safe
`fmtPct` for TEXT:
- `LegacyPlayDetailPanel.tsx` — the verdict-band `movePct`/`sinceFlagPct`/`dayChg` branches.
- `PlayTerminal.tsx` — the Legacy header "LIVE" stream's identical three branches
  (`legacyPrimaryPnlPct(play)`, `play.stockMovePct` for WATCH/SKIP, `play.stockChangePct`),
  rendered right above the panel above on the same single-panel Legacy view.

**Root cause:** that earlier fix replaced the manual `{sign}{n.toFixed(1)}%` TEXT construction
with `fmtPct(n, 1)` (which rounds the magnitude first and reapplies `Math.sign`, so a value whose
magnitude rounds to zero now renders a bare `"0.0%"` instead of the self-contradictory `"-0.0%"`).
But it left the TONE class — the `clsx(...)` wrapping each span — reading the same RAW,
pre-rounding value it always had:

```tsx
<span className={clsx(legacyPrimaryPnlPct(play)! > 0 ? "nh-deck-pos" : legacyPrimaryPnlPct(play)! < 0 ? "nh-deck-neg" : "")}>
  {" "}{fmtPct(legacyPrimaryPnlPct(play), 1)} from entry
</span>
```

For `legacyPrimaryPnlPct(play) === -0.03`: `fmtPct` correctly renders the TEXT as flat `"0.0%"`,
but `-0.03 < 0` is still `true`, so the tone ternary still painted a decisive `nh-deck-neg` (red)
badge — reintroducing the EXACT bug class the text fix just closed, one layer up. A position
reading "0.0% from entry" rendered inside a red badge is just as self-contradictory as the
original `"-0.0%"` text was; fixing only the text half-closed the gap. Same shape on all three
branches in both files (`movePct`/`sinceFlagPct`/`dayChg` in `LegacyPlayDetailPanel.tsx`;
`legacyPrimaryPnlPct(play)`/`play.stockMovePct`/`play.stockChangePct` in `PlayTerminal.tsx`), and
the bug is doubled per Legacy play since both components render vertically stacked on the same
single-panel view.

**Found by:** round 570's repo-wide grep for `toFixed(0|1)` adjacent to an unguarded raw
`>=0`/`>0`/`<0` tone ternary (follow-up to round 569's Meridian `evidenceNet` fix, PR #7982,
which asked for exactly this sweep). Checking the earlier `legacy-verdict-band-signed-zero.md`
fix's OWN diff surfaced that it only migrated the text half of the pattern, not the tone half —
the same "fixed the display, forgot the color" shape this toolkit has now hit on both sides
independently (text-fixed-tone-stale here; tone-fixed-but-no-neutral-branch in the Meridian/
CommandDeck/AdminSpxDashboard instances this round also surveyed, see the PR body for the
follow-up candidate list).

**Evidence (RED → GREEN, file-copy isolation via `git show origin/main:<path>`, never `git
stash` — this sandbox's `refs/stash` is shared across concurrent worktrees):**
- Fixture: `(-0.03).toFixed(1) === "-0.0"` (native sign preservation) and
  `fmtPct(-0.03, 1) === "0.0%"` (the already-correct text) are both confirmed directly.
- RED (pre-fix `PlayTerminal.tsx`/`LegacyPlayDetailPanel.tsx`, swapped in from `origin/main` over
  the fixed worktree copies): 3 of the new tone-checking tests in
  `PlayTerminal.ssr.test.ts` fail — a Legacy OPEN play with `pnlPct: -0.03` paints
  `nh-deck-neg` around text that reads "0.0% from entry" in BOTH render sites; the WATCH
  "Since flag" branch and the "today" branch show the identical defect. All 40 other tests in
  the file (including the pre-existing text-only RED/GREEN pair from the earlier fix) still
  pass — this is a narrowly-targeted, additive regression, not a re-break of the earlier fix.
- GREEN (post-fix): all 43/43 tests in `PlayTerminal.ssr.test.ts` pass, including a new test that
  a genuine `-5.2%` (well clear of the zero-rounding boundary) still paints `nh-deck-neg` — the
  fix narrows the false-positive, it doesn't neuter real signal.
- `src/lib/fmt-money.test.ts`: 27/27 pass (6 new `pctSign` tests, incl. one that sweeps every
  sign/digit combination and asserts `pctSign` and `fmtPct` can never disagree).
- `src/features/nighthawk/command-deck/legacy-play-geometry.test.ts`: 16/16 pass (4 new tests for
  the companion `roundedSigned1dp` helper added in a sibling fix this same round).
- Every `*.test.ts` under `src/features/nighthawk/command-deck/` plus `src/lib/fmt-money.test.ts`:
  **585/585 passing** (Node 20, `--experimental-test-module-mocks`).
- `npx tsc --noEmit` clean on Node 20.

**Fix:** added `pctSign(n, digits = 1): "pos" | "neg" | "neutral"` to `src/lib/fmt-money.ts`,
sharing `fmtPct`'s EXACT rounding math (round magnitude, reapply `Math.sign`), so a tone decision
derived from `pctSign` can never disagree with what `fmtPct` renders for the identical value.
Switched all three tone ternaries in both files from the raw value to `pctSign(...)`.

**Fix rationale — why a new shared helper in `fmt-money.ts`, not a local one:** `fmtPct` already
lives there and is imported by both affected files (plus `BieStructureLadder.tsx`, checked and
confirmed to have no adjacent tone ternary — safe, no fix needed there); a companion function
next to it is the natural, minimal-surface-area place to guarantee the two can never drift apart,
rather than duplicating the rounding formula locally in each component (which is exactly how this
gap opened in the first place — the text fix migrated to the shared helper, the tone fix did
not). `TerminalPremiumPanels.tsx`'s existing `pnlToneClass` helper was considered and NOT reused:
it only special-cases an EXACT `=== 0`/null (a different, already-fixed bug — round 556's
`TradeSummaryHero` null/exact-zero defect), not a value that merely ROUNDS to zero at display
precision, so it would not have closed this gap.

**Blast radius:** both files, all three branches each (6 call sites total) — see root cause above
for why both files needed the identical fix together (same value rendered twice, vertically
stacked, on every Legacy play). `BieStructureLadder.tsx`'s own `fmtPct` usage was audited and
found to have no adjacent tone/color class at all — plain text, no mismatch possible, no fix
needed.

| **Status** | FIXED |
|---|---|
| **Area** | Night Hawk Legacy — command-deck header stream + verdict band |
| **Severity** | P3 (visual correctness/trust — a flat position rendering a decisive red/green badge, not a data-correctness bug; the printed NUMBER was already correct) |
| **Found by** | Round 570, repo-wide `toFixed(0\|1)`-adjacent-sign-ternary grep (follow-up to round 569, PR #7982) |
