> **kind:** FINDING

## Night Hawk Command Deck `TradeSummaryHero` painted a missing or flat Current/Peak reading hard bullish green — FIXED

**Where:** `TradeSummaryHero` in `src/features/nighthawk/command-deck/TerminalPremiumPanels.tsx`
(the 0DTE/Legacy/Swing/LEAPS play terminal's persistent hero, rendered across every tab for the
selected play) — the "Current" and "Peak" metric tiles.

| | |
|---|---|
| **Status** | FIXED |

**Root cause:** both tiles decided their color class with a strict two-way split built on a
`?? 0` coalesce, with no neutral branch:

```tsx
// Current tile
dollar != null ? (dollar >= 0 ? "nh-deck-pos" : "nh-deck-neg")
               : (summary.currentPct ?? 0) >= 0 ? "nh-deck-pos" : "nh-deck-neg"

// Peak tile
(summary.peakPct ?? 0) >= 0 ? "nh-deck-pos" : "nh-deck-neg"
```

`summary.currentPct`/`summary.peakPct` come straight from `tradeSummaryDisplay()`
(`terminal-display.ts`): `play.pnlPct ?? null` / `play.peak ?? null`, and `TerminalPlay.pnlPct`/
`.peak` are both typed `number | null` in `types.ts` — genuinely null for a play with no live
tracking yet (e.g. just flagged, not yet ticking), and genuinely exactly `0` for a play whose
live/peak excursion is flat. Both cases hit the exact same `?? 0`-then-`>=0` path and were painted
`nh-deck-pos` (`color: var(--dk-bull)`, confirmed in `globals.css`):

- **Missing (null):** the tile's own TEXT already renders the honest em-dash (`summary.currentPct
  != null ? ... : "—"` / `summary.peakPct != null ? ... : "—"`) — but the color ignored that and
  painted the dash hard bullish via `(null ?? 0) >= 0`.
- **Flat (exactly 0):** the TEXT correctly rounds to a sign-less "0%" (`formatReturnPct`'s own
  `Math.sign(n) * Math.round(Math.abs(n))` gives `0`, no `+`/`-` prefix) — but the color was still
  forced green via `0 >= 0`.

Same bug class and shape as the session's prior fixes (#7945/#7946/#7947/#7948/#7955, and round
554's SpxSniperHeader TICK/ADD pills): text correctly rounds a near-zero/missing value to
flat/dash, color still reads the raw un-rounded sign with no neutral branch.

**Evidence (RED→GREEN, file-copy isolation — `git stash` avoided per sandbox note on shared
`refs/stash` across concurrent-agent worktrees):**
- Copied the pre-fix file content from `origin/main` back over the working file, ran the new
  tests on Node 20 (`npx tsx --experimental-test-module-mocks --test
  TerminalPremiumPanels.ssr.test.ts`): **2 failures** — both new tests found `class="v
  nh-deck-pos"` on the Current tile when the fixture carried `entry/mark/pnlPct/peak: null`, and
  again when it carried `pnlPct/peak: 0`.
- Restored the fixed file, re-ran the same command: **10/10 pass** (8 pre-existing + 2 new).
- `npx tsc --noEmit` clean (Node 20).

**Fix:** extracted one pure, exported helper, `pnlToneClass(n: number | null | undefined)`,
returning `undefined` (no class — falls back to `.nh-deck-trade-hero__metric .v`'s own neutral
`color: var(--dk-text-primary)`, confirmed NOT green in `globals.css`) for `null`/non-finite/`0`,
and `"nh-deck-pos"`/`"nh-deck-neg"` only for a genuinely signed value. This mirrors the convention
this same file's sibling component `PlayLifecycleCard.tsx` already uses one hop away (`n != null
&& n > 0 ? "nh-deck-pos" : n != null && n < 0 ? "nh-deck-neg" : undefined`) — the fix makes
`TradeSummaryHero` consistent with that existing, already-correct sibling rather than inventing a
new convention.

**Blast radius:** both tiles in the one component share the one root cause (the `?? 0 >= 0`
coalesce shape) and are fixed together in this PR — no other call site in the file uses this exact
shape (checked via `grep -n '?? 0.*>= 0' TerminalPremiumPanels.tsx`; the file's other `?? 0`
comparisons at lines 633-634 already use strict `>`/`<` with no `=`, which correctly leaves both
`null` and `0` unclassed — those were not touched, they were already safe). A separate, unrelated
instance of the same bug class was found in a different Legacy file
(`LegacyPlayTechnicalsRail.tsx`, "Stock peak" tone) and is fixed in its own separate PR per the
repo's one-issue-per-PR policy.

**Why this fix and not an alternative:** considered adding a third `"nh-deck-flat"` CSS class
instead of `undefined`, but the tile's own default `.v` color token is already the correct neutral
ink (confirmed in `globals.css`) — adding a new class would be redundant styling for the same
visual result the existing default already gives for free, and would diverge from the
`PlayLifecycleCard.tsx` sibling's established `undefined`-for-neutral convention this fix
deliberately matches instead.
