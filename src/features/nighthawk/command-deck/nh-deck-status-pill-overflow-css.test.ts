import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Guards a live visual bug (2026-11-14, live-UI audit, mobile /nighthawk Swings OPEN list, real
 * repro: open PLTR 160P -1DTE / GOOG 290P -1DTE / MRVL 190P -1DTE, each showing a "TRIM 100%"
 * status).
 *
 * The mobile grid narrows the STATUS column to 56px (`--nh-play-cols` override at the @820px
 * breakpoint in globals.css), but the status pill's own rule forced `white-space:nowrap` with no
 * `overflow` set on the cell. A short lifecycle label like "OPEN"/"WATCH" fits in 56px; the real
 * `swingActionDisplay`/`zeroDteActionDisplay` labels (play-card-lifecycle.ts) do not —
 * `TRIM ${Math.round(trigger_pct)}%` routinely renders "TRIM 100%", and with the advisory suffix
 * "TRIM 100% (ADV)", both comfortably wider than 56px at any readable font size.
 *
 * With nowrap and no clip, the overflowing text painted PAST the status column's boundary and
 * visually collided with the very next grid cell's own content: PlayLifecycleCard.tsx renders
 * `<DirectionChip play={play} />` (a tinted-background "L"/"S" badge) as the first child of the
 * adjacent PLAY cell, and that badge's own background painted directly on top of the status
 * pill's trailing "%" — confirmed live via proxy-browser.cjs screenshot, reproduced identically on
 * all three open rows. Both the status text and the direction chip were illegible at the overlap.
 */
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

test(".nh-deck-play-cell--status clips rather than letting its pill bleed into the next grid column", () => {
  const m = css.match(/\.nh-deck-play-cell--status\{([^}]*)\}/);
  assert.ok(m, ".nh-deck-play-cell--status rule not found in globals.css");
  assert.match(
    m![1],
    /overflow:hidden/,
    "status cell must clip overflow — otherwise a long status label visually bleeds into the next column's content",
  );
});

test(".nh-deck-play-cell--status .nh-deck-status-pill wraps a long label instead of forcing it past the column", () => {
  const m = css.match(/\.nh-deck-play-cell--status \.nh-deck-status-pill\{([^}]*)\}/);
  assert.ok(m, ".nh-deck-play-cell--status .nh-deck-status-pill rule not found in globals.css");
  const decl = m![1];
  assert.doesNotMatch(
    decl,
    /white-space:nowrap/,
    "must not force single-line — a real label like \"TRIM 100%\" is wider than the 56px mobile " +
      "status column at any readable font size, and nowrap is exactly what let it overflow into " +
      "the DirectionChip badge in the live repro",
  );
  assert.match(
    decl,
    /white-space:normal/,
    "must allow the label to wrap onto a second line within its own column (the grid row grows to fit)",
  );
  assert.match(
    decl,
    /overflow-wrap:break-word/,
    "must be able to break a token that still doesn't fit a single line, as a second line of defense",
  );
});
