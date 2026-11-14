/**
 * Regression (round 553, 2026-11-14): round 547's fix (`GexHeatmap-shift-pct-signed-zero.test.ts`,
 * commit cf030ef37, #7954) made the per-strike shift chip's TEXT route through the sign-safe
 * `fmtShiftPercentForStrike` helper, but left that same chip's COLOR deciding tone off the RAW,
 * un-rounded `shiftDelta` directly — `shiftDelta != null && shiftDelta > 0` in
 * `GexHeatmap.tsx`'s `ExposureProfile`, `shiftDelta != null && shiftDelta >= 0` in
 * `ThermalCompactMatrix.tsx`'s per-cell DR% badge — with NO neutral branch in either. A strike
 * whose shift rounds to a displayed "0%" (including the common real case of an exactly-unchanged
 * $0 delta on a quiet strike) still painted a non-neutral color:
 *   - `GexHeatmap.tsx`: `shiftDelta > 0` is false for 0 -> painted red ("melted $0").
 *   - `ThermalCompactMatrix.tsx`: `shiftDelta >= 0` is true for 0 -> painted green.
 * `ThermalCompactMatrix`'s own stylesheet (`globals.css`) already defines a third,
 * neutral `.thermal-compact-cell-pct.is-pct-flat` rule — it simply had no caller before this fix.
 *
 * Both components are too large to exercise through a full render in this test file (same
 * discipline as the sibling `GexHeatmap-*.test.ts` files in this directory) — the regression is
 * pinned at the source level: both call sites must route tone through the new, rounding-consistent
 * `shiftToneFromPct`/`shiftToneForStrike` helpers (shift-math.ts) and must never reintroduce a raw
 * `shiftDelta > 0` / `shiftDelta >= 0` two-way tone decision.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const gexHeatmapSrc = readFileSync(
  join(process.cwd(), "src/features/thermal/components/GexHeatmap.tsx"),
  "utf8"
);
const compactMatrixSrc = readFileSync(
  join(process.cwd(), "src/features/thermal/components/ThermalCompactMatrix.tsx"),
  "utf8"
);

test("GexHeatmap: per-strike shift chip tone routes through the rounding-consistent shiftToneFromPct helper", () => {
  assert.match(
    gexHeatmapSrc,
    /shiftToneFromPct\(shiftPct\)/,
    "ExposureProfile's shift chip must derive tone from the SAME rounded pct its text uses"
  );
  assert.match(
    gexHeatmapSrc,
    /shiftTone === "pos" \? SHIFT_BUILD_HEX : shiftTone === "neg" \? SHIFT_MELT_HEX : SHIFT_FLAT_HEX/,
    "the shift chip must have a neutral (SHIFT_FLAT_HEX) branch, not just built/melted"
  );
});

test("GexHeatmap: the raw two-way shiftDelta tone decision must not reappear", () => {
  assert.doesNotMatch(
    gexHeatmapSrc,
    /shiftDelta != null && shiftDelta > 0/,
    "a raw `shiftDelta > 0` check has no neutral branch — an exactly-unchanged $0 delta would " +
      "paint red (\"melted\") even though its text reads a plain \"0%\""
  );
});

test("ThermalCompactMatrix: per-cell DR% badge tone routes through shiftToneForStrike", () => {
  assert.match(
    compactMatrixSrc,
    /shiftToneForStrike\(n, shiftDelta\)/,
    "the per-cell DR% badge must derive tone from the SAME rounded pct its driftLabel text uses"
  );
  assert.match(
    compactMatrixSrc,
    /"is-pct-flat"/,
    "the already-defined neutral is-pct-flat CSS class must actually be reachable from this file"
  );
});

test("ThermalCompactMatrix: the raw two-way shiftDelta tone decision must not reappear", () => {
  assert.doesNotMatch(
    compactMatrixSrc,
    /shiftDelta != null && shiftDelta >= 0/,
    "a raw `shiftDelta >= 0` check has no neutral branch — an exactly-unchanged $0 delta would " +
      "paint green even though its driftLabel text reads a plain \"0%\""
  );
});

// Mirrors shift-math.test.ts's own coverage of the helpers directly — included here so this file
// stands alone as proof the underlying fix (not just the call-site wiring) is sound.
test("shiftToneFromPct/shiftToneForStrike never disagree with fmtShiftPercentForStrike's own rounded sign", async () => {
  const { shiftToneFromPct, shiftToneForStrike, fmtShiftPercentForStrike } = await import(
    "@/features/thermal/lib/gex-heatmap/shift-math"
  );
  // An exactly-unchanged $0 delta (baseline 1,000,000 -> current 1,000,000): must be flat, not
  // "pos" (old ThermalCompactMatrix bug, `>= 0` true for 0) or "neg" (old GexHeatmap bug, `> 0`
  // false for 0).
  assert.equal(shiftToneForStrike(1_000_000, 0), "flat");
  assert.equal(fmtShiftPercentForStrike(1_000_000, 0), "0%");

  // A hair-sized melt that rounds to a displayed "0%" must read flat, not "neg".
  assert.equal(shiftToneFromPct(-0.3), "flat");
  assert.equal(fmtShiftPercentForStrike(-1_003_000, -3_000), "0%");
  assert.equal(shiftToneForStrike(-1_003_000, -3_000), "flat");
});
