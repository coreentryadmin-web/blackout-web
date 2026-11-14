> **kind:** FINDING

# Night Hawk Legacy/Vector pick-log board — "No plays" empty state rendered off-screen on a narrow table-pane

| | |
|---|---|
| **Status** | FIXED |
| **Area** | Night Hawk (Legacy board + Vector pick-log board), shared `VectorBoardDataTable.tsx` |
| **Severity** | P2 — cosmetic/layout, not a data-correctness defect, but a real member-visible "the board looks broken" moment |
| **Found via** | Repo-wide sweep for the "wide grid/table forces empty-state div wide" bug class (same shape as the already-fixed `.helix-tape-empty` bug, PR #7983), then confirmed live with `proxy-browser.cjs` + a DOM-width probe through the agent-proxy tunnel |

## Root cause

`VectorBoardDataTable.tsx` (shared by the Night Hawk Legacy board and the Vector pick-log board)
renders the "no rows" empty state as:

```tsx
<tr className="vector-board-empty-row">
  <td colSpan={visibleColumnCount}>
    <div className="vector-board-empty">
      <VectorBoardEmptyState title={emptyTitle} description={emptyDescription} />
    </div>
  </td>
</tr>
```

`.vector-board-table` carries a Tailwind `min-w-[52rem]` (832px) scroll floor (`globals.css`) so
real data rows never crush below a readable width on a narrow pane — the table sits inside
`.vector-board-tablewrap`, which is `overflow-auto` and scrolls horizontally once its content
exceeds the visible pane. That floor is correct for DATA rows, but the same always-rendered
colSpan empty row inherits it too: `.vector-board-empty` had no explicit width, so as a
block-level flex box inside a `<td>` it stretched to 100% of that `<td>`'s content box — i.e. the
table's full 832px width, not the real visible `.vector-board-tablewrap` scroll viewport.

Measured live (desktop Night Hawk Legacy board, real "no plays" session, viewport <=820px — below
the `.vector-board-body--split` media query's own `flex:1;min-width:0` rule, so the table-pane
gets no extra shrink room): `.vector-board-tablewrap` `clientWidth` **612px** vs
`.vector-board-table` rendered **832px**. The centered "No plays in this edition" card painted
shifted hard right of the visible pane and ran off its right edge — a member would have had to
notice they could scroll a "no data" message horizontally to read the rest of it, or just conclude
the board had rendered broken.

This is the exact same root-cause shape as the already-fixed `.helix-tape-empty` bug on `/flows`
(PR #7983, same day) — a CSS grid there, a `<table>` here, same "wide floored ancestor forces a
centered empty-state child wide too" mechanism.

## Evidence

Live repro via `proxy-browser.cjs` (temp Clerk premium session, real `blackouttrades.com`,
viewport 640x768, desktop UA): the "No plays in this edition" card rendered shifted well right of
the table's PICK/STATUS/PREMIUM header columns, with its right edge running off the visible pane.
A DOM-width probe through the same tunnel confirmed the mechanism:

```json
{
  "tablewrap": { "clientWidth": 612, "scrollWidth": 832, "overflowX": "auto" },
  "table":     { "width": 832 },
  "empty":     { "width": 816 }
}
```

Also reproduced in an isolated static-HTML harness replicating the exact computed CSS
(box-sizing:border-box, `display:flex` empty box inside a `<td>`, 832px `min-width` table inside a
612px `overflow:auto` wrapper) — screenshotted before/after the fix for a clean visual RED→GREEN
without needing a live deploy.

All 5 temp Clerk users minted during this investigation were deleted; confirmed via a second
sweep of the Clerk user list.

## Fix

Mirrors the `.helix-tape-empty` fix exactly:
- `.vector-board-tablewrap` (the actual visible scroll viewport) gets `container-type: inline-size`.
- `.vector-board-empty` sizes itself with `width: 100cqw` (resolves against that container-query
  ancestor, not the oversized `<td>`), plus `position: sticky; left: 0` so the message stays
  pinned to the visible left edge even if a member had scrolled the (otherwise-empty) table right
  first.

## Blast radius

`VectorBoardDataTable.tsx` is shared by `LegacyPickLogBoard.tsx` and `VectorPickLogBoard.tsx` — the
fix (in shared `globals.css` classes) covers both consumers, not just the one it was first
reproduced on. No other component uses `.vector-board-empty`/`.vector-board-tablewrap`.

## Test

`src/features/nighthawk/components/vector-board-empty-state-css.test.ts` — asserts
`.vector-board-tablewrap` carries `container-type: inline-size` and `.vector-board-empty` carries
`width: 100cqw` + `position: sticky` + `left: 0`. Confirmed RED against the pre-fix `globals.css`
(both assertions fail) and GREEN against the fix.
