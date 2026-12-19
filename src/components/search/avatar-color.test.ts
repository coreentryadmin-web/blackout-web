import { test } from "node:test";
import assert from "node:assert/strict";
import { accentFromPixels } from "./avatar-color";

const px = (...rgba: number[][]) => rgba.flat();

test("gray/black/white only → null", () => {
  assert.equal(accentFromPixels(px([0, 0, 0, 255], [255, 255, 255, 255], [128, 128, 128, 255])), null);
});

test("picks the colorful pixels and lifts them", () => {
  const c = accentFromPixels(px([0, 0, 0, 255], [20, 120, 40, 255], [30, 140, 50, 255]));
  assert.ok(c && /^#[0-9a-f]{6}$/.test(c));
  const g = parseInt(c!.slice(3, 5), 16);
  const r = parseInt(c!.slice(1, 3), 16);
  assert.ok(g > r, "green dominant");
  assert.ok(g >= 200, "lifted");
});
