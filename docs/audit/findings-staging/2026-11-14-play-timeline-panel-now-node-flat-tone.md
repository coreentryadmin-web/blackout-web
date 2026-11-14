> **kind:** FINDING

## PlayTimelinePanel's live "now" timeline node painted a flat (exactly 0%) P&L bullish green — FIXED

**Where:** `PlayTimelinePanel.tsx` (`src/features/nighthawk/command-deck/`) — the vertical
lifecycle-replay timeline rendered inside `ZeroDteCommandPanel.tsx`'s Trade Lifecycle tab. That
panel's own file comment ("already routes ZERO_DTE/SWING to ZeroDteCommandPanel") and its import
of `SwingThesisHealthPanel` confirm it renders for **both** 0DTE and Night Hawk Swings positions —
so this is a live Swing-visible bug, not an exclusively-0DTE one.

| | |
|---|---|
| **Status** | FIXED |

**Root cause:** `eventTone()` decided the color of a "now"/"milestone" timeline node off one
strict two-way split with no flat/neutral branch:

```tsx
function eventTone(event: PlayTimelineEvent): string {
  if (event.kind === "stop") return "stop";
  if (event.kind === "milestone" || event.kind === "now") {
    return (event.pnlPct ?? 0) >= 0 ? "up" : "dn";
  }
  ...
}
```

The "now" node's `pnlPct` is a still-open play's live P&L (`play-timeline.ts`, pushed whenever it
is a finite number — `input.pnlPct != null && Number.isFinite(input.pnlPct)` — which is true for a
genuine `0`, not just a positive or negative figure). A play sitting at exactly breakeven right
after commit, before the underlying has moved, is a routine state, not an edge case. The node's
own **label** already renders this correctly: `formatSignedPct(0)` returns bare `"0%"` (its sign
check is the strict `n > 0`, so no fabricated "+0%"). But the **tone** class used the raw,
un-guarded `>= 0` check, so that same honestly-flat "0%" label was wrapped in the `up` CSS class —
`.nh-deck-timeline-body.up .nh-deck-timeline-label{color:var(--dk-green-hi)}` (`--dk-green-hi` is
literally `var(--dk-bull)`, confirmed in `globals.css`) — painting a flat reading hard bullish
green. Reproduced live: a fresh OPEN SWING play with `pnlPct: 0` renders
`<div class="nh-deck-timeline-body up"><div class="...label">0%</div><div class="...detail">Live</div></div>`.

Same bug class/shape as this session's prior fixes (#7945/#7946/#7947/#7948/#7955/#7966/#7968/
#7969/#7970): a strict `>=0 ? bull : bear` split with no neutral branch, painting a genuinely-flat
value bullish.

**Evidence (RED→GREEN, file-copy isolation):**
- Copied the pre-fix file content from `origin/main`, wrote a fixture rendering an OPEN SWING play
  with `pnlPct: 0` and ran the new test file on Node 20: **1/3 failures** — the flat case rendered
  `class="nh-deck-timeline-body up"` (two non-regression cases, genuinely `+12%`/`-8%`, already
  passed, confirming the test harness itself is sound and not just tautologically green).
- Restored the fixed file + new CSS rule, re-ran: **3/3 pass** — the flat case now carries neither
  `up` nor `dn`; genuine up/down cases are unchanged.
- `npx tsc --noEmit` clean (Node 20).
- Also ran the full sibling suite (`PlayTimelinePanel.ssr.test.ts`,
  `ZeroDteCommandPanel.test.ts`, `SwingCockpitStrip.ssr.test.ts`): 21/21 pass, no regression.

**Fix:** split `eventTone()`'s "now"/"milestone" branch into three cases — `pnlPct == null` →
`"neutral"` (defensive; a reconstructed "doubled"-exit milestone's `exit_pnl_pct` could in theory
be missing), `pnlPct > 0` → `"up"`, `pnlPct < 0` → `"dn"`, and the new, genuinely-flat `pnlPct ===
0` → `"flat"`. Added one CSS rule, `.nh-deck-timeline-body.flat .nh-deck-timeline-label{color:
var(--dk-text-secondary)}`, following the exact muted-neutral convention this repo already uses
for the same concept elsewhere (`trade-excursion-graphic`'s `.flat{color:var(--dk-text-secondary)}`
/ `.flat{background:var(--dk-text-secondary)}` rules in `globals.css`) rather than inventing a new
token.

**Blast radius:** checked every other caller of `eventTone()` — there is exactly one, inside this
file's own render — and every other `PlayTimelineEvent` kind (`stop`/`trim`/`close`/fallback
`exit`) was already untouched by the `>= 0` bug (each has its own explicit, non-sign-based branch).
The "milestone" sub-case for the session-high `peak` event is unaffected in practice (`play-
timeline.ts` already excludes `peakPct === 0` from ever becoming a milestone event at all — the
only real-world path that can reach the fixed flat branch today is the "now" live-P&L node), but
the fix still covers it defensively in case a future caller adds a milestone whose `pnlPct` can
genuinely be zero.

**Why this fix and not an alternative:** considered leaving the tone untouched and relying on the
component's base `.nh-deck-timeline-label{color:var(--dk-green-hi)}` rule (every unstyled node
already renders green-hi) — rejected, because that base color is the bullish token itself
(`--dk-green-hi: var(--dk-bull)`), so an "unstyled" flat node would still read bullish green, just
via a different CSS path; the fix needed its own override to actually render neutral, not merely a
differently-named class that resolves to the same color.
