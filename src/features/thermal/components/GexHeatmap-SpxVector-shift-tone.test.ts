/**
 * Regression (round 575, 2026-11-14): the repo-wide `shiftDelta` sibling sweep found THREE more
 * un-migrated call sites of the exact same bug shape already fixed earlier today in
 * `GexHeatmap.tsx`'s `ExposureProfile`/`ThermalCompactMatrix.tsx` (see the sibling
 * `GexHeatmap-ThermalCompactMatrix-shift-tone.test.ts` in this directory) and in
 * `GexHeatmap-shift-pct-signed-zero.test.ts`: the per-strike drift TEXT correctly rounds via
 * `fmtShiftPercentForStrike`/`shiftPercentForStrike`, but the COLOR/tone decided the badge's
 * class off the RAW, un-rounded `shiftDelta` with a bare `>= 0` ternary and no neutral branch —
 * so a strike whose shift rounds to a displayed "0%" (including an exactly-unchanged $0 delta on
 * a quiet strike) still painted a non-neutral bullish color, because `0 >= 0` is true.
 *
 * The three newly-fixed call sites:
 *   1. `GexHeatmap.tsx`'s matrix row-header strike cell (a THIRD call site in this file, distinct
 *      from the already-fixed `ExposureProfile` one) — `strikeIdx`/`shiftPctLabel` ladder.
 *   2. `SpxGexMatrixHeatmap.tsx`'s matrix row-header strike cell — same shape, SPX desk.
 *   3. `vector-odte-matrix-rows.ts` (`buildOdteMatrixRows`) + its consumer
 *      `VectorOdteMatrixRail.tsx`'s `MatrixRow` — the row builder now carries a `shiftTone` field
 *      derived the same rounding-consistent way, and the consumer's badge color/arrow route
 *      through it instead of comparing `row.shiftDelta` directly.
 *
 * These components are too large to exercise through a full render in this test file (same
 * discipline as the sibling `GexHeatmap-*.test.ts` files) — sites 1-2 are pinned at the source
 * level (must route through the rounding-consistent helpers, must never reintroduce the raw
 * two-way ternary); site 3 is pinned BEHAVIORALLY, since `buildOdteMatrixRows` is a pure,
 * directly-testable function.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildOdteMatrixRows } from "@/features/vector/lib/vector-odte-matrix-rows";

const gexHeatmapSrc = readFileSync(
  join(process.cwd(), "src/features/thermal/components/GexHeatmap.tsx"),
  "utf8"
);
const spxMatrixSrc = readFileSync(
  join(process.cwd(), "src/features/spx/components/SpxGexMatrixHeatmap.tsx"),
  "utf8"
);
const vectorRailSrc = readFileSync(
  join(process.cwd(), "src/features/vector/components/VectorOdteMatrixRail.tsx"),
  "utf8"
);

test("GexHeatmap: the matrix row-header strike-cell tone routes through shiftToneFromPct", () => {
  assert.match(
    gexHeatmapSrc,
    /const shiftTone = shiftToneFromPct\(shiftPercentForStrike\(rowTotal, shiftDelta\)\)/,
    "the strike-cell drift badge must derive tone from the SAME rounded pct its shiftPctLabel text uses"
  );
  assert.match(
    gexHeatmapSrc,
    /shiftTone === "pos" \? "text-bull" : shiftTone === "neg" \? "text-bear" : undefined/,
    // Resolved against an identical same-day fix (round 572, PR #7990) already on main: the flat
    // case omits the bull/bear override entirely rather than naming an explicit neutral class —
    // behaviorally equivalent (this badge's existing `.thermal-matrix-strike-pct` color already
    // reads neutral), so the already-shipped, tested implementation is kept as-is here.
    "the strike-cell drift badge must have a neutral (no bull/bear override) branch, not just bull/bear"
  );
});

test("GexHeatmap: the raw two-way shiftDelta >= 0 tone decision (strike-cell site) must not reappear", () => {
  assert.doesNotMatch(
    gexHeatmapSrc,
    /shiftDelta != null && shiftDelta >= 0 \? "text-bull" : "text-bear"/,
    "a raw `shiftDelta >= 0 ? text-bull : text-bear` check has no neutral branch — an " +
      "exactly-unchanged $0 delta would paint bullish even though its own label reads a plain \"0%\""
  );
});

test("SpxGexMatrixHeatmap: the matrix row-header strike-cell tone routes through shiftToneFromPct", () => {
  assert.match(
    spxMatrixSrc,
    /const shiftTone = shiftToneFromPct\(shiftPercentForStrike\(rowTotal, shiftDelta\)\)/,
    "the SPX strike-cell drift badge must derive tone from the SAME rounded pct its driftLabel text uses"
  );
  assert.match(
    spxMatrixSrc,
    /shiftTone === "pos"\s*\n\s*\? "text-bull"\s*\n\s*: shiftTone === "neg"\s*\n\s*\? "text-bear"\s*\n\s*: "text-sky-300"/,
    "the SPX strike-cell drift badge must have a neutral (text-sky-300) branch, not just bull/bear"
  );
});

test("SpxGexMatrixHeatmap: the raw two-way shiftDelta >= 0 tone decision must not reappear", () => {
  assert.doesNotMatch(
    spxMatrixSrc,
    /shiftDelta != null && shiftDelta >= 0\s*\n\s*\? "text-bull"\s*\n\s*: "text-bear"/,
    "a raw `shiftDelta >= 0 ? text-bull : text-bear` check has no neutral branch — an " +
      "exactly-unchanged $0 delta would paint bullish even though its own label reads a plain \"0%\""
  );
});

test("VectorOdteMatrixRail: the MatrixRow badge tone/arrow route through row.shiftTone, not raw row.shiftDelta", () => {
  assert.match(
    vectorRailSrc,
    /row\.shiftTone === "pos"/,
    "pctTone must be derived from the rounding-consistent row.shiftTone"
  );
  assert.doesNotMatch(
    vectorRailSrc,
    /row\.shiftDelta != null && row\.shiftDelta >= 0/,
    "a raw `row.shiftDelta >= 0` check has no neutral branch — an exactly-unchanged $0 delta " +
      "would paint the bullish arrow/color even though row.driftLabel reads a plain \"0%\""
  );
});

test("buildOdteMatrixRows: a strike whose shift rounds to a displayed 0% gets shiftTone 'flat', never 'pos' — the exact bug this fixes", () => {
  const exp = "2026-08-15";
  // Baseline = current - delta = 1,003,000; delta = 3,000 -> pct = 3000/1003000*100 ≈ 0.299%,
  // which fmtShiftPercentForStrike rounds to "0%" — the old raw `shiftDelta >= 0` check (3000 >=
  // 0) would have painted this strike's badge bullish despite its own label reading "0%". A
  // neighboring spot strike (101) is required so `shouldShowMatrixDriftPct` actually renders a
  // DR% for the 100 row (it never does for the spot row itself).
  const cells: Record<string, Record<string, number>> = {
    "101": { [exp]: 2_000_000 },
    "100": { [exp]: 1_003_000 },
  };
  const out = buildOdteMatrixRows({
    strikes: [101, 100],
    cells,
    scopeExpiries: [exp],
    spot: 101,
    lens: "gex",
    // Scoped (single-expiry) DR% is diffed against `baseline_cells`, not `delta_by_strike`
    // (that unscoped field is only read when `selectedExpiries` is empty — see
    // `matrixShiftDeltaForStrikeScoped`, gex-shift-scope.ts). Baseline for strike 100 is
    // 1,000,000, current is 1,003,000 -> delta +3,000, pct ≈ +0.3% -> rounds to "0%".
    shift: { available: true, baseline_cells: { "100": { [exp]: 1_000_000 } } },
    priceBand: null,
  });
  const row = out.rows.find((r) => r.strike === 100)!;
  assert.ok(row, "strike row present");
  assert.equal(row.driftLabel, "0%", "label rounds the hair-sized build down to a plain 0%");
  assert.equal(
    row.shiftTone,
    "flat",
    "tone must agree with the rounded label — never 'pos' off the raw $3,000 positive delta"
  );
});

test("buildOdteMatrixRows: a genuinely large positive/negative shift still gets a non-flat tone", () => {
  const exp = "2026-08-15";
  const cells: Record<string, Record<string, number>> = {
    "150": { [exp]: 2_000_000 },
    "100": { [exp]: 1_500_000 },
    "200": { [exp]: 500_000 },
  };
  const out = buildOdteMatrixRows({
    strikes: [200, 150, 100],
    cells,
    scopeExpiries: [exp],
    spot: 150,
    lens: "gex",
    shift: {
      available: true,
      baseline_cells: { "100": { [exp]: 1_000_000 }, "200": { [exp]: 1_000_000 } },
    },
    priceBand: null,
  });
  const built = out.rows.find((r) => r.strike === 100)!;
  const melted = out.rows.find((r) => r.strike === 200)!;
  assert.equal(built.shiftTone, "pos");
  assert.equal(melted.shiftTone, "neg");
});
