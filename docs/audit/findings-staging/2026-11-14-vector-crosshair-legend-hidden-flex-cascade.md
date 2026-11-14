> **kind:** FINDING

# Vector desk: stray empty rounded box floats at top-left of the chart — `hidden` attribute defeated by the legend's own `flex` class

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P2 (correctness/UI — a persistent, member-visible chart artifact on every Vector chart load/mouse-leave, not a data error) |

## Root cause

A prior round visually confirmed (via `proxy-browser.cjs`, live screenshot of `/vector?ticker=SPX`
desktop 1440x900) a small (~24x16px) isolated rounded-bordered empty box floating in the chart
canvas area, and localized it to the CANVAS via `document.elementFromPoint()` — which looked like
a lightweight-charts rendering bug (a series marker, a wall bead, a coordinate-projection
fallback).

Reproduced independently this round (fresh temp Clerk session, headless Chromium through the
agent-proxy tunnel) and traced it further: `elementFromPoint` returned the canvas only because the
REAL element sitting there, `VectorCrosshairLegend`'s shell `<div>`, has `pointer-events-none` —
`elementFromPoint` skips pointer-events-none elements and falls through to whatever is
underneath, which is why the prior round's canvas-based hypothesis was a red herring, not a lie.
A direct computed-style query on the actual element found it live:

```
hiddenAttr: true, hiddenProp: true, computedDisplay: "flex", innerHTML: "",
rect: { x: 291, y: 262.5, w: 26, h: 18 }
```

**The native `hidden` attribute was set (`true`) and the computed `display` was `"flex"` anyway.**
`VectorCrosshairLegend.tsx`'s shell div set `hidden` (a JSX boolean DOM attribute, which the
browser's own user-agent stylesheet hides via `[hidden] { display: none }`) while ALSO carrying
Tailwind's `flex` class in the same `className`. Per the CSS cascade spec, origin+importance is
sorted strictly BEFORE specificity: an AUTHOR stylesheet rule at normal importance (Tailwind's
`.flex { display: flex }`, generated into the page's own CSS) always wins over a USER-AGENT
stylesheet rule at normal importance (`[hidden] { display: none }`), regardless of which selector
is more specific. So the shell was **never actually hidden** — it sat at `display: flex` with
empty content whenever `renderVectorCrosshairLegend(el, null, ticker)` ran (which clears
`textContent` in the very same branch that tried, and failed, to hide it), collapsing to exactly
its own padding: `px-3` = 12px each side = 24px wide, `py-2` = 8px each side = 16px tall — a tiny,
empty, rounded (`rounded-md`), bordered (`border border-white/10`) box. The measured `26x18` (with
the 1px border on each side) matches this exactly.

This is **not** a no-data/weekend-only artifact — `renderVectorCrosshairLegend(el, null, ticker)`
is called from `VectorChart.tsx`'s `flushCrosshairCompute` whenever the crosshair has no
`time`/`point` (mouse left the chart) and from the compare-sync crosshair-clear path, and the
shell starts in this broken "hidden-but-visible" state on every fresh mount before the first real
crosshair move. So any member who moves their mouse off the Vector chart, on any ticker, with or
without data, sees this stray box reappear at the chart's top-left corner.

## Fix

Toggle visibility via `el.style.display` (an inline style always wins over any class — no cascade
ambiguity possible) instead of the native `hidden` attribute, in both the imperative paint
function and the static shell's initial state:

- `renderVectorCrosshairLegend`: `el.style.display = "none"` (was `el.hidden = true`) when
  `state` is null; `el.style.display = "flex"` (was `el.hidden = false`) when populated.
- The static shell's initial state: `style={{ display: "none" }}` (was the bare `hidden` JSX
  attribute) — the `className`'s `flex`/layout classes are unchanged, since once shown the layout
  should still be a flex column.

`VectorWallEventTooltip.tsx` (the sibling imperative-paint tooltip using the identical `hidden`
pattern) was checked and is **not** affected: its `className` carries no `display` utility class
at all, so there is no author-stylesheet rule to out-rank `[hidden]` — within the single
user-agent-stylesheet origin, `[hidden]` (attribute selector, specificity 0,0,1,0) already beats
the UA's own `div { display: block }` (type selector, specificity 0,0,0,1), so it hides correctly
as-is and was deliberately left unchanged.

## Evidence (RED → GREEN)

New test file `src/features/vector/components/VectorCrosshairLegend.test.ts`:
- Two source-level regex tests pinning the fix (no bare `hidden` attribute next to a `flex`
  className; `style.display` toggling present, `el.hidden = ...` absent).
- Two direct behavioral tests on `renderVectorCrosshairLegend` itself, against a minimal fake
  element (just `style`/`textContent`/`innerHTML` — no DOM library needed, matching this repo's
  established no-jsdom precedent for this component family): a populated state sets
  `style.display = "flex"` with real content, a `null` state sets `style.display = "none"` and
  clears content.

RED (checked out the pre-fix original from `origin/main` via `git show`, swapped it in, re-ran):
all 4 new tests fail — `# pass 0 / # fail 4`.
GREEN (fixed file restored): `# pass 4 / # fail 0`.

Also live-reproduced the bug independently before writing the fix: minted a fresh temp Clerk
premium session, navigated `/vector?ticker=SPX` through the agent-proxy tunnel at 1440x900, and
confirmed via `document.querySelector('[aria-live="polite"]')` + `getComputedStyle` that
`hiddenAttr: true` yet `computedDisplay: "flex"` with `innerHTML: ""` at the exact rect the
screenshot showed the stray box.

`npx tsc --noEmit`: clean. Full `vector-chart-viewport.test.ts` + this new file: 61/61 pass, no
regressions.

## Blast radius

One component (`VectorCrosshairLegend.tsx`), one call site (`VectorChart.tsx`'s
`crosshairLegendRef`/`scheduleCrosshairUpdate`, unchanged — it already calls
`renderVectorCrosshairLegend` with the right arguments; only the function's own internals
changed). Checked the sibling `VectorWallEventTooltip.tsx` for the same bug shape and confirmed it
is unaffected (see Fix section) — left untouched. No other component in the repo combines a bare
`hidden` JSX attribute with a `flex`/`grid`/`block` display-utility class in the same `className`
(spot-checked via grep for `hidden\b` + a display utility on the same element across
`src/features/vector/` and `src/components/`); if this pattern recurs elsewhere it is a separate,
not-yet-found instance, not a blast-radius extension of this fix.

## Files

- `src/features/vector/components/VectorCrosshairLegend.tsx` — the fix
- `src/features/vector/components/VectorCrosshairLegend.test.ts` — new regression test
- `docs/audit/findings-staging/2026-11-14-vector-crosshair-legend-hidden-flex-cascade.md` — this file
