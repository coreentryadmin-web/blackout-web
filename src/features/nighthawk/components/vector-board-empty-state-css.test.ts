import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Guards a live visual bug (2026-11-14, live-UI audit, desktop Night Hawk Legacy board, no-data
 * "no plays" state, viewport <=820px — real repro via proxy-browser.cjs + a DOM-width probe
 * through the same tunnel).
 *
 * `VectorBoardDataTable.tsx` (shared by Legacy and Vector's own pick-log boards) renders the
 * "no rows" empty state as `<tr><td colSpan={visibleColumnCount}><div className="vector-board-
 * empty">...`. `.vector-board-table` carries a Tailwind `min-w-[52rem]` (832px) scroll floor so
 * real data rows never crush on a narrow pane, but that same floor applies to the ALWAYS-
 * rendered colSpan empty row too — and `.vector-board-empty` had no explicit width, so as a
 * block-level flex box inside a `<td>` it stretched to 100% of that `<td>`'s content box, i.e.
 * the full 832px table, not the real visible `.vector-board-tablewrap` scroll viewport.
 *
 * Measured live: at a sub-821px viewport (below the `.vector-board-body--split` media query's
 * own `flex:1;min-width:0` rule, so the table-pane gets no extra shrink room),
 * `.vector-board-tablewrap` clientWidth was 612px while `.vector-board-table` rendered at the
 * full 832px floor. The centered "No plays in this edition" card painted shifted hard right of
 * the visible pane and ran off its right edge — a member would have had to notice they could
 * scroll a "no data" message horizontally to see the rest of it. Same root-cause shape as the
 * already-fixed `.helix-tape-empty` bug (helix-tape-empty-state-css.test.ts), just a `<table>`
 * instead of a CSS grid.
 *
 * Fix: give `.vector-board-tablewrap` (the ACTUAL visible viewport) a container-query context
 * (`container-type:inline-size`), then size `.vector-board-empty` in `cqw` units, which resolve
 * against that nearest `container-type` ancestor rather than against the oversized `<td>`'s
 * table-width content box — plus `position:sticky; left:0` so the message stays pinned to the
 * visible left edge even if a member has manually scrolled the (otherwise-empty) table right.
 */
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

test(".vector-board-tablewrap establishes an inline-size container so a descendant can size against the real viewport, not the wide table", () => {
  const m = css.match(/\.vector-board-tablewrap\s*\{([^}]*)\}/);
  assert.ok(m, ".vector-board-tablewrap rule not found in globals.css");
  assert.match(
    m![1],
    /container-type:\s*inline-size/,
    "must be a container-query root so .vector-board-empty's cqw width resolves against THIS " +
      "element's real rendered width, not the wider .vector-board-table ancestor that the " +
      "Tailwind min-w-[52rem] floor forces open",
  );
});

test(".vector-board-empty sizes against the scroll viewport (cqw), not the oversized min-w-floor table (flex/100%)", () => {
  const m = css.match(/\.vector-board-empty\s*\{([^}]*)\}/);
  assert.ok(m, ".vector-board-empty rule not found in globals.css");
  const decl = m![1];
  assert.match(
    decl,
    /width:\s*100cqw/,
    "must size off the container-query viewport width (100cqw), not an implicit 100% of the " +
      "oversized <td> parent — that parent is forced to the table's full min-w-[52rem] floor " +
      "whenever the table-pane's real width is below 832px, which is exactly the live repro " +
      "(832px table vs 612px visible pane)",
  );
  assert.match(
    decl,
    /position:\s*sticky/,
    "must stay pinned to the visible scroll position — without sticky, a member who has " +
      "scrolled the table right before it went empty would still see nothing",
  );
  assert.match(decl, /left:\s*0/, "must pin to the left edge of the visible viewport");
});
