/**
 * Regression (round 551, 2026-11-14 sign-ternary audit): the column header's day-change text
 * AND color used to be decided off the SAME raw, unrounded `headerChangePct` — `fmtHeaderPct`
 * read its "+" prefix off `n >= 0` then fed the raw value to `.toFixed(2)` separately (native
 * toFixed preserves the sign of a value whose rounded magnitude is exactly zero:
 * `(-0.004).toFixed(2) === "-0.00"`), and the color span's `changeUp` used the identical raw
 * `(headerChangePct ?? 0) >= 0` with only a two-way up/down split. A near-flat column day-change
 * — ordinary, not contrived — could render the self-contradictory "-0.00%" text AND a hard
 * red/green color. `roundedHeaderPct`/`headerChangeTone` share one rounding step so text and
 * color can never disagree again.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fmtHeaderPct, headerChangeTone, roundedHeaderPct } from "./ThermalTripleDesk";

const src = readFileSync(join(process.cwd(), "src/features/thermal/components/ThermalTripleDesk.tsx"), "utf8");

test("fmtHeaderPct: a change that rounds to exactly 0.00% never prints a signed zero", () => {
  assert.equal(fmtHeaderPct(-0.004), "0.00%", "must not be \"-0.00%\"");
  assert.equal(fmtHeaderPct(0.004), "0.00%", "must not be \"+0.00%\"");
  assert.equal(fmtHeaderPct(0), "0.00%");
  assert.equal(fmtHeaderPct(-0), "0.00%");
});

test("fmtHeaderPct: ordinary signed changes keep their sign", () => {
  assert.equal(fmtHeaderPct(1.2), "+1.20%");
  assert.equal(fmtHeaderPct(-1.2), "-1.20%");
});

test("headerChangeTone: agrees with fmtHeaderPct's rounding — a near-flat change is flat, not up/down", () => {
  assert.equal(headerChangeTone(-0.004), "flat");
  assert.equal(headerChangeTone(0.004), "flat");
  assert.equal(headerChangeTone(1.2), "up");
  assert.equal(headerChangeTone(-1.2), "down");
});

test("roundedHeaderPct: rounds to 2 decimals", () => {
  assert.equal(roundedHeaderPct(1.236), 1.24);
  assert.equal(roundedHeaderPct(-1.234), -1.23);
});

test("ThermalTripleDesk: header color/text wiring must route through the shared, rounding-consistent helpers", () => {
  assert.doesNotMatch(
    src,
    /const changeUp = \(headerChangePct \?\? 0\) >= 0/,
    "must not regress to a raw >= 0 comparison for the header color"
  );
  assert.match(src, /headerChangeTone\(headerChangePct\)/, "color must use the shared tone helper");
  assert.match(src, /"is-flat": headerTone === "flat"/, "a flat/near-zero change must render the neutral tone, not default to up/down");
});
