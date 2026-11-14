> **kind:** FINDING

## Night Hawk `TradeOutcomePanel` rendered a bullish "+0%" on a self-declared FLAT close/peak/trough — FIXED

**Where:** `TradeOutcomePanel` in
`src/features/nighthawk/command-deck/TerminalPremiumPanels.tsx` (shared by both 0DTE and Swing via
`PlayTerminal.tsx`'s `PnlPanel` for every premium-terminal CLOSED play — the "Trade outcome" card).

**Context — why this file, now:** round 557 (`PlayTimelinePanel.tsx`'s "now" node, PR #7971)
explicitly flagged this file's remaining un-vetted `>= 0 ?` call sites for a follow-up pass,
naming `TradeOutcomePanel`'s `closePct`/`bestPct`/`worstPct` sign-prefix sites among them. The
three OTHER named sites in this file (`TradeSummaryHero`'s `dollar`/`summary.currentPct`/
`summary.peakPct` color decisions) were already fixed by round 556 (PR #7968,
`pnlToneClass()`) and verified still correct — re-checked here, no regression, no fix needed.
`TradeOutcomePanel`'s sign-prefix sites were the one genuinely still-open item.

**Root cause:** `TradeOutcomePanel` built its own local `+`/`""` sign prefix for all three figures
with a strict two-way check and no neutral case:

```ts
const sign = closePct != null && closePct >= 0 ? "+" : "";
// ...
{closePct != null ? `${sign}${closePct.toFixed(0)}%` : "—"}
// ...
Peak {bestPct >= 0 ? "+" : ""}{bestPct.toFixed(0)}%
// ...
Trough {worstPct >= 0 ? "+" : ""}{worstPct.toFixed(0)}%
```

At exactly `0` this renders a bullish-looking `"+0%"`. That directly contradicts the SAME
component's own verdict banner one line above: `tradeOutcomeDisplay()` (`terminal-display.ts`)
already classifies a closed position with `pnlPct === 0` as a distinct, named `FLAT` state
(`p > 0 ? "WIN" : p < 0 ? "LOSS" : "FLAT"`), rendered as the literal text `FLAT`. A member sees a
banner that says "FLAT" directly above a number that says "+0%" — the same tone-vs-text
contradiction shape round 556/557 fixed (there it was the *color* class disagreeing with correct
text; here the *text itself* carries a false bullish sign, right next to the component's own
honest FLAT verdict).

Confirmed genuinely reachable: `play.pnlPct === 0` / `play.peak === 0` / `play.trough === 0` are
all plain `number | null` fields with no non-zero invariant, and `tradeOutcomeDisplay` treating
`pnlPct === 0` as its own named `FLAT` branch is itself evidence this is an anticipated, real
state (a breakeven/round-trip close), not a hypothetical.

**Blast radius / why this specific fix:** the color class on the Close figure was already correct
— `(closePct ?? 0) > 0 && "nh-deck-pos"` / `(closePct ?? 0) < 0 && "nh-deck-neg"` is a strict
three-way split with no class applied at exactly 0, so no color bug here. Only the TEXT sign
prefix was wrong, on all three figures (Close/Peak/Trough), all built from the same `>= 0 ? "+" :
""` paste. This codebase already has a canonical, already-tested fix for exactly this shape:
`signPct` (`PlayTerminal.tsx`), whose own doc comment names this component ("a losing position's
Peak/Trough chip (TradeOutcomePanel's...)") as one of its intended consumers, and whose existing
test (`play-terminal-signpct.test.ts`) already asserts `signPct(0) === "0%"` (no sign) — and also
fixes a second, pre-existing bug in the same shape (`Math.round` ties toward `+Infinity`, so a
losing position landing on an exact half-percent tie understated its loss vs the mirror-image
gain; `signPct` reapplies the sign after rounding the magnitude). `TradeOutcomePanel`'s inline
reimplementation was the one call site in this file not yet migrated to it — `PlayTerminal.tsx`'s
own non-premium fallback path (lines 958-959) and `formatScorecardHint` already use it.

**Fix:** import `signPct` from `./PlayTerminal` (this file already cross-imports `etClock` from
the same module — an established pattern, not a new circular dependency) and replace all three
local sign-prefix computations with it. `signPct(null) === "—"`, matching the prior null-guard
behavior exactly, so the only observable change is at exactly 0 (and, as a side benefit, at an
exact half-percent tie on a negative value).

**Evidence (RED → GREEN):**
- New test `TerminalPremiumPanels.ssr.test.ts`: `"TradeOutcomePanel: a FLAT (exactly 0)
  close/peak/trough never shows a bullish '+0%' sign prefix"` — renders `TradeOutcomePanel` with
  `status: "CLOSED", pnlPct: 0, peak: 0, trough: 0`.
- RED (pre-fix): `assert.doesNotMatch(html, /\+0%/)` failed —
  `'<div class="nh-deck-outcome__banner is-flat">FLAT</div><div class="nh-deck-outcome__close">+0%</div>'`
  plus `'Peak +0%'`/`'Trough +0%'` — the FLAT banner sat directly beside three bullish "+0%" reads.
- GREEN (post-fix): same test passes; full file `npx tsx --experimental-test-module-mocks --test
  TerminalPremiumPanels.ssr.test.ts` — 11/11 passing (10 pre-existing + 1 new).
- Sibling suites unaffected: `PlayTerminal.ssr.test.ts` + `play-terminal-signpct.test.ts` +
  `terminal-display.test.ts` + `ZeroDteCommandPanel.test.ts` — 74/74 passing (confirms the new
  `signPct` cross-import/re-export introduces no breakage).
- `npx tsc --noEmit` clean (Node 20, `/opt/node20/bin`).
- `npx eslint` clean on both changed files.

| **Status** | FIXED |
