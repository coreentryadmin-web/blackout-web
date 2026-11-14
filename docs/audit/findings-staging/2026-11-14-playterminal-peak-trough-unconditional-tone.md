> **kind:** FINDING

## PlayTerminal's non-premium PnL-tab Peak/Trough chips hardcoded their tone with NO sign check at all — FIXED

**Where:** `PnlPanel` in `src/features/nighthawk/command-deck/PlayTerminal.tsx` (the `!premium`
fallback render path mounted on the PnL tab — reachable only for the `LEAPS` horizon; `ZERO_DTE`/
`SWING` divert to `ZeroDteCommandPanel`, `LEGACY` diverts to `LegacyPlayDetailPanel` before the tab
bar is ever reached).

**Status:** FIXED, PR follows this finding in the same branch.

### Root cause

Unlike every other tone-colored value in this same file (`pnlPct`, `stockMovePct`,
`stockChangePct`, `legacyPrimaryPnlPct`, `exec`, `rrRatio` — all gated through a `clsx(x > 0 &&
"nh-deck-pos", x < 0 && "nh-deck-neg")` shape), the Peak/Trough grid row had **no condition at
all**:

```tsx
{has && !premium && <div><span className="k">Peak</span><span className="v nh-deck-pos">{signPct(play.peak)}</span></div>}
{has && !premium && <div><span className="k">Trough</span><span className="v nh-deck-neg">{signPct(play.trough)}</span></div>}
```

Peak was hardcoded green, Trough hardcoded red, regardless of sign — found while round 558 (PR
#7972) traced `signPct()`'s other call sites for its own fix.

`play.peak`/`play.trough` are NOT sign-guaranteed. `latchLiveExcursion`
(`src/features/nighthawk/command-deck/use-live-marks.ts:176-180`), which seeds/advances both
fields client-side between board polls:

```ts
const peak =
  pnl == null ? play.peak ?? null : play.peak == null ? pnl : Math.max(play.peak, pnl);
const trough =
  pnl == null ? play.trough ?? null : play.trough == null ? pnl : Math.min(play.trough, pnl);
```

When no server-latched extreme exists yet (`play.peak == null`/`play.trough == null` — true for
any position before its first persisted board-poll latch), `peak`/`trough` are seeded directly
from the live P&L itself with no floor/ceiling at zero. A position whose first-ever observed
excursion is already negative gets a genuinely negative `peak` (would still render hard green);
one whose first-ever observed excursion is already positive gets a genuinely positive `trough`
(would still render hard red). This is a strictly worse instance of the tone-mismatch bug class
than the usual "has a sign check but no flat branch" shape (round 554/#7972's shape) — here there
was no sign check whatsoever.

### Fix

Reused `pnlToneClass()` (`TerminalPremiumPanels.tsx`, shipped this same session in PR #7972) —
`(n) => n == null || !Number.isFinite(n) || n === 0 ? undefined : n > 0 ? "nh-deck-pos" :
"nh-deck-neg"` — instead of re-deriving a fourth sign-aware ternary in this file:

```tsx
<span className={clsx("v", pnlToneClass(play.peak))}>{signPct(play.peak)}</span>
<span className={clsx("v", pnlToneClass(play.trough))}>{signPct(play.trough)}</span>
```

A null/zero Peak or Trough now renders neutral (no color class, falls back to the grid's default
ink) rather than a fabricated color — same neutral-for-null-or-zero convention already established
by `PlayLifecycleCard.tsx` and `pnlToneClass` itself.

### Evidence

New regression tests in `PlayTerminal.ssr.test.ts` (RED against the pre-fix code via a
`git show origin/main:<path>` file-copy, confirmed GREEN after the fix, confirmed GREEN on the
unmodified file):
- negative Peak (`peak: -12`) renders `nh-deck-neg`, never the old hardcoded `nh-deck-pos`.
- positive Trough (`trough: 5`) renders `nh-deck-pos`, never the old hardcoded `nh-deck-neg`.
- null Peak/Trough render neutral (`class="v">—`), never a fabricated color.

Full scoped suite (`PlayTerminal.ssr.test.ts`, 40 tests) GREEN post-fix on Node 20
(`--experimental-test-module-mocks`); `npx tsc --noEmit` clean.

### Blast radius

**Not fixed in this PR, flagged for a follow-up** — the identical unconditional shape (hardcoded
`nh-deck-pos` on Peak with no condition, and the same Peak/Trough pair with no condition) also
exists in `src/features/nighthawk/command-deck/ZeroDteCommandPanel.tsx` (lines ~277, ~428/434),
the sibling "Terminal v2" detail view used by `ZERO_DTE`/`SWING` plays. Those plays reach the SAME
`latchLiveExcursion` seeding path via `overlayLiveMarks`, so the reachability argument above
applies there too. Left out of this PR to keep it single-issue/small per the repo's issue-handling
policy — recommend a dedicated follow-up round fix it the same way (reuse `pnlToneClass`).

Everything else coloring `play.peak`/`play.trough` in this repo already carries a sign check
(`CommandDeck.tsx:818-819/832-833/857-858/876-877/897-898`, `LegacyPlayDetailPanel.tsx:89-90`) —
swept via `grep -rn 'nh-deck-pos\|nh-deck-neg' src --include="*.tsx"` and confirmed each remaining
hit is either already sign-gated or a legitimate fixed-semantic color (e.g. `legacy-play-geometry.
tsx`'s Stop/Target level chips, which are colored by their FIXED plan role — stop is always the
risk line, target is always the goal — not by the sign of a P&L value, so hardcoding there is
correct, not a bug).
