import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Regression guard (round615 a11y sweep, 2026-11-14 — `outline-none`-reset-with-no-replacement
 * bug class, the sibling angle to round613's hand-rolled-dialog focus-trap sweep).
 *
 * The native-shell ticker search `<input>` (iOS Helix tape toolbar) carried `outline-none` in
 * its className with no `focus-visible:` replacement anywhere — not on the element itself, nor
 * in any `.helix-native-ticker-input` CSS rule (`globals.css`, `ios-native-compact-controls.css`,
 * `ios-native-organize.css` all only set sizing for this class, never a focus state). A keyboard
 * user tabbing to this real, interactive, `aria-label`'d search field got zero visual indication
 * of focus.
 */
const src = readFileSync(
  join(process.cwd(), "src/features/helix/components/FlowFeed.tsx"),
  "utf8"
);

test("the native-shell ticker search input resets the default outline AND has a focus-visible replacement", () => {
  const inputBlock = src.match(/aria-label="Search ticker"[\s\S]{0,900}/);
  assert.ok(inputBlock, 'expected to find the aria-label="Search ticker" <input> in FlowFeed.tsx');
  const block = inputBlock![0];

  assert.match(block, /outline-none/, "expected the input to reset the browser default outline");
  assert.match(
    block,
    /focus-visible:ring-2\b/,
    "expected a focus-visible:ring replacement — outline-none with no replacement leaves a " +
      "keyboard user with zero visual indication of focus on this ticker search input"
  );
});

test("the ticker search input's focus ring reuses its own established emerald/lime color, not an invented one", () => {
  const inputBlock = src.match(/aria-label="Search ticker"[\s\S]{0,900}/)![0];
  // The field's own border/text already use the rgba(0,230,118,…) / #a3e635 emerald-lime family.
  assert.match(
    inputBlock,
    /focus-visible:ring-\[rgba\(0,\s*230,\s*118,/,
    "expected the focus ring to reuse this same input's own rgba(0,230,118,…) border/text color " +
      "family rather than an unrelated color"
  );
});
