import { test } from "node:test";
import assert from "node:assert/strict";
import {
  zeroGammaFlip,
  cumulativeGammaFlip,
  wallsFromStrikeTotals,
} from "./thermal-matrix-mirror.mjs";
// ORACLE PARITY imports — the real production functions `thermal-matrix-validator.mjs`'s own
// header claims these are "faithful ports" / "EXACT ported algorithm" of. Real source, not a
// second hand-copy: run with `--experimental-test-module-mocks` (see run-tests.mjs) so tsx can
// load this .ts module from a .mjs test.
import {
  zeroGammaFlip as realZeroGammaFlip,
  cumulativeGammaFlip as realCumulativeGammaFlip,
  wallsFromStrikeTotals as realWallsFromStrikeTotals,
} from "../../../src/lib/providers/gex-cross-validation-core.ts";

test("mirror zeroGammaFlip: basic per-strike crossing near spot matches real", () => {
  const strikeTotals = { "95": -5, "100": 3, "105": 1 };
  const spot = 100;
  assert.equal(zeroGammaFlip(strikeTotals, spot), realZeroGammaFlip(strikeTotals, spot));
});

test("ORACLE PARITY — zeroGammaFlip: lone far-strike crossing with no plausible cumulative "
  + "fallback must return null, not the far-off level (the drift this file's fix caught)", () => {
  // One per-strike sign crossing at ~54.17 (46% away from spot=100 — implausible), and the
  // cumulative-sum crossing (the fallback) lands at ~86.11, 13.9% away — also beyond the real
  // function's 12% plausibility band. The real function therefore returns null (no honest flip
  // exists in this book); a mirror missing the plausibility filter instead returns the far
  // per-strike crossing directly, fabricating a level production correctly suppresses.
  const strikeTotals = { "50": -10, "55": 2, "90": 9, "96": 2 };
  const spot = 100;
  const real = realZeroGammaFlip(strikeTotals, spot);
  const mirror = zeroGammaFlip(strikeTotals, spot);
  assert.equal(real, null, "sanity: real production function should reject this book as implausible");
  assert.equal(mirror, real, "mirror must agree with production — not fabricate a far-strike level");
});

test("ORACLE PARITY — zeroGammaFlip: falls through to a plausible cumulative crossing when the "
  + "lone per-strike crossing is implausible but the cumulative fallback lands near spot", () => {
  // Per-strike crossing far from spot (implausible), but the cumulative-sum crossing lands
  // within the 12% band this time, so both real and mirror must return that fallback level.
  const strikeTotals = { "50": -10, "55": 2, "95": 3, "100": 6 };
  const spot = 100;
  const real = realZeroGammaFlip(strikeTotals, spot);
  const mirror = zeroGammaFlip(strikeTotals, spot);
  assert.notEqual(real, null, "sanity: this book should resolve via the cumulative fallback");
  assert.equal(mirror, real);
});

test("ORACLE PARITY — zeroGammaFlip: no spot supplied (spot=0) returns the last raw crossing, "
  + "unfiltered, matching real behavior", () => {
  const strikeTotals = { "50": -10, "55": 2, "90": -9, "96": 4 };
  const real = realZeroGammaFlip(strikeTotals, 0);
  const mirror = zeroGammaFlip(strikeTotals, 0);
  assert.equal(mirror, real);
});

test("mirror cumulativeGammaFlip matches real on a simple net-short-to-net-long book", () => {
  const strikeTotals = { "90": -5, "95": -2, "100": 4, "105": 6 };
  const spot = 100;
  assert.equal(cumulativeGammaFlip(strikeTotals, spot), realCumulativeGammaFlip(strikeTotals, spot));
});

test("mirror cumulativeGammaFlip returns null for net-short-everywhere, matching real "
  + "(real's net_short_everywhere branch)", () => {
  const strikeTotals = { "90": -5, "95": -2, "100": -4, "105": -6 };
  const spot = 100;
  assert.equal(realCumulativeGammaFlip(strikeTotals, spot), null);
  assert.equal(cumulativeGammaFlip(strikeTotals, spot), null);
});

test("ORACLE PARITY — wallsFromStrikeTotals: an exact gamma tie must keep the LOWER strike "
  + "(the drift this file's fix caught — the pre-fix mirror used raw object key order instead "
  + "of sorting, so it could keep whichever strike the object happened to list first)", () => {
  // Decimal string keys enumerate in INSERTION order (not numeric order) per the V8 spec rule
  // the real function's own comment documents — deliberately inserted descending here so an
  // unsorted scan would pick the wrong (higher) strike on the tie.
  const strikeTotals = { "710.5": 100, "705.5": 100, "700.5": -50 };
  const spot = 650;
  const real = realWallsFromStrikeTotals(strikeTotals, spot);
  const mirror = wallsFromStrikeTotals(strikeTotals, spot);
  assert.equal(real.callWall, 705.5, "sanity: real production keeps the lower tied strike");
  assert.equal(mirror.pos, real.callWall, "mirror must match production's tie-break, not object key order");
  assert.equal(mirror.neg, real.putWall);
});

test("ORACLE PARITY — wallsFromStrikeTotals: side-constrained walls (call above spot, put "
  + "below) match real across several strikes, no ties", () => {
  const strikeTotals = { "90": -3, "95": -10, "100": 2, "105": 8, "110": 4 };
  const spot = 100;
  const real = realWallsFromStrikeTotals(strikeTotals, spot);
  const mirror = wallsFromStrikeTotals(strikeTotals, spot);
  assert.equal(mirror.pos, real.callWall);
  assert.equal(mirror.neg, real.putWall);
});

test("ORACLE PARITY — wallsFromStrikeTotals: unconstrained (no spot) matches real global argmax", () => {
  const strikeTotals = { "90": -3, "95": -10, "100": 2, "105": 8 };
  const real = realWallsFromStrikeTotals(strikeTotals, undefined);
  const mirror = wallsFromStrikeTotals(strikeTotals, undefined);
  assert.equal(mirror.pos, real.callWall);
  assert.equal(mirror.neg, real.putWall);
});
