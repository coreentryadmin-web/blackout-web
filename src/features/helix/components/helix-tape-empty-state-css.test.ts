import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Guards a live visual bug (2026-11-14, live-UI audit, desktop /flows, FULL column density,
 * quiet weekend tape — real repro via proxy-browser.cjs).
 *
 * `HelixFlowTable.tsx` renders the "no prints yet" `<EmptyState>` ("WATCHING THE TAPE" /
 * "Acquiring flow…") as a plain centered block (`.helix-tape-empty{@apply w-full}`) INSIDE
 * `.helix-tape-grid` — the same CSS-grid "table" that also carries the header AND, when there
 * IS data, every print row. `.helix-tape-row`'s shared `--helix-tape-cols` template uses
 * `minmax(<floor>, ...)` tracks per column (`tableGridTemplate()`/`tableMinWidth()` in
 * helix-table-columns.ts) specifically so real columns never crush below a readable width on a
 * narrow viewport — but those same per-column floors apply to the HEADER row too, which renders
 * unconditionally regardless of whether there's data. With "FULL" density selected, the summed
 * column floors (~1240px measured live) comfortably exceed the panel's real width whenever the
 * desk's other column (Vector-style Analytics rail, a narrower viewport, etc.) leaves `/flows`
 * less than that — confirmed live: `.helix-tape-scroll` clientWidth 641px vs `.helix-tape-grid`
 * rendered width 1240px. `.helix-tape-empty`'s `width:100%` is 100% of that 1240px ancestor, not
 * of the 641px VISIBLE scroll viewport, so the EmptyState's own centered title/description
 * painted far right of the visible pane and was scrolled almost entirely out of view at rest
 * (scrollLeft 0): "WATCHING THE TAPE" rendered as "WATCHING T" before being cut off at the
 * panel's right edge, "Acquiring flow…" likewise. A member would have had to notice they could
 * scroll a "no data" message horizontally to read the rest of it.
 *
 * Fix: give `.helix-tape-scroll` (the ACTUAL visible viewport) a container-query context
 * (`container-type:inline-size` — already an established pattern elsewhere in this file, e.g.
 * the `.hero-stat-row`/notification-card container queries), then size `.helix-tape-empty` in
 * `cqw` units, which resolve against that nearest `container-type` ancestor rather than against
 * the immediate (oversized) `.helix-tape-grid` parent — plus `position:sticky; left:0` so the
 * message stays pinned to the visible left edge even if a member has manually scrolled the
 * (otherwise-empty) table rightward first.
 */
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

test(".helix-tape-scroll establishes an inline-size container so a descendant can size against the real viewport, not the wide grid", () => {
  const m = css.match(/\.helix-tape-scroll\s*\{([^}]*)\}/);
  assert.ok(m, ".helix-tape-scroll rule not found in globals.css");
  assert.match(
    m![1],
    /container-type:\s*inline-size/,
    "must be a container-query root so .helix-tape-empty's cqw width resolves against THIS " +
      "element's real rendered width, not the wider .helix-tape-grid ancestor that the column " +
      "floors force open",
  );
});

test(".helix-tape-empty sizes against the scroll viewport (cqw), not the oversized column-floor grid (%)", () => {
  const m = css.match(/\.helix-tape-empty\s*\{([^}]*)\}/);
  assert.ok(m, ".helix-tape-empty rule not found in globals.css");
  const decl = m![1];
  assert.match(
    decl,
    /width:\s*100cqw/,
    "must size off the container-query viewport width (100cqw), not a plain 100% of the " +
      "immediate .helix-tape-grid parent — that parent is forced wider than the visible pane " +
      "whenever the selected column density's floors exceed the panel's real width, which is " +
      "exactly the live repro (1240px grid vs 641px visible pane)",
  );
  assert.match(
    decl,
    /position:\s*sticky/,
    "must stay pinned to the visible scroll position — without sticky, a member who has " +
      "scrolled the table right before it went empty would still see nothing",
  );
  assert.match(decl, /left:\s*0/, "must pin to the left edge of the visible viewport");
});
