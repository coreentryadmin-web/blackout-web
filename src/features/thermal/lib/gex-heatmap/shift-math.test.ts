import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  shiftPercentForStrike,
  wallStrengthShift,
  fmtShiftPercentForStrike,
  fmtWallStrengthShiftPct,
  shiftToneFromPct,
  shiftToneForStrike,
} from "./shift-math";

describe("shiftPercentForStrike", () => {
  it("computes a positive percent when the value built", () => {
    // baseline 1_000_000 -> current 1_500_000 (delta +500_000): built +50%
    assert.equal(shiftPercentForStrike(1_500_000, 500_000), 50);
  });

  it("computes a NEGATIVE percent when the value melted, even from a negative baseline", () => {
    // baseline -1_000_000 -> current -1_500_000 (delta -500_000): melted further, -50%
    // (dividing by |baseline| keeps the sign tied to delta, not baseline's own sign)
    assert.equal(shiftPercentForStrike(-1_500_000, -500_000), -50);
  });

  it("computes a POSITIVE percent when a negative position built back toward zero", () => {
    // baseline -1_000_000 -> current -500_000 (delta +500_000): this "built" (less negative)
    // and should read +50%, not the confusing -50% a bare delta/baseline would give.
    assert.equal(shiftPercentForStrike(-500_000, 500_000), 50);
  });

  it("returns null when there is no delta", () => {
    assert.equal(shiftPercentForStrike(1_000_000, null), null);
    assert.equal(shiftPercentForStrike(1_000_000, undefined), null);
  });

  it("returns null (never Infinity/NaN) when the baseline is ~zero", () => {
    assert.equal(shiftPercentForStrike(500, 500), null); // baseline = 0
    assert.equal(shiftPercentForStrike(500.4, 500), null); // baseline = 0.4, floored out
  });

  it("returns null on non-finite inputs", () => {
    assert.equal(shiftPercentForStrike(NaN, 100), null);
    assert.equal(shiftPercentForStrike(100, Infinity), null);
  });
});

describe("wallStrengthShift (magnitude-based built/melted — side-agnostic)", () => {
  it("a CALL wall building reads built +50% (same as raw delta on the positive side)", () => {
    // baseline +1.0M -> current +1.5M: heavier, +50%
    assert.deepEqual(wallStrengthShift(1_500_000, 500_000), { pct: 50, built: true });
  });

  it("a PUT wall building (GEX going MORE negative) reads built +100% — NOT 'melted'", () => {
    // baseline -0.5M -> current -1.0M (delta -0.5M): the put wall GREW. Raw-delta convention would
    // mislabel this "melted -100%"; magnitude says built +100%.
    assert.deepEqual(wallStrengthShift(-1_000_000, -500_000), { pct: 100, built: true });
  });

  it("a PUT wall decaying toward zero reads MELTED -50% — NOT 'built'", () => {
    // baseline -1.0M -> current -0.5M (delta +0.5M): the put wall got LIGHTER. Raw-delta convention
    // (shiftPercentForStrike) calls this "+50% built"; magnitude correctly calls it melted -50%.
    assert.deepEqual(wallStrengthShift(-500_000, 500_000), { pct: -50, built: false });
  });

  it("a CALL wall decaying reads melted -50%", () => {
    // baseline +1.0M -> current +0.5M: lighter, -50%
    assert.deepEqual(wallStrengthShift(500_000, -500_000), { pct: -50, built: false });
  });

  it("verb and sign are ALWAYS consistent (built ⇔ pct ≥ 0) across sides", () => {
    for (const [cur, d] of [
      [1_500_000, 500_000],
      [-1_000_000, -500_000],
      [-500_000, 500_000],
      [500_000, -500_000],
    ] as const) {
      const r = wallStrengthShift(cur, d)!;
      assert.equal(r.built, r.pct >= 0, `built/sign mismatch for (${cur}, ${d})`);
    }
  });

  it("shares shiftPercentForStrike's guards: null on no-delta, ~zero baseline, non-finite", () => {
    assert.equal(wallStrengthShift(1_000_000, null), null);
    assert.equal(wallStrengthShift(1_000_000, undefined), null);
    assert.equal(wallStrengthShift(500, 500), null); // baseline 0
    assert.equal(wallStrengthShift(500.4, 500), null); // baseline 0.4 floored
    assert.equal(wallStrengthShift(NaN, 100), null);
    assert.equal(wallStrengthShift(100, Infinity), null);
  });
});

describe("fmtShiftPercentForStrike", () => {
  it("formats whole-percent shift labels with true minus sign", () => {
    assert.equal(fmtShiftPercentForStrike(1_500_000, 500_000), "+50%");
    assert.equal(fmtShiftPercentForStrike(-1_500_000, -500_000), "−50%");
    assert.equal(fmtShiftPercentForStrike(1_000_000, null), "—");
  });

  it("rounds to nearest whole percent like profile badges", () => {
    assert.equal(fmtShiftPercentForStrike(1_550_000, 550_000), "+55%");
    assert.equal(fmtShiftPercentForStrike(2_130_000, 1_130_000), "+113%");
  });

  // BUG THIS FIXES: plain `Math.round(pct)` ties toward +Infinity
  // (`Math.round(-2.5) === -2` but `Math.round(2.5) === 3`), so a melting strike sitting exactly
  // on a whole-percent tie rounded to a SMALLER magnitude than the identical-magnitude building
  // strike's mirror value — the same sign-biased rounding asymmetry already fixed in
  // `fmt-money.ts`'s `fmtPct` (2026-10-26) and `round-floats.ts`, just missed in this sibling
  // Thermal-desk formatter. Rounding `Math.abs(pct)` and reapplying `Math.sign(pct)` makes both
  // signs tie the same direction (away from zero), so equal-magnitude opposite shifts render as
  // equal-magnitude opposite labels.
  it("rounds ties by MAGNITUDE, then reapplies sign — equal-magnitude opposite shifts match", () => {
    // baseline 1,000,000 -> current 1,025,000 (delta +25,000): pct = +2.5, a real tie.
    assert.equal(fmtShiftPercentForStrike(1_025_000, 25_000), "+3%");
    // Mirror: baseline -1,000,000 -> current -1,025,000 (delta -25,000): pct = -2.5.
    // Before the fix this rendered "−2%" (wrong — a smaller magnitude than the +3% mirror above)
    // because `Math.round(-2.5)` is -2, not -3.
    assert.equal(fmtShiftPercentForStrike(-1_025_000, -25_000), "−3%");
  });

  it("a magnitude that rounds to exactly 0 reads \"0%\", never a misleading signed zero", () => {
    // baseline -1,000,000 -> current -1,003,000 (delta -3,000): pct = -0.3, rounds to 0.
    assert.equal(fmtShiftPercentForStrike(-1_003_000, -3_000), "0%");
  });
});

describe("fmtWallStrengthShiftPct", () => {
  it("formats a clean built/melted percent with the right sign", () => {
    assert.equal(fmtWallStrengthShiftPct(50), "+50%");
    assert.equal(fmtWallStrengthShiftPct(-50), "-50%");
    assert.equal(fmtWallStrengthShiftPct(null), "—");
    assert.equal(fmtWallStrengthShiftPct(undefined), "—");
    assert.equal(fmtWallStrengthShiftPct(NaN), "—");
  });

  // RED→GREEN proof (round539): GexShiftLeadersStrip.tsx and GexMatrixShiftBadge.tsx each used
  // to hand-roll `const sign = pct >= 0 ? "+" : ""; return `${sign}${pct.toFixed(0)}%`;` directly
  // on wallStrengthShift's RAW pct. That reproduction of the old buggy formatter demonstrates the
  // defect this function fixes:
  it("OLD buggy local formatter (reproduced here) renders self-contradictory near-zero labels", () => {
    const oldBuggyFmtPct = (pct: number): string => {
      const sign = pct >= 0 ? "+" : "";
      return `${sign}${pct.toFixed(0)}%`;
    };
    // A wall that melted by a hair (-0.3%, rounds to 0) rendered a spurious negative zero.
    assert.equal(oldBuggyFmtPct(-0.3), "-0%");
    // A wall that built by a hair (+0.3%, rounds to 0) rendered a plus sign on nothing.
    assert.equal(oldBuggyFmtPct(0.3), "+0%");
  });

  it("a wall that melted by a hair (-0.3%, rounds to 0) reads a plain \"0%\", never \"-0%\"", () => {
    assert.equal(fmtWallStrengthShiftPct(-0.3), "0%");
  });

  it("a wall that built by a hair (+0.3%, rounds to 0) reads a plain \"0%\", never \"+0%\"", () => {
    assert.equal(fmtWallStrengthShiftPct(0.3), "0%");
  });

  it("rounds ties by magnitude, then reapplies sign — matches fmtShiftPercentForStrike's convention", () => {
    assert.equal(fmtWallStrengthShiftPct(2.5), "+3%");
    assert.equal(fmtWallStrengthShiftPct(-2.5), "-3%");
  });

  it("end-to-end through wallStrengthShift: a near-zero magnitude change reads a plain \"0%\"", () => {
    // baseline -1,000,000 -> current -1,003,000: |current|=1,003,000 vs |baseline|=1,000,000,
    // magnitudeDelta=+3,000 -> pct=+0.3 (built by a hair) -> rounds to 0.
    const strength = wallStrengthShift(-1_003_000, -3_000);
    assert.equal(fmtWallStrengthShiftPct(strength?.pct), "0%");
  });
});

describe("shiftToneFromPct / shiftToneForStrike", () => {
  it("returns pos/neg for a clean non-zero shift, matching fmtShiftPercentForStrike's sign", () => {
    assert.equal(shiftToneFromPct(50), "pos");
    assert.equal(shiftToneFromPct(-50), "neg");
  });

  it("returns flat for null/non-finite input (no fabricated color)", () => {
    assert.equal(shiftToneFromPct(null), "flat");
    assert.equal(shiftToneFromPct(undefined), "flat");
    assert.equal(shiftToneFromPct(NaN), "flat");
  });

  // RED→GREEN proof (round 553): the two real call sites (GexHeatmap.tsx's ExposureProfile,
  // ThermalCompactMatrix.tsx's per-cell DR% badge) used to decide tone off the RAW $-delta
  // (`delta > 0` / `delta >= 0`) with no neutral branch, while their TEXT already rounds first via
  // `fmtShiftPercentForStrike`. A pct that rounds to 0 must read "flat" here — matching the "0%"
  // text — never "pos" or "neg".
  it("a magnitude that rounds to exactly 0 reads flat, never pos/neg — the exact bug this fixes", () => {
    assert.equal(shiftToneFromPct(0.3), "flat"); // old raw check: delta>0 -> would paint "pos"
    assert.equal(shiftToneFromPct(-0.3), "flat"); // old raw check: delta>=0 false -> would paint "neg"
  });

  it("an EXACTLY-unchanged $0 delta is flat, not 'melted' — the common real-world case", () => {
    // baseline 1,000,000 -> current 1,000,000 (delta 0): no change at all.
    assert.equal(shiftToneForStrike(1_000_000, 0), "flat");
    // The old raw check `shiftDelta > 0` is false for 0 -> would have painted "melted"/red.
    // The old raw check `shiftDelta >= 0` is true for 0 -> would have painted "built"/green.
    // Both are wrong for a value that is, in fact, unchanged.
  });

  it("shiftToneForStrike agrees with fmtShiftPercentForStrike's own rounded sign on real deltas", () => {
    for (const [cur, d] of [
      [1_500_000, 500_000], // +50% -> pos
      [-1_500_000, -500_000], // -50% -> neg
      [1_003_000, 3_000], // +0.3% -> flat
    ] as const) {
      const label = fmtShiftPercentForStrike(cur, d);
      const tone = shiftToneForStrike(cur, d);
      if (label.startsWith("+")) assert.equal(tone, "pos", `${cur},${d}: ${label}`);
      else if (label.startsWith("−")) assert.equal(tone, "neg", `${cur},${d}: ${label}`);
      else assert.equal(tone, "flat", `${cur},${d}: ${label}`);
    }
  });

  it("returns flat on no-delta / non-finite guards, same as shiftPercentForStrike", () => {
    assert.equal(shiftToneForStrike(1_000_000, null), "flat");
    assert.equal(shiftToneForStrike(1_000_000, undefined), "flat");
    assert.equal(shiftToneForStrike(NaN, 100), "flat");
  });
});
