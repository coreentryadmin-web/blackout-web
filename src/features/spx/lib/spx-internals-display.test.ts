import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anyInternalsEstimated,
  formatInternalReading,
  internalEstimatedTip,
  internalReadingTone,
} from "./spx-internals-display.ts";

test("formatInternalReading appends est. when proxy-derived", () => {
  assert.equal(formatInternalReading(250, true, 0), "250 est.");
  assert.equal(formatInternalReading(0.82, true, 2), "0.82 est.");
  assert.equal(formatInternalReading(250, false, 0), "250");
});

test("formatInternalReading returns dash for null", () => {
  assert.equal(formatInternalReading(null, false), "—");
});

test("anyInternalsEstimated is true when any field is estimated", () => {
  assert.equal(anyInternalsEstimated({ internals_estimated: { tick: true, trin: false, add: false } }), true);
  assert.equal(anyInternalsEstimated({ internals_estimated: { tick: false, trin: false, add: false } }), false);
  assert.equal(anyInternalsEstimated(undefined), false);
});

test("internalEstimatedTip names the field", () => {
  assert.match(internalEstimatedTip("tick"), /NYSE TICK/);
  assert.match(internalEstimatedTip("trin"), /TRIN/);
});

// Regression for the SpxSniperHeader TICK/ADD tone bug: `(desk?.tick ?? 0) >= 0 ? "bull" :
// "bear"` painted a hard bullish green pill on a genuinely flat/zero NYSE TICK or ADD reading
// (the honest text for which is a plain, unsigned "0" — see `formatInternalReading`) and on a
// missing reading too (`null ?? 0` takes the same `>= 0` branch as a real 0). RED under the old
// inline ternary: `(0 >= 0 ? "bull" : "bear") === "bull"`; GREEN here requires a real third state.
test("internalReadingTone is neutral on an exact-zero reading, not bull", () => {
  assert.equal(internalReadingTone(0), "neutral");
});

test("internalReadingTone is neutral when the reading is missing, not bull", () => {
  assert.equal(internalReadingTone(null), "neutral");
  assert.equal(internalReadingTone(undefined), "neutral");
});

test("internalReadingTone is bull/bear for a genuine positive/negative reading", () => {
  assert.equal(internalReadingTone(176), "bull");
  assert.equal(internalReadingTone(-176), "bear");
});

test("internalReadingTone is neutral for a non-finite reading", () => {
  assert.equal(internalReadingTone(NaN), "neutral");
  assert.equal(internalReadingTone(Infinity), "neutral");
});
