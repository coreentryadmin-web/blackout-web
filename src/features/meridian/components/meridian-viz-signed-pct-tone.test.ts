/**
 * Regression (round 551, 2026-11-14 sign-ternary audit): `fmtSignedPct` used to read its "+"
 * prefix off the RAW value, then feed that same raw value to `.toFixed(dp)` separately. Native
 * `toFixed` preserves the sign of a value whose rounded magnitude is exactly zero
 * (`(-0.02).toFixed(1) === "-0.0"`), so a genuinely near-flat distance/reaction/upside rendered
 * the self-contradictory "-0.0%". Three call sites (gamma-wall ladder distance, earnings-
 * reaction bar, price-target upside) each independently keyed color off the SAME raw value with
 * only a two-way bull/bear split, so the identical near-flat value also painted a hard color.
 * `pctTone` must share `fmtSignedPct`'s rounding so text and color can never disagree.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fmtSignedPct, pctTone, roundedPctAt } from "./meridian-viz";

const src = readFileSync(join(process.cwd(), "src/features/meridian/components/meridian-viz.tsx"), "utf8");

test("fmtSignedPct: a value that rounds to exactly 0.0% never prints a signed zero", () => {
  assert.equal(fmtSignedPct(-0.02), "0.0%", "must not be \"-0.0%\"");
  assert.equal(fmtSignedPct(0.02), "0.0%", "must not be \"+0.0%\"");
  assert.equal(fmtSignedPct(0), "0.0%");
  assert.equal(fmtSignedPct(-0), "0.0%");
});

test("fmtSignedPct: ordinary signed percent keeps its sign", () => {
  assert.equal(fmtSignedPct(1.2), "+1.2%");
  assert.equal(fmtSignedPct(-1.2), "-1.2%");
  assert.equal(fmtSignedPct(null), "—");
});

test("pctTone: agrees with fmtSignedPct's rounding — a near-flat value is flat, not bull/bear", () => {
  assert.equal(pctTone(-0.02), "flat");
  assert.equal(pctTone(0.02), "flat");
  assert.equal(pctTone(1.2), "bull");
  assert.equal(pctTone(-1.2), "bear");
  assert.equal(pctTone(null), "flat");
});

test("roundedPctAt: rounds at the given precision", () => {
  assert.equal(roundedPctAt(1.236, 2), 1.24);
  assert.equal(roundedPctAt(1.27, 1), 1.3);
});

test("meridian-viz: the three bull/bear color call sites must route through the shared pctTone helper", () => {
  assert.doesNotMatch(
    src,
    /l\.distPct >= 0 \? "mv-bull" : "mv-bear"/,
    "ladder distance color must not regress to a raw >= 0 comparison"
  );
  assert.doesNotMatch(
    src,
    /p\.reactionPct >= 0 \? "mv-bull" : "mv-bear"/,
    "beat reaction color must not regress to a raw >= 0 comparison"
  );
  assert.doesNotMatch(
    src,
    /rail\.upsidePct >= 0 \? "mv-bull" : "mv-bear"/,
    "price-target upside color must not regress to a raw >= 0 comparison"
  );
  assert.match(src, /pctTone\(l\.distPct\)/);
  assert.match(src, /pctTone\(p\.reactionPct\)/);
  assert.match(src, /pctTone\(rail\.upsidePct\)/);
  // all three must have a real neutral fallback, not just bull/bear
  const mvNeutralCount = (src.match(/"mv-neutral"/g) ?? []).length;
  assert.ok(mvNeutralCount >= 3, "all three fixed call sites must offer an mv-neutral fallback");
});

/**
 * Regression (round 565, 2026-11-14): `MeridianTrajectory`'s surprise-% bar fill and surprise
 * chip were the fourth, unfixed instance of the exact same bug the three call sites above were
 * fixed for in #7963 — both still keyed color AND the "+"/toFixed(1) text off the RAW
 * `p.surprisePct >= 0` with no flat state, so an EPS surprise of e.g. +0.02% (a real beat, but
 * one that rounds to 0.0 at the displayed precision) painted a hard "mv-bull" bar/chip right next
 * to its own "+0.0%" text — the identical self-contradiction `fmtSignedPct`/`pctTone` exist to
 * prevent, just at a fourth call site nobody had swept yet.
 */
test("meridian-viz: MeridianTrajectory's surprise-% color/text must also route through pctTone/fmtSignedPct", () => {
  assert.doesNotMatch(
    src,
    /p\.surprisePct >= 0 \? "mv-bull" : "mv-bear"/,
    "trajectory surprise color must not regress to a raw >= 0 comparison"
  );
  assert.doesNotMatch(
    src,
    /\$\{p\.surprisePct >= 0 \? "\+" : ""\}\$\{p\.surprisePct\.toFixed\(1\)\}/,
    "trajectory surprise text must not regress to raw sign + bare toFixed"
  );
  assert.match(src, /pctTone\(p\.surprisePct, 1\)/);
  assert.match(src, /fmtSignedPct\(p\.surprisePct, 1\)/);
});
