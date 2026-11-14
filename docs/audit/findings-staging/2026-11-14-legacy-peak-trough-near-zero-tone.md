> **kind:** FINDING

## Legacy "Stock peak"/"Stock trough" bullets still mismatched tone near zero after the round-556 exact-zero fix — FIXED

| | |
|---|---|
| **Status** | FIXED |
| **Area** | Night Hawk Legacy — `LegacyPlayTechnicalsRail.tsx`, "Stock peak"/"Stock trough" bullets |
| **Severity** | P3 (visual correctness/trust — the printed number was already correct, only the color was wrong) |
| **Found by** | Round 570, repo-wide `toFixed(0\|1)`-adjacent-sign-ternary grep (follow-up to round 569, PR #7982) |

## Root cause

Round 556 (2026-11-14, this same session) fixed the EXACT-zero case for these two bullets: the
"Stock peak" bullet used to decide its tone with a strict `play.stockPeakPct >= 0 ? "up" : "down"`
split (no neutral branch), painting an exactly-flat `0.0%` session-high green. The fix routed it
through the file's own `factorTone` (`>0` up / `<0` down / else muted), matching "Stock trough"'s
existing two-way `< 0 ? "down" : "muted"` shape.

That fix left a narrower, still-open gap: `stockPeakPct`/`stockTroughPct` are already rounded to
**2dp** upstream (`use-legacy-quotes.ts`'s `round2`: `Number(n.toFixed(2))`) — a FINER precision
than this bullet's own `.toFixed(1)` display. So a genuinely reachable near-zero 2dp value (e.g.
`-0.03`, a session high/low barely off entry that has since round-tripped) is **not** caught by
either tone ternary's `>0`/`<0`/`===0` checks (`-0.03` is neither exactly `0` nor does it round to
`0` at the 2dp precision it's already stored at) — but it IS caught by the 1dp DISPLAY rounding:

```tsx
value={`${play.stockPeakPct >= 0 ? "+" : ""}${play.stockPeakPct.toFixed(1)}%`}  // "-0.0%"
tone={factorTone(play.stockPeakPct)}  // -0.03 < 0 -> "down" (red)
```

Native `toFixed` preserves the ORIGINAL sign even once the rounded magnitude is exactly zero
(`(-0.03).toFixed(1) === "-0.0"`, confirmed directly), so the TEXT reads the self-contradictory
`"-0.0%"` while the TONE paints a decisive red "down" arrow on top of it — the identical
contradiction round 556 closed for the exact-zero case, still open for the near-zero one. Same
shape on both bullets (round 556 left "Stock trough" with the exact same vulnerable two-way
`< 0 ? "down" : "muted"` shape it had before).

## Fix

- Switched the TEXT on both bullets to the already-correct shared `fmtPct(n, 1)`
  (`src/lib/fmt-money.ts`, fixed 2026-10-26 — rounds the magnitude first, reapplies sign).
- Added a local `pctToneAt1dp(n)` helper sharing `fmtPct`'s EXACT 1dp rounding (round magnitude,
  reapply `Math.sign`, bucket into `up`/`down`/`muted`), and switched both bullets' tone to it —
  so tone and text can never disagree again, at either the exact-zero or near-zero boundary.

**Disclosed behavior widening, not a silent regression:** "Stock trough" previously had no "up"
branch at all (`< 0 ? "down" : "muted"`) — a genuinely positive trough (a position that never
dipped below a real positive excursion since entry, which is bullish) rendered merely "muted".
`pctToneAt1dp` gives it the same three-way shape "Stock peak" already has via `factorTone`, so a
real positive trough now renders "up" (green) instead of "muted" — a disclosed, intentional
improvement (consistent with the already-established sibling convention), not an accidental
side effect; covered by its own dedicated regression test.

## Evidence

RED → GREEN via file-copy isolation (`git show origin/main:<path>`, never `git stash`):

- Fixture: `(-0.03).toFixed(1) === "-0.0"` confirmed directly.
- RED (pre-fix source swapped back over the fixed worktree copy): 3 of the 7 tests in
  `LegacyPlayTechnicalsRail.ssr.test.ts` fail — the near-zero peak/trough tests (the actual bug
  this PR fixes) AND the "genuinely positive trough renders 'up'" test (expected — the OLD code
  has no "up" branch for trough at all, so this is the disclosed widening, not a false RED). The
  4 pre-existing round-556 tests still pass unaffected.
- GREEN (post-fix): **7/7** pass, including the 4 pre-existing round-556 tests (no regression)
  and 3 new tests for the near-zero boundary + the disclosed trough widening.
- Full `src/features/nighthawk/components/*.test.ts`: **144/144 passing** (Node 20,
  `--experimental-test-module-mocks`).
- `npx tsc --noEmit` clean on Node 20.

## Blast radius

Both bullets in this one file. `factorTone` itself (used elsewhere in this file for integer
scoring-factor `points`, which are never independently truncated — the same raw value feeds both
its text and its tone, so no mismatch is possible there) was left untouched; a new, separate
`pctToneAt1dp` helper was added rather than changing `factorTone`'s own semantics.
