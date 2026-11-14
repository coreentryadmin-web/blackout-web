## 2026-11-14 — [FINDING, P2 Helix] Desktop /flows "no prints yet" message rendered off-screen, scrolled almost entirely out of view — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED — this PR |
| **Found by** | Live-UI desktop sweep (`proxy-browser.cjs`, CONNECT-tunnel technique, `docs/audit/LIVE-UI-CONNECTION.md`) — follow-up round to #7980's mobile-only pass, screenshotting `/nighthawk` (ODTE/Swings/Legacy), `/vector`, `/heatmap`, `/flows` at desktop 1440×900 |
| **Scope** | `src/app/globals.css` (`.helix-tape-scroll`, `.helix-tape-empty`), new test `src/features/helix/components/helix-tape-empty-state-css.test.ts` |

### Summary

Minted a temp admin+premium Clerk session and screenshotted `/flows` (Helix) at desktop viewport
(1440×900, `--desktop`). Today's quiet weekend tape (2026-11-14, Saturday) left the flow table in
its genuine "no prints yet" empty state, which is exactly when this surfaced: the `EmptyState`
message read **"WATCHING T"** before being cut off at the panel's right edge, with the rest of
"WATCHING THE TAPE" and the "Acquiring flow…" description line invisible. A fresh debug pass
(evaluating `document.querySelector('.helix-tape-empty').innerText` directly) confirmed the real
text content was correct and complete — `"WATCHING THE TAPE\n\nAcquiring flow…"` — so this was a
pure layout defect, not a copy or data bug: the message was there, just rendered almost entirely
off-screen.

### Root cause

`HelixFlowTable.tsx` renders the whole tape as a CSS-grid "table" (`.helix-tape-grid`, `display:
block`), with a header (`.helix-tape-group-row` / `.helix-tape-col-row`) and, when there's data,
one `.helix-tape-row` per print — all three row kinds sharing one `--helix-tape-cols` custom
property computed by `tableGridTemplate()` (`helix-table-columns.ts`). Each column becomes
`minmax(<floor-rem>, <weight>fr)`, and the floors are a deliberate horizontal-scroll guarantee: on
a narrow viewport, columns don't crush below a readable width, the tape scrolls instead
(`tableMinWidth()` sums the same floors as an aggregate, applied as the grid's own inline
`minWidth`). That's correct and intentional for real data rows.

The EmptyState block (`.helix-tape-empty`, "no prints yet") is rendered as a plain sibling inside
that SAME `.helix-tape-grid`, with `@apply w-full` — 100% of its immediate parent. But the header
row renders **unconditionally**, regardless of whether there's any data, and with the "FULL"
column density selected (the default on this screenshot) its own column floors alone are enough to
force `.helix-tape-grid`'s rendered width well past the visible pane. Measured live via
`page.evaluate()`:

```
.helix-tape-scroll (the real visible viewport): clientWidth 641px
.helix-tape-grid   (forced wide by column floors): rendered width 1240px
```

`.helix-tape-empty`'s `width:100%` is 100% of that **1240px** grid, not of the **641px** visible
scroll pane. `EmptyState`'s own title/description are genuinely centered (`flex flex-col
items-center justify-center text-center`, `EmptyState.tsx`) — centered correctly, just within a
box nearly twice as wide as what a member can actually see without scrolling. At rest
(`scrollLeft = 0`), the visible 0–641px slice only shows the LEFT sliver of that centered content,
which is why "WATCHING THE TAPE" read as "WATCHING T" cut off at the panel's right edge, and
"Acquiring flow…" similarly. Scrolling `.helix-tape-scroll` to `scrollWidth` manually confirmed
the full text renders correctly further right — it was never clipped by `overflow:hidden`, just
scrolled out of the default view.

This is a layout bug specific to the EMPTY state: real data rows legitimately need the per-column
scroll floor (so a GOOG print's strike isn't crushed to 3 characters), but a single centered "no
data yet" message does not need to inherit a width floor computed for columns it isn't rendering as
columns at all.

### Fix

Two small, additive changes:

1. `.helix-tape-scroll{container-type:inline-size}` — turns the ACTUAL visible scroll viewport
   into a CSS container-query root. This pattern already exists elsewhere in `globals.css` (e.g.
   the hero-stat-row/notification-card container queries), so it's an established convention here,
   not a new technique.
2. `.helix-tape-empty{position:sticky;left:0;width:100cqw}` (was `@apply w-full`) — `100cqw`
   resolves against the nearest `container-type` ancestor (`.helix-tape-scroll`, 641px), not the
   immediate `.helix-tape-grid` parent that the header's column floors force open to 1240px.
   `position:sticky;left:0` additionally pins the message to the visible left edge even if a member
   had already scrolled the table rightward before it went empty (e.g. switching tickers after
   scrolling to a far-right column) — without it, a correctly-SIZED-but-statically-positioned box
   would still only be visible by luck of scroll position.

No change to real-data rendering: `.helix-tape-row`/`.helix-tape-col-row`/`.helix-tape-group-row`
and their shared `--helix-tape-cols` template are untouched, so the deliberate horizontal-scroll
behavior for actual print data is unaffected — this only changes how the single always-centered
"no data" message is sized and positioned.

### Evidence

- Live screenshot (`/flows`, desktop 1440×900, authenticated as temp admin+premium, FULL density,
  quiet weekend tape): `EmptyState` title rendered as `"WATCHING T"`, visibly cut off at the
  panel's right edge; a zoomed crop of the region confirms clean, sharp text with no CSS
  `overflow:hidden`-style anti-aliased clip edge — consistent with "scrolled out of view," not
  "clipped."
- Debug pass (`page.evaluate`): `.helix-tape-empty.innerText === "WATCHING THE TAPE\n\nAcquiring
  flow…"` (full, correct text) while `.helix-tape-scroll.clientWidth === 641` and
  `.helix-tape-grid.offsetWidth === .helix-tape-empty.offsetWidth === 1240` — the same node the
  screenshot showed truncated reports its OWN full, untruncated text and a width over 1.9× the
  visible pane.
- Manually setting `.helix-tape-scroll.scrollLeft = scrollWidth` and re-screenshotting shows the
  full "WATCHING THE TAPE" / "Acquiring flow…" text rendered cleanly further right — proving the
  content and styling were otherwise correct; only the resting scroll position/box width were
  wrong.
- New test `helix-tape-empty-state-css.test.ts`: RED against the pre-fix rules (`@apply w-full`,
  no `container-type` on the scroll root — both assertions failed), GREEN after the fix. Full
  `src/features/helix/components/**/*.test.ts` suite (365 tests, 17 suites) passes unchanged, and
  `npx tsc --noEmit` is clean.

### Blast radius

`.helix-tape-scroll`/`.helix-tape-grid`/`.helix-tape-empty` are specific to `HelixFlowTable.tsx`
(the desktop Helix flow tape on `/flows`). The mobile/narrow-viewport flow view
(`HelixMobileFlowTape.tsx`) renders its own empty state (`EmptyState` with the same "Watching the
tape"/"Acquiring flow…" copy) inside a plain `flex flex-col` card list with no CSS-grid column
floors at all — confirmed by reading the component, it has no equivalent `minWidth`/grid-template
mechanism to inherit this bug from, so it is unaffected and was not touched. No other selector in
`globals.css` references `.helix-tape-empty`, `.helix-tape-scroll`, or depends on
`.helix-tape-empty`'s previous `width:100%` behavior, so the change is fully scoped to this one
component's empty/loading-less render path.

### Note on other desktop pages checked this round

Same live-UI sweep also re-screenshotted `/nighthawk` (ODTE/Swings/Legacy tabs), `/vector`, and
`/heatmap` at desktop 1440×900:
- `/nighthawk` ODTE/Legacy: clean honest empty states (no session today / no plays this edition),
  no overlap or overflow.
- `/nighthawk` Swings: reproduced the EXACT SAME `TRIM 100%` / DirectionChip overlap `#7980`
  (merged earlier this same round) already fixed on mobile — confirmed live that `#7980`'s fix is
  an unscoped global rule (not behind any `@media` query), so it resolves this desktop manifestation
  too; no separate fix needed here.
- `/vector`: clean honest empty/waiting states; one very minor cosmetic anomaly noted (an isolated
  empty rounded-rect outline floating in the otherwise-blank GEX chart area) — low confidence this
  is a real defect vs. benign charting-library loading chrome, not pursued as a fix this round given
  the ambiguity; worth a follow-up look if seen again.
- `/heatmap`: first pass looked entirely blank, but a longer-wait debug re-run (15s vs the first
  pass's 9s) showed the real, honest "Dealer gamma quiet — no live options chain for SPY right now"
  empty state rendering cleanly — a screenshot-timing artifact in this round's own tooling, not a
  product bug. Recorded here so a future round doesn't re-chase the same false alarm.
