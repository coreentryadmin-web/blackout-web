/**
 * Regression guard (2026-11-14 a11y sweep). The ticker cell renders a `role="button"
 * tabIndex={0}` `<span>` (not a real `<button>`) for `onTickerClick`. A `role="button"` element
 * promises a screen-reader/keyboard user it behaves like a native button — which activates on
 * BOTH Enter and Space — but this one only ever wired `onKeyDown` for "Enter". A keyboard user
 * pressing Space (the more natural "activate" key muscle-memory, same as tapping a real button)
 * got nothing, while this row's own sibling control, `HelixMobileFlowTape`'s flow card
 * (src/features/helix/components/HelixMobileFlowTape.tsx), already handles both keys for the
 * identical role="button" pattern — this file was the inconsistent one.
 *
 * Does not render the component (no DOM-rendering harness for this family); asserts on source.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const src = readFileSync(
  join(process.cwd(), "src/features/helix/components/HelixFlowTable.tsx"),
  "utf8"
);

test("HelixFlowTable: the role=button ticker span activates on both Enter and Space", () => {
  const spanMatch = src.match(
    /className="helix-tape-symbol-text"[\s\S]*?role=\{onTickerClick \? "button" : undefined\}/
  );
  assert.ok(spanMatch, "expected the helix-tape-symbol-text span with its role=button wiring");
  const block = spanMatch![0];

  assert.match(
    block,
    /onKeyDown=\{[\s\S]*?\(e\.key === "Enter" \|\| e\.key === " "\)/,
    'expected the onKeyDown handler to check for BOTH "Enter" and " " (Space), not Enter alone'
  );
});

test("HelixFlowTable: Space is preventDefault'd on the ticker span (no page scroll, matches native button behavior)", () => {
  const spanMatch = src.match(
    /className="helix-tape-symbol-text"[\s\S]*?role=\{onTickerClick \? "button" : undefined\}/
  );
  assert.ok(spanMatch);
  const block = spanMatch![0];
  assert.match(
    block,
    /e\.key === "Enter" \|\| e\.key === " "\) \{\s*e\.preventDefault\(\);/,
    "expected preventDefault() before the activation call, so Space doesn't also scroll the page"
  );
});
