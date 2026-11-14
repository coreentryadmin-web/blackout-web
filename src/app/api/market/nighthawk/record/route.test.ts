import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

describe("GET /api/market/nighthawk/record", () => {
  test("roundFloats at the API boundary (source scan — sibling hunt/edition routes wrap)", () => {
    const src = readFileSync(new URL("./route.ts", import.meta.url), "utf8");
    assert.match(src, /import \{ roundFloats \} from "@\/lib\/round-floats"/);
    assert.match(src, /NextResponse\.json\(\s*roundFloats\(/);
  });

  // BUG FIX (2026-11-14): `avg_return_pct`/`avg_return_pct_edge` (and the per-segment
  // `avg_return_pct` in segmentWire) are direction-signed average realized returns — a
  // losing window's average is genuinely negative — but the route used to round them with
  // plain `Math.round(v * 100) / 100`, which ties toward +Infinity: `Math.round(-12.5)
  // === -12` while `Math.round(12.5) === 13`. A losing average sitting exactly on a 2dp
  // tie therefore rounded to a SMALLER magnitude than its identical-size winning mirror —
  // the route silently flattered a loss. Fixed by rounding the magnitude first and
  // reapplying the sign (`round2`, same pattern as zerodte/record.ts's own `round2` and
  // fmt-money.ts's `fmtPct`), verified both by source-scan and by re-exercising the exact
  // rounding rule the route now states (the handler itself needs a live request + DB to
  // invoke end-to-end, so the rule is re-implemented here the same way the sibling
  // edition/route.test.ts already does for its own pure logic).
  test("avg_return_pct rounding is sign-preserving at an exact 2dp tie (source scan)", () => {
    const src = readFileSync(new URL("./route.ts", import.meta.url), "utf8");
    assert.match(
      src,
      /const round2 = \(v: number\): number => Math\.sign\(v\) \* \(Math\.round\(Math\.abs\(v\) \* 100\) \/ 100\);/,
      "route.ts must round avg_return_pct's MAGNITUDE first and reapply the sign"
    );
    assert.doesNotMatch(
      src,
      /Math\.round\(metrics\.avg_return_pct(_edge)? \* 100\) \/ 100/,
      "the naive, sign-biased Math.round(v * 100) / 100 pattern must not reappear on a signed field"
    );
    assert.doesNotMatch(
      src,
      /Math\.round\(seg\.avg_return_pct \* 100\) \/ 100/,
      "segmentWire's avg_return_pct must not use the naive, sign-biased pattern either"
    );
  });

  test("the sign-preserving round2 rule itself: a losing average rounds to the same magnitude as its winning mirror", () => {
    // -0.125/+0.125 are exact binary fractions (-1/8, 1/8), so *100 lands exactly on a
    // +-12.5 tie, not merely close to one — the same genuine-tie fixture the sibling
    // zerodte/record.test.ts fix uses.
    const round2 = (v: number): number => Math.sign(v) * (Math.round(Math.abs(v) * 100) / 100);

    // Pre-fix (`Math.round(v * 100) / 100`) this pair was asymmetric: -0.125 -> -0.12 but
    // +0.125 -> +0.13 — a losing window's average read as a SMALLER loss than an
    // identical-size winning window's average read as a gain.
    assert.equal(round2(-0.125), -0.13);
    assert.equal(round2(0.125), 0.13);
    assert.equal(Math.abs(round2(-0.125)), Math.abs(round2(0.125)), "mirror-image averages must round to equal magnitudes");

    // Pre-fix behavior, named explicitly so the regression is unmistakable if it ever
    // reappears: plain Math.round(v*100)/100 on the same tie.
    const naiveRound2 = (v: number): number => Math.round(v * 100) / 100;
    assert.equal(naiveRound2(-0.125), -0.12, "sanity: this is the exact bug the fix removes");
    assert.equal(naiveRound2(0.125), 0.13);
    assert.notEqual(Math.abs(naiveRound2(-0.125)), Math.abs(naiveRound2(0.125)), "the naive pattern is the asymmetric one being fixed");
  });
});
