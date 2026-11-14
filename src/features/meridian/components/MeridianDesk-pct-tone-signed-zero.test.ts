/**
 * Regression (round 551, 2026-11-14 sign-ternary audit): `fmtPct` (MeridianDesk.tsx) used to
 * read its "+" prefix off the RAW `n >= 0`, then feed that same raw value to `.toFixed(1)`
 * separately. Native `toFixed` preserves the sign of a value whose rounded magnitude is exactly
 * zero (`(-0.02).toFixed(1) === "-0.0"`), so a genuinely near-flat EPS/revenue surprise or YoY
 * delta rendered the self-contradictory "-0.0%". `MeridianEarningsTabs.tsx` compounded this at
 * four call sites (EPS/Rev surprise, EPS/Rev YoY estimate), each deriving its own `bull`/`bear`
 * tone off the SAME raw value with no neutral option — so the identical near-flat value also
 * painted a hard color despite its own text reading flat. It also had its own private duplicate
 * of `fmtPct` (`fmtSurprisePct`), with the identical bug, removed in favor of the one shared,
 * now-fixed formatter.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fmtPct, pctBullBearTone } from "./MeridianDesk";

const tabsSrc = readFileSync(join(process.cwd(), "src/features/meridian/components/MeridianEarningsTabs.tsx"), "utf8");

test("fmtPct: a value that rounds to exactly 0.0% never prints a signed zero", () => {
  assert.equal(fmtPct(-0.02), "0.0%", "must not be \"-0.0%\"");
  assert.equal(fmtPct(0.02), "0.0%", "must not be \"+0.0%\"");
  assert.equal(fmtPct(0), "0.0%");
  assert.equal(fmtPct(-0), "0.0%");
});

test("fmtPct: ordinary signed percent keeps its sign", () => {
  assert.equal(fmtPct(1.2), "+1.2%");
  assert.equal(fmtPct(-1.2), "-1.2%");
  assert.equal(fmtPct(null), "—");
  assert.equal(fmtPct(undefined), "—");
});

test("pctBullBearTone: agrees with fmtPct's rounding — a near-flat value is neutral, not bull/bear", () => {
  assert.equal(pctBullBearTone(-0.02), "neutral");
  assert.equal(pctBullBearTone(0.02), "neutral");
  assert.equal(pctBullBearTone(1.2), "bull");
  assert.equal(pctBullBearTone(-1.2), "bear");
  assert.equal(pctBullBearTone(null), "neutral");
});

test("MeridianEarningsTabs: the four surprise/YoY tone call sites must route through pctBullBearTone, and the duplicate fmtSurprisePct must be gone", () => {
  assert.doesNotMatch(tabsSrc, /function fmtSurprisePct/, "the buggy private duplicate must be removed, not patched in place");
  assert.doesNotMatch(tabsSrc, /cal\.eps_surprise_pct >= 0 \? "bull" : "bear"/);
  assert.doesNotMatch(tabsSrc, /cal\.revenue_surprise_pct >= 0 \? "bull" : "bear"/);
  assert.doesNotMatch(tabsSrc, /earnings_yoy\.eps_yoy_pct >= 0 \? "bull" : "bear"/);
  assert.doesNotMatch(tabsSrc, /earnings_yoy\.revenue_yoy_pct >= 0 \? "bull" : "bear"/);
  assert.match(tabsSrc, /tone=\{pctBullBearTone\(cal\.eps_surprise_pct\)\}/);
  assert.match(tabsSrc, /tone=\{pctBullBearTone\(cal\.revenue_surprise_pct\)\}/);
  assert.match(tabsSrc, /tone=\{pctBullBearTone\(enrichment\.earnings_yoy\.eps_yoy_pct\)\}/);
  assert.match(tabsSrc, /tone=\{pctBullBearTone\(enrichment\.earnings_yoy\.revenue_yoy_pct\)\}/);
});
