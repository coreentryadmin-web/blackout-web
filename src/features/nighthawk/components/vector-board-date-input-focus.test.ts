import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Regression guard (round615 a11y sweep, 2026-11-14 — `outline-none`-reset-with-no-replacement
 * bug class, the sibling angle to round613's hand-rolled-dialog focus-trap sweep).
 *
 * `.vector-board-date-input` (globals.css) styles the real `<input type="date">` custom-day
 * picker inside `VectorBoardDatePresetDropdown.tsx` — a genuinely focusable, interactive
 * element, not a decorative one. It carried `outline-none` with no replacement anywhere: unlike
 * its two siblings in the same file region (`.vector-board-search`, `.nh-history-search`, both
 * of which wrap their own input in a `:focus-within` border/box-shadow change on the PARENT),
 * this one has no wrapping focus-within rule and no `:focus`/`:focus-visible` rule of its own —
 * a keyboard user tabbing to it got zero visual indication of focus.
 */
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

test(".vector-board-date-input resets the default outline (sanity: the bug's precondition still exists)", () => {
  const m = css.match(/\.vector-board-date-input\s*\{([^}]*)\}/);
  assert.ok(m, ".vector-board-date-input rule not found in globals.css");
  assert.match(m![1], /outline-none/, "expected the base rule to still reset the default outline");
});

test(".vector-board-date-input has its own :focus-visible replacement", () => {
  assert.match(
    css,
    /\.vector-board-date-input:focus-visible\s*\{[^}]*box-shadow[^}]*\}/,
    "expected a .vector-board-date-input:focus-visible rule providing a box-shadow ring — " +
      "outline-none with no replacement leaves a keyboard user with zero visual indication of " +
      "focus on this real, interactive <input type=\"date\">"
  );
});

test(".vector-board-date-input's focus ring reuses the panel's own established emerald/teal color, not an invented one", () => {
  const m = css.match(/\.vector-board-date-input:focus-visible\s*\{([^}]*)\}/);
  assert.ok(m, ".vector-board-date-input:focus-visible rule not found");
  // Same rgba(0, 217, 163, ...) family already used two rules below by
  // .vector-board-search:focus-within in this exact file region.
  assert.match(
    m![1],
    /rgba\(0,\s*217,\s*163,/,
    "expected the same emerald/teal (0,217,163) ring color the sibling " +
      ".vector-board-search:focus-within rule in this same panel already uses"
  );
});
