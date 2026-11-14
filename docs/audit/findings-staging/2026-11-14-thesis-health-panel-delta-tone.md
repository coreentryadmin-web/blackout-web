> **kind:** FINDING

## 0DTE ThesisHealthPanel delta chip showed a fabricated "+0" painted bullish green for a flat (unchanged-since-commit) conviction index — FIXED

**Where:** `ThesisHealthPanel.tsx` (`src/features/nighthawk/command-deck/`) — the conviction-index
delta chip ("Entry → Current → Δ …"), rendered on the 0DTE Command Panel / Play Terminal's thesis
tab (`PlayTerminal.tsx`, `ZeroDteCommandPanel.tsx` both render this panel).

| | |
|---|---|
| **Status** | FIXED |

**Root cause:** the chip decided BOTH its color and its sign prefix off one strict `>= 0` check,
with no neutral branch:

```tsx
<span className={clsx("d", health.delta >= 0 ? "up" : "dn")}>
  Δ {health.delta >= 0 ? "+" : ""}{health.delta}
</span>
```

`health.delta` (`thesis-health.ts`: `currentIndex - entryIndex`) is genuinely exactly `0` right
after a play commits: `entryIndex` and `currentIndex` are both built from the same commit-time
pillar scores until the first live re-score runs (`entryPillars` is a copy of `pillars` with
`currentScore` swapped back to `commitScore` — identical to `pillars` itself until something has
actually moved). This is not a hypothetical edge — `thesis-health.ts`'s own fallback copy for
exactly this state is `moves.length === 0 ? ["All scored pillars unchanged since commit."]` — the
engine already represents "nothing has changed yet" as a distinct, honestly-labeled state one
field over. The chip ignored that and showed "Δ +0" painted hard bullish green (`.d.up { color:
var(--dk-green) }`, confirmed in `globals.css`) for the identical state the engine itself calls
"unchanged."

Same bug class/shape as this session's prior fixes (#7945/#7946/#7947/#7948/#7955/#7966, #7968,
#7969): a strict `>=0 ? bull : bear` split with no neutral branch, painting a genuinely-flat value
(here, both the color AND the sign prefix) bullish.

**Evidence (RED→GREEN, file-copy isolation):**
- Copied the pre-fix file content from `origin/main` over the working file, ran the new test file
  on Node 20: **1 failure** — a `delta: 0` fixture rendered `class="d up"` and text `"Δ +0"`.
- Restored the fixed file, re-ran: **3/3 pass** (flat case now renders no tone class and bare
  "0"; two non-regression cases confirm a genuinely positive delta still renders "+N"/"up" and a
  genuinely negative delta still renders "-N"/"dn").
- `npx tsc --noEmit` clean (Node 20).

**Fix:** extracted a small local `deltaTone(delta)` helper (`>0` → `"up"` / `<0` → `"dn"` / else →
`undefined`, falling back to `.nh-deck-th-delta .d`'s own unstyled inherited ink — confirmed no
color rule on the bare `.d` class in `globals.css`, so it is not green by default) and changed the
sign-prefix check from `>= 0` to `> 0`, matching the convention `thesis-health.ts`'s own
`deltaPts` logging one function away already uses (`deltaPts !== 0 ? ... deltaPts >= 0 ? "+" ...`
— guarded by `!== 0` before ever reaching the sign check).

**Blast radius:** checked the only other reader of the same payload shape, `SwingThesisHealthPanel.tsx`
— it does not share this code (separate render, no `delta >= 0` pattern), so this fix is scoped to
the one file/one chip. No other call site in `ThesisHealthPanel.tsx` uses this shape.

**Why this fix and not an alternative:** considered leaving the sign prefix at `>= 0` and fixing
only the color, but that would still show the contradictory "Δ +0" text next to a now-correctly-
neutral color — the two have the same root cause (both read the raw, un-guarded `delta` with no
zero case) and the engine's own "unchanged since commit" framing argues for treating zero as
genuinely neutral in both places, not just one.
