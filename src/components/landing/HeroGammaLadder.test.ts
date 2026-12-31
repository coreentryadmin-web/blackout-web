import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ladderRows } from "./HeroGammaLadder";

test("ladderRows sorts levels high to low and skips missing ones", () => {
  const rows = ladderRows({ spot: 7431, call_wall: 7500, put_wall: 7300, flip: 7404 });
  assert.deepEqual(rows.map((r) => r.key), ["call", "spot", "flip", "put"]);
  const partial = ladderRows({ spot: 7431, call_wall: null, put_wall: 7300, flip: null });
  assert.deepEqual(partial.map((r) => r.key), ["spot", "put"]);
  const below = ladderRows({ spot: 7390, call_wall: 7500, put_wall: 7300, flip: 7404 });
  assert.deepEqual(below.map((r) => r.key), ["call", "flip", "spot", "put"]);
});

test("the hero shows the product, and headings are never asked for a bold their font lacks", () => {
  const css = readFileSync(join(process.cwd(), "src/app/marketing-redesign.css"), "utf8");
  const home = readFileSync(join(process.cwd(), "src/components/landing/RedesignHome.tsx"), "utf8");
  assert.match(css, /font-synthesis-weight:none/);
  assert.match(css, /\.rl :is\(\.btn-p,\.rl-btn-primary\)\{color:#010204\}/);
  assert.match(home, /vector-hero\.webp/);
});
