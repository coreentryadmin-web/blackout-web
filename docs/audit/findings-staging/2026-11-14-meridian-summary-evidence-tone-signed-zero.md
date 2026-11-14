> **kind:** FINDING

# Meridian Earnings Summary — evidence score tone/sign re-derived from raw, pre-rounded value

| | |
|---|---|
| **Status** | FIXED |
| **Area** | Meridian — Earnings Summary tab, `IdeaCard` evidence stat |
| **Severity** | P3 (visual correctness / trust — self-contradictory or misleadingly-colored zero on a real desk panel) |
| **Found by** | Round 569, Meridian UI-consumers audit (follow-up to round 565's `meridian-viz.tsx` sign-bias fix, PR #7979) |

## Root cause

`src/lib/meridian/meridian-summary-core.ts` computes `PlayIdea.evidenceNet` and rounds it to 4
decimal places with the sign-safe `round()` helper in `meridian-viz-core.ts` (ties away from
zero symmetrically for both signs, collapses `-0` to `0`):

```ts
evidenceNet: round(evNet, 4),
```

`MeridianEarningsSummaryPanel.tsx`'s `IdeaCard` then re-derived BOTH its display text and its
bull/bear tone from the **raw, pre-display-rounded** value, truncating to a coarser 0dp precision
only for the text:

```tsx
<dd className={idea.evidenceNet > 0 ? "mv-bull" : idea.evidenceNet < 0 ? "mv-bear" : ""}>
  {idea.evidenceNet > 0 ? "+" : ""}
  {(idea.evidenceNet * 100).toFixed(0)}
</dd>
```

This is the exact bug class round 565 fixed in `meridian-viz.tsx`'s `fmtSignedPct`/`pctTone`
(round 551's "sign-ternary audit"): a core value is correctly rounded upstream, then a UI
consumer independently re-truncates it to a different display precision while deriving sign/tone
from the pre-truncation value — so a magnitude that rounds to zero can still render as a signed,
colored non-zero.

Two concrete failure modes, both reachable with any `evidenceNet` whose magnitude is under 0.005
(a realistic, non-contrived range for a composite evidence score meant to live in roughly
`[-1, 1]`):

- `evidenceNet = 0.003` (tiny bullish): tone keyed off the raw value painted `mv-bull` (green)
  and the sign prefix added `+`, but `(0.3).toFixed(0)` prints `"0"` — a green **"+0"** reading as
  a decisive bullish signal while displaying zero.
- `evidenceNet = -0.003` (tiny bearish): tone painted `mv-bear` (red). Worse, native `toFixed`
  preserves the sign of a magnitude that rounds to zero — `(-0.3).toFixed(0) === "-0"` — so the
  text itself rendered the self-contradictory **"-0"** inside a red badge.

## Fix

Round `idea.evidenceNet * 100` ONCE, at display precision, with the same sign-safe `round()`
already imported for other purposes in this file's sibling module, and derive both the sign
prefix and the tone from that single rounded value:

```tsx
const evidenceScore = round(idea.evidenceNet * 100, 0);
return (
  <dd className={evidenceScore > 0 ? "mv-bull" : evidenceScore < 0 ? "mv-bear" : ""}>
    {evidenceScore > 0 ? "+" : ""}
    {evidenceScore}
  </dd>
);
```

A score that rounds to zero is now neutral text `"0"` with no color — matching this codebase's
established "text and tone must derive from the same rounded value" rule (`pctTone`/`fmtSignedPct`
in `meridian-viz.tsx`). A genuine non-zero score (e.g. `0.3` → `"+30"`/bull, `-0.3` → `"-30"`/bear)
is unaffected.

## Evidence

Regression test `MeridianEarningsSummaryPanel-evidence-tone.test.ts`:
- RED proof (run against the pre-fix source, via file-copy isolation — never `git stash`, per
  the sandbox's shared-stash caveat): the old raw-sign derivation is shown rendering `"+0"`/green
  for `0.003` and `"-0"`/red for `-0.003`.
- GREEN proof: the fixed derivation renders neutral `"0"`/no-color for both near-zero inputs, and
  still renders correctly signed/colored for genuine non-zero scores (`0.3` → `"+30"`/bull,
  `-0.3` → `"-30"`/bear).
- Source-scan assertions confirm the shipped component no longer contains the raw `idea.evidenceNet
  > 0 ? "mv-bull" : ...` ternary and does import/use the sign-safe `round()`.

Full run: 5/5 new tests pass; full meridian feature+lib suite (`src/features/meridian/**/*.test.ts`
+ `src/lib/meridian/**/*.test.ts`, Node 20, `--experimental-test-module-mocks`): 652/652 pass, 0
fail. `npx tsc --noEmit` clean.

## Blast radius

Audited every UI component that imports `meridian-sector-core.ts`, `meridian-drift-core.ts`,
`meridian-summary-core.ts`, and `meridian-event-expiry-core.ts` (the four core files round 565
asked to be re-checked for the same bug class) — exactly three consumers exist:

- `MeridianPeerCohortPanel.tsx` (`meridian-sector-core.ts`): `avgReactionPct` is already rounded
  to 2dp by the sign-safe `round()` and is rendered WITHOUT any further display-precision
  truncation (no `.toFixed()` call) — text is the already-final rounded value, so there is no
  second, inconsistent rounding step to disagree with. Checked and confirmed safe, no fix needed.
- `MeridianEarningsPositioningPanel.tsx` (`meridian-event-expiry-core.ts`, `FlowSurvival`):
  `survivingNetCallPremium` is rounded to 2dp upstream; the UI only derives a single boolean
  (`bull`) from it and uses that SAME boolean for both the "call"/"put" word and its tone — no
  independent numeric re-rounding, so text and tone cannot disagree. `survivingShare`'s own
  `Math.round(... * 100)` is reused identically for both its text and its `>= 50` tone threshold,
  and the field is unsigned (a share in `[0,1]`), so the sign-bias concern doesn't apply. Checked
  and confirmed safe, no fix needed.
- `MeridianEarningsSummaryPanel.tsx` (`meridian-drift-core.ts`, `meridian-summary-core.ts`): the
  `evidenceNet` display above was the one genuine instance of the bug class. No other field in
  this file re-derives sign/tone from a raw pre-rounded value — `summary.lean`, `drift.direction`,
  and `t.to` are all categorical strings decided upstream, not raw floats re-signed at display;
  `idea.impliedProb`/`idea.historicalRate`/`summary.reaction.*` are unsigned probabilities/medians
  with no tone coloring attached.

## Recommendation for next round

This closes out round 565's specific follow-up (the four named core files' UI consumers). The
same bug CLASS — a UI component re-deriving sign/tone from a value independently of how its own
source rounded it — could still exist elsewhere in Meridian's non-"core"-suffixed modules
(`meridian-earnings-intel.ts`, `meridian-peer-reactions.ts`, `meridian-timeline-server.ts` and
their consumers) or in other desks (Vector, Helix, Thermal) that display signed percentages with
color. A targeted grep for `toFixed(0|1)` combined with an adjacent `>= 0`/`> 0`/`< 0` ternary
reading the SAME raw (non-locally-rounded) variable is a cheap, repeatable way to surface more
instances without a full manual re-read of every consumer.
