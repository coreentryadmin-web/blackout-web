import { test } from "node:test";
import assert from "node:assert/strict";
import { ladderRows } from "./HeroGammaLadder";

test("ladderRows sorts levels high to low and skips missing ones", () => {
  const rows = ladderRows({ spot: 7431, call_wall: 7500, put_wall: 7300, flip: 7404 });
  assert.deepEqual(rows.map((r) => r.key), ["call", "spot", "flip", "put"]);
  const partial = ladderRows({ spot: 7431, call_wall: null, put_wall: 7300, flip: null });
  assert.deepEqual(partial.map((r) => r.key), ["spot", "put"]);
  const below = ladderRows({ spot: 7390, call_wall: 7500, put_wall: 7300, flip: 7404 });
  assert.deepEqual(below.map((r) => r.key), ["call", "flip", "spot", "put"]);
});
