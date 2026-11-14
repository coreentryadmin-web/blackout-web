/**
 * Regression (round 547, 2026-11-14): the per-strike "shift %" chip (the small colored badge
 * next to each strike row showing how much that strike's wall built/melted over the shift
 * window) used to read its sign off the RAW `shiftPct` value (`shiftPct >= 0 ? "+" : ""`) and
 * hand that same raw value to `.toFixed(0)` separately — exactly the bug class
 * `fmtShiftPercentForStrike` (shift-math.ts) was already written to fix, and which this very
 * file already imports and correctly uses elsewhere (the matrix-level shift badge). `.toFixed`
 * preserves the ORIGINAL sign even once the rounded magnitude is 0
 * (`(-0.3).toFixed(0) === "-0"`), so a strike whose shift rounded to 0% but was genuinely
 * negative (melting by a hair) rendered the self-contradictory "-0%".
 *
 * This component is too large to exercise through a full render in this test file (same
 * discipline as the sibling GexHeatmap-header-change-pct.test.ts etc. in this directory) — the
 * regression is pinned at the source level: the per-strike shift chip must route through the
 * already-correct, already-imported `fmtShiftPercentForStrike` helper, and must never reintroduce
 * the raw `shiftPct >= 0 ? "+" : ""` / `.toFixed(0)` pattern.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(process.cwd(), "src/features/thermal/components/GexHeatmap.tsx"), "utf8");

test("GexHeatmap: per-strike shift chip routes through the sign-safe fmtShiftPercentForStrike helper", () => {
  assert.match(
    src,
    /\{fmtShiftPercentForStrike\(r\.value, shiftDelta\)\}/,
    "the per-strike shift chip must call the already-correct shared formatter"
  );
});

test("GexHeatmap: the raw unsigned shiftPct sign-ternary pattern must not reappear", () => {
  assert.doesNotMatch(
    src,
    /shiftPct >= 0 \? "\+" : ""/,
    "a raw `shiftPct >= 0 ? \"+\" : \"\"` ternary reads a tiny negative value as positive-or-blank " +
      "while `.toFixed(0)` separately preserves its sign, producing a self-contradictory \"-0%\""
  );
  assert.doesNotMatch(
    src,
    /\{shiftPct\.toFixed\(0\)\}%/,
    "shiftPct must not be hand-formatted with a separate .toFixed(0) call outside the shared helper"
  );
});

// Mirrors shift-math.test.ts's own coverage of the helper directly — included here so this file
// stands alone as proof the underlying fix (not just the call-site wiring) is sound, matching
// the bug-class evidence in the staged finding.
test("fmtShiftPercentForStrike itself never renders a self-contradictory signed zero", async () => {
  const { fmtShiftPercentForStrike } = await import("@/features/thermal/lib/gex-heatmap/shift-math");
  // currentValue - delta = baseline; pct = (delta / |baseline|) * 100.
  // baseline = -100 (|baseline|=100 >= 1 threshold), delta = -0.3 -> pct = -0.3% (rounds to 0).
  const pct = fmtShiftPercentForStrike(-100.3, -0.3);
  assert.equal(pct, "0%", `expected a plain, unsigned "0%" for a tiny melt, got "${pct}"`);
  assert.doesNotMatch(pct, /^-0%$/);
  assert.doesNotMatch(pct, /^\+0%$/);
});
