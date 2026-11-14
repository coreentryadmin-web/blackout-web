## 2026-11-14 — [FINDING, P2 Night Hawk Swings] Mobile Command Deck status pill overflowed into the DirectionChip badge, leaving both illegible on live OPEN positions — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED — this PR |
| **Found by** | Live-UI visual sweep (`proxy-browser.cjs`, the Ask Largo × Night Hawk Swings standing ownership mandate) — first actual authenticated screenshot pass this session, after ~40 prior rounds of static-code-only audits |
| **Scope** | `src/app/globals.css` (`.nh-deck-play-cell--status`), new test `src/features/nighthawk/command-deck/nh-deck-status-pill-overflow-css.test.ts` |

### Summary

Minted a temp admin+premium Clerk session and screenshotted `/nighthawk` (Swings tab) at mobile
viewport (430×932, `--viewport 430x932`) through the CONNECT-tunnel technique
(`docs/audit/LIVE-UI-CONNECTION.md`). The live OPEN list showed three real positions — `PLTR 160P
-1DTE`, `GOOG 290P -1DTE`, `MRVL 190P -1DTE` — each with a status pill reading `TRIM 100%`, and in
all three rows the trailing `%` was rendered directly underneath the row's own `DirectionChip`
badge (the small tinted "L"/"S" box PlayLifecycleCard.tsx renders as the first child of the PLAY
cell): both glyphs painted on top of each other, illegible. Reproduced identically on all three
rows, confirming a layout bug rather than a one-off render glitch — screenshot evidence below.

### Root cause

The mobile Command Deck grid (`@media (max-width:820px)`) narrows the STATUS column to 56px via
`.nh-deck-play-table{--nh-play-cols:20px 56px minmax(0,1fr) 64px!important}`. That width was tuned
for the coarse lifecycle labels ("OPEN"/"WATCH"/"CLOSED"), but `swingActionDisplay`/
`zeroDteActionDisplay` (`play-card-lifecycle.ts`) produce real labels far wider than that whenever
a swing position has an active trim rung: `` `TRIM ${Math.round(next.trigger_pct)}%` `` — i.e.
`"TRIM 100%"`, or with the advisory-disclosure suffix added 2026-11-01, `"TRIM 100% (ADV)"`. The
only CSS rule governing that pill, `.nh-deck-play-cell--status .nh-deck-status-pill{font-size:10px;
white-space:nowrap}`, forced single-line rendering, and **neither it nor the enclosing
`.nh-deck-play-cell--status` cell set any `overflow` property.** CSS grid items are not clipped to
their track by default — only `min-width:0` (already set, generically, by `.nh-deck-play-cell`)
lets the track size down to the declared 56px; it does nothing to stop rendered content from
visually overflowing that box. With `white-space:nowrap` and no clip, a 56px-wide box holding
~70-90px of text simply painted the extra ~20-30px past its own boundary, directly into the
adjacent PLAY cell's rendered area — where `PlayLifecycleCardBody` (`PlayLifecycleCard.tsx`) draws
`<DirectionChip play={play} />` as the very first element, a 14×14px box with its own tinted
background. Later in paint order (and simply positioned where the overflow landed), the chip's
background painted over the status pill's trailing characters.

This is a layout/CSS defect, not a decision-logic one — the `TRIM 100%` label itself is correct and
intentional (see the FINDINGS.md entries from 2026-09-18/2026-11-01 on that label's semantics); the
bug is purely that the column never accounted for a label of that length.

### Fix

Two changes to the one rule:
1. `.nh-deck-play-cell--status{overflow:hidden}` — a defensive clip so the cell's content can never
   bleed into the next grid column again, regardless of future label text.
2. `.nh-deck-play-cell--status .nh-deck-status-pill{...white-space:normal;overflow-wrap:break-word;
   line-height:1.3}` (was `white-space:nowrap`) — lets a long label wrap onto a second line within
   its own column instead of being forced onto one line. The grid row's own `align-items:center`
   simply re-centers a row that grows slightly taller; no other column is affected.

Wrapping was chosen over clipping-with-ellipsis because clipping "TRIM 100%" to fit 56px would hide
the actual trigger percentage a member needs to read (the whole point of the label) — see
`docs/audit/LARGO-PRODUCT-CONTRACT.md`'s absence/precision principles, which this label already
exists to satisfy. Wrapping keeps every character visible.

### Evidence

- Live screenshot (`/nighthawk`, mobile 430×932, authenticated as temp admin+premium): all three
  OPEN rows show `TRIM 100` followed by a small dark-background badge with a pink "S" painted
  directly over where the `%` should read — see the zoomed crop isolating row #1 (PLTR) for the
  clearest view of the two overlapping glyphs.
- Local static repro (`verify-fix-before.html`, the exact grid/column/font-size rules copied out of
  `globals.css` pre-fix at the same 56px status-column width): renders the identical overlap
  (`TRIM 100%` collapsing into the "S" chip) with no live network involved, confirming the CSS
  rules — not a data artifact — are the cause.
- Post-fix render of the same static harness: `TRIM` / `100%` wrap onto two lines, the "S" chip and
  `PLTR 160P -1DTE` render fully clear of the status column, no overlap.
- New test `nh-deck-status-pill-overflow-css.test.ts`: RED against the pre-fix rule (verified via
  `git show origin/main:src/app/globals.css`, both assertions failed with the exact
  `white-space:nowrap`/no-`overflow` text), GREEN after the fix. Full
  `src/features/nighthawk/command-deck/*.test.ts` suite (548 tests) passes unchanged, and
  `npx tsc --noEmit` is clean.

### Blast radius

`.nh-deck-play-cell--status` and its descendant pill rule are shared by every Command Deck board
that renders through `PlayLifecycleCardBody` — 0DTE, Swings, and Legacy all use the same
`nh-deck-play-grid`/`nh-deck-play-table` classes, so this fix applies to all three, not just
Swings (Swings was simply where the live repro happened to land, since its `TRIM {pct}%` labels are
the ones most likely to be long). No other selector references `.nh-deck-play-cell--status`, so the
change is fully scoped.
