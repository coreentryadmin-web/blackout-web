import assert from "node:assert/strict";
import { test } from "node:test";

import {
  legacyZoneLabel,
  roundedSigned1dp,
  signedDistanceDollars,
  signedDistancePct,
} from "./legacy-play-geometry.tsx";

// The bug: LegacyManageGeometry's zoneLabel always rendered live-position command language for
// the two extreme progress zones ("below stop — cut the position" / "at/above target — take
// profit") regardless of play status. For a WATCH or SKIP play there is no open position to cut
// or take profit on — the stock merely sits beyond where a hypothetical entry's stop/target band
// would put it. `legacyZoneLabel` is the extracted pure function; it must reword only those two
// extreme branches for WATCH/SKIP, leaving OPEN/HOLD/TRIM/CLOSED and the three middle-zone labels
// unchanged.

test("legacyZoneLabel: progress<=0 uses live-position language for OPEN/HOLD/TRIM/CLOSED", () => {
  assert.equal(legacyZoneLabel(0, "OPEN"), "below stop — cut the position");
  assert.equal(legacyZoneLabel(-0.2, "HOLD"), "below stop — cut the position");
  assert.equal(legacyZoneLabel(0, "TRIM"), "below stop — cut the position");
  assert.equal(legacyZoneLabel(0, "CLOSED"), "below stop — cut the position");
});

test("legacyZoneLabel: progress>=1 uses live-position language for OPEN/HOLD/TRIM/CLOSED", () => {
  assert.equal(legacyZoneLabel(1, "OPEN"), "at/above target — take profit");
  assert.equal(legacyZoneLabel(1.3, "HOLD"), "at/above target — take profit");
  assert.equal(legacyZoneLabel(1, "TRIM"), "at/above target — take profit");
  assert.equal(legacyZoneLabel(1, "CLOSED"), "at/above target — take profit");
});

test("legacyZoneLabel: progress<=0 is reworded (no 'cut the position') for WATCH/SKIP — this is the bug fix", () => {
  const watch = legacyZoneLabel(0, "WATCH");
  const skip = legacyZoneLabel(-0.4, "SKIP");
  assert.equal(watch, "already below stop — would be invalidated");
  assert.equal(skip, "already below stop — would be invalidated");
  assert.ok(!watch!.includes("cut the position"));
  assert.ok(!skip!.includes("cut the position"));
});

test("legacyZoneLabel: progress>=1 is reworded (no 'take profit') for WATCH/SKIP — this is the bug fix", () => {
  const watch = legacyZoneLabel(1, "WATCH");
  const skip = legacyZoneLabel(1.1, "SKIP");
  assert.equal(watch, "already at/above target before entry");
  assert.equal(skip, "already at/above target before entry");
  assert.ok(!watch!.includes("take profit"));
  assert.ok(!skip!.includes("take profit"));
});

test("legacyZoneLabel: the three middle-zone labels are status-independent (untouched by the fix)", () => {
  for (const status of ["OPEN", "HOLD", "TRIM", "CLOSED", "WATCH", "SKIP"] as const) {
    assert.equal(legacyZoneLabel(0.1, status), "near stop — elevated risk");
    assert.equal(legacyZoneLabel(0.5, status), "mid-range — hold per plan");
    assert.equal(legacyZoneLabel(0.85, status), "nearing target — watch for exit");
  }
});

test("legacyZoneLabel: null/undefined progress returns null regardless of status", () => {
  assert.equal(legacyZoneLabel(null, "OPEN"), null);
  assert.equal(legacyZoneLabel(undefined, "WATCH"), null);
});

test("legacyZoneLabel: boundary values 0.3 and 0.7 land in the mid-range bucket (exclusive comparisons preserved)", () => {
  assert.equal(legacyZoneLabel(0.3, "OPEN"), "mid-range — hold per plan");
  assert.equal(legacyZoneLabel(0.7, "OPEN"), "mid-range — hold per plan");
});

// REGRESSION (2026-11-14 audit finding): the stop/target distance readout built its "+"/"" prefix
// off the RAW signed dollars/pct value and handed that same raw value to a separate toFixed()
// call. Native toFixed preserves the original sign even when the rounded magnitude is exactly
// zero, so a live spot sitting a fraction of a cent on either side of a round stop/target level
// (a routine occurrence — stop/target levels are round numbers, spot is a continuously-moving
// live price) rendered a self-contradictory "-0.00 / -0.0%" instead of "0.00 / 0.0%".
test("signedDistanceDollars: a tiny negative distance that rounds to 0.00 never prints a self-contradictory '-0.00'", () => {
  // stop $190.00, spot $190.0003 -> dollars = -0.0003 -> rounds to 0.00 in magnitude
  assert.equal(signedDistanceDollars(-0.0003), "0.00");
});

test("signedDistanceDollars: a tiny positive distance that rounds to 0.00 never prints a stray '+0.00'", () => {
  assert.equal(signedDistanceDollars(0.0003), "0.00");
});

test("signedDistanceDollars: genuine nonzero signed distances are unaffected", () => {
  assert.equal(signedDistanceDollars(1.236), "+1.24");
  assert.equal(signedDistanceDollars(-1.236), "-1.24");
});

test("signedDistancePct: a tiny negative pct that rounds to 0.0 never prints a self-contradictory '-0.0%'", () => {
  const pct = ((190.0 - 190.0003) / 190.0003) * 100;
  assert.ok(pct < 0 && pct > -0.05, `fixture must be a genuine tiny-negative near-zero pct, got ${pct}`);
  assert.equal(signedDistancePct(pct), "0.0%");
});

test("signedDistancePct: genuine nonzero signed percents are unaffected", () => {
  assert.equal(signedDistancePct(2.34), "+2.3%");
  assert.equal(signedDistancePct(-2.34), "-2.3%");
});

// REGRESSION (round 570, 2026-11-14 — repo-wide toFixed(0|1)-adjacent-sign-ternary grep,
// PlayTerminal.tsx's ManagePanel/PnlPanel and CommandDeck.tsx's session P&L cockpit). Each of
// those call sites built a "+"/"" text prefix AND a separate bull/bear tone class off the SAME
// raw, unrounded value, then independently truncated that raw value via `.toFixed(1)` for
// display — so a tiny negative value (e.g. session P&L of -0.03%, or -0.03R) painted a decisive
// "nh-deck-neg" (red) tone while its own text rendered the self-contradictory "-0.0" (native
// `toFixed` preserves the original sign even once the rounded magnitude is exactly zero).
// `roundedSigned1dp` is the fix: round ONCE, then derive both the sign prefix and the tone from
// that single rounded value, so a magnitude that rounds to zero is always a signless, toneless 0.
test("roundedSigned1dp: a tiny negative value that rounds to 0.0 collapses to a signless zero", () => {
  const r = roundedSigned1dp(-0.03);
  // `r` may be JS negative zero (Math.sign(-0.03) * 0 === -0) — that's fine and expected; what
  // matters is that it behaves as zero for every comparison/formatting a call site performs.
  assert.equal(Math.abs(r), 0, "magnitude 0.03 rounds to 0 at 1dp");
  assert.equal(r.toFixed(1), "0.0", "never the self-contradictory '-0.0'");
  assert.equal(r > 0 ? "+" : "", "", "no stray '+' prefix");
  // The exact tone ternary every fixed call site now uses — must land neutral, not bear.
  const tone = r > 0 ? "nh-deck-pos" : r < 0 ? "nh-deck-neg" : "";
  assert.equal(tone, "", "a value that rounds to zero must never paint bull/bear — it's flat");
});

test("roundedSigned1dp: a tiny positive value that rounds to 0.0 never gets a stray '+' or bull tone", () => {
  const r = roundedSigned1dp(0.03);
  assert.equal(Math.abs(r), 0);
  assert.equal(r.toFixed(1), "0.0");
  const tone = r > 0 ? "nh-deck-pos" : r < 0 ? "nh-deck-neg" : "";
  assert.equal(tone, "");
});

test("roundedSigned1dp: genuine nonzero signed values round normally and keep their tone", () => {
  const pos = roundedSigned1dp(5.46);
  assert.equal(pos, 5.5);
  assert.equal(pos > 0 ? "nh-deck-pos" : "nh-deck-neg", "nh-deck-pos");

  const neg = roundedSigned1dp(-5.46);
  assert.equal(neg, -5.5);
  assert.equal(neg < 0 ? "nh-deck-neg" : "nh-deck-pos", "nh-deck-neg");
});

test("roundedSigned1dp: unit-less — works identically for R-multiples (CommandDeck's session P&L)", () => {
  // A session that is flat to within rounding (e.g. +0.02R on one leg, -0.04R on another netting
  // to -0.02R) must never render a colored "-0.0R".
  assert.equal(Math.abs(roundedSigned1dp(-0.02)), 0);
  assert.equal(roundedSigned1dp(-0.02).toFixed(1), "0.0");
});
