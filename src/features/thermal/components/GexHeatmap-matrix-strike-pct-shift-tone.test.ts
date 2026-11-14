/**
 * Regression (round 572, 2026-11-14): round 553's fix
 * (`GexHeatmap-ThermalCompactMatrix-shift-tone.test.ts`) closed this exact bug class for
 * `GexHeatmap.tsx`'s `ExposureProfile` strip and `ThermalCompactMatrix.tsx`'s per-cell DR%
 * badge, but missed a THIRD call site reading the same raw `shiftDelta` directly: the strike
 * column's own matrix drift badge (`<td className="thermal-matrix-strike-cell">`'s
 * `.thermal-matrix-strike-pct` span), which painted `text-bull`/`text-bear` off
 * `shiftDelta != null && shiftDelta >= 0` with no neutral branch, while `shiftPctLabel` a few
 * lines above it already rounds first via `fmtShiftPercentForStrike`. A strike whose shift
 * rounds to a displayed "0%" (e.g. an exactly-unchanged $0 delta, where `0 >= 0` is true) still
 * painted bull-green even though the text next to it reads a plain, unsigned "0%".
 *
 * Too large to exercise through a full render in this test file (same discipline as every
 * sibling `GexHeatmap-*.test.ts` in this directory) — the regression is pinned at the source
 * level: this call site must route tone through the rounding-consistent `shiftToneFromPct`
 * helper (shift-math.ts) and must never reintroduce the raw two-way `shiftDelta >= 0` decision.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(
  join(process.cwd(), "src/features/thermal/components/GexHeatmap.tsx"),
  "utf8"
);

test("GexHeatmap: matrix strike-column drift badge tone routes through shiftToneFromPct", () => {
  assert.match(
    src,
    /const shiftTone = shiftToneFromPct\(shiftPercentForStrike\(rowTotal, shiftDelta\)\);/,
    "the matrix strike-column drift badge must derive tone from the SAME rounded pct its " +
      "shiftPctLabel text uses, not the raw shiftDelta"
  );
  assert.match(
    src,
    /shiftTone === "pos" \? "text-bull" : shiftTone === "neg" \? "text-bear" : undefined/,
    "the badge must have a neutral (no class) branch, not just bull/bear"
  );
});

test("GexHeatmap: the raw two-way shiftDelta >= 0 tone decision must not reappear on the strike-column badge", () => {
  assert.doesNotMatch(
    src,
    /shiftDelta != null && shiftDelta >= 0 \? "text-bull" : "text-bear"/,
    "a raw `shiftDelta >= 0 ? \"text-bull\" : \"text-bear\"` ternary has no neutral branch — an " +
      "exactly-unchanged $0 delta would paint bull-green even though shiftPctLabel reads a plain \"0%\""
  );
});

test("shiftToneFromPct(shiftPercentForStrike(...)) reads FLAT for a tiny delta that rounds to 0%, not the raw delta's sign", async () => {
  const { shiftPercentForStrike, shiftToneFromPct, fmtShiftPercentForStrike } = await import(
    "@/features/thermal/lib/gex-heatmap/shift-math"
  );
  // baseline = rowTotal - shiftDelta = -999_600; pct = shiftDelta / |baseline| * 100 ≈ -0.04% → rounds to 0.
  const rowTotal = -1_000_000;
  const shiftDelta = -400;
  const label = fmtShiftPercentForStrike(rowTotal, shiftDelta);
  const tone = shiftToneFromPct(shiftPercentForStrike(rowTotal, shiftDelta));
  assert.equal(label, "0%", `expected the displayed label to round to a plain "0%", got "${label}"`);
  assert.equal(
    tone,
    "flat",
    "tone must read FLAT off the rounded percent, not \"neg\" off the raw negative shiftDelta"
  );
});
