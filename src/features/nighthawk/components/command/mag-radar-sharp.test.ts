import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("the radar canvas is shown at exactly the size it was drawn", () => {
  const src = readFileSync("src/features/nighthawk/components/command/MagRadar.tsx", "utf8");
  // The bitmap is a whole number of pixels, and the CSS size comes from the bitmap, never the panel.
  assert.match(src, /cv\.width = Math\.floor\(r\.width \* D\)/);
  assert.match(src, /W = cv\.width \/ D;/);
  assert.match(src, /cv\.style\.width = `\$\{W\}px`/);
});
