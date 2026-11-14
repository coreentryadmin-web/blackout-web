import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fmtPct, roundedPct, vixChangeTone } from "./HelixRegimeRibbon";

const root = join(process.cwd(), "src/features/helix/components");

test("fmtPct: ordinary signed one-decimal percent", () => {
  assert.equal(fmtPct(1.2), "+1.2%");
  assert.equal(fmtPct(-1.2), "-1.2%");
});

// REGRESSION (round 551, 2026-11-14 sign-ternary audit): fmtPct used to read the "+" prefix off
// the RAW n >= 0, then feed that same raw value to .toFixed(1) separately — native toFixed
// preserves the sign of a value whose rounded magnitude is exactly zero
// ((-0.03).toFixed(1) === "-0.0"), so a near-flat VIX session move rendered the
// self-contradictory "-0.0%"/"+0.0%".
test("fmtPct: a move that rounds to exactly 0.0% never prints a signed zero", () => {
  assert.equal(fmtPct(-0.03), "0.0%", "must not be \"-0.0%\"");
  assert.equal(fmtPct(0.03), "0.0%", "must not be \"+0.0%\"");
  assert.equal(fmtPct(0), "0.0%");
  assert.equal(fmtPct(-0), "0.0%");
});

// REGRESSION (round 551, 2026-11-14): the color span used to key off the SAME raw n >= 0 with
// only a two-way red/green split and no neutral option — so the identical near-flat move that
// now renders the honest "0.0%" text above used to still paint a hard color. vixChangeTone must
// agree with fmtPct's rounding: anything that rounds to a signed zero is "flat", never
// "rising"/"falling".
test("vixChangeTone: agrees with fmtPct's rounding — a near-flat move is flat, not rising/falling", () => {
  assert.equal(vixChangeTone(-0.03), "flat");
  assert.equal(vixChangeTone(0.03), "flat");
  assert.equal(vixChangeTone(1.25), "rising");
  assert.equal(vixChangeTone(-1.25), "falling");
});

test("roundedPct: rounds to one decimal", () => {
  assert.equal(roundedPct(1.26), 1.3);
  assert.equal(roundedPct(-1.24), -1.2);
});

test("HelixRegimeRibbon: color/text wiring must route through the shared, rounding-consistent helpers", () => {
  const src = readFileSync(join(root, "HelixRegimeRibbon.tsx"), "utf8");
  assert.doesNotMatch(
    src,
    /vix\.change_pct\s*(!=\s*null\s*&&\s*)?vix\.change_pct\s*>=\s*0/,
    "must not regress to a raw >= 0 comparison for the change% color"
  );
  assert.match(src, /vixChangeTone\(vix\.change_pct\)/, "color must use the shared tone helper");
  assert.match(src, /text-mute/, "a flat/null move must fall back to the neutral color, not default to red or green");
});
