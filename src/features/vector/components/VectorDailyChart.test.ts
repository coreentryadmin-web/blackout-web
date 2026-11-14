import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(process.cwd(), "src/features/vector");

// REGRESSION (round 551, 2026-11-14 sign-ternary audit): the hover readout's text AND color used
// to be decided independently off the RAW `hover.changePct >= 0` — a change like -0.001% rendered
// the self-contradictory "-0.00%" (native toFixed preserves the sign of a value whose rounded
// magnitude is zero) painted red ("is-down"). Both must now route through the shared,
// rounding-consistent `fmtChangePct`/`changePctTone` helpers (vector-daily-chart-format.ts, unit
// tested separately) so text and color can never disagree again.
test("VectorDailyChart: hover readout's change% text/color route through the shared rounding-consistent helpers", () => {
  const src = readFileSync(join(root, "components/VectorDailyChart.tsx"), "utf8");
  assert.doesNotMatch(
    src,
    /hover\.changePct\s*>=\s*0/,
    "must not regress to a raw >= 0 comparison for the change% sign/color"
  );
  assert.doesNotMatch(
    src,
    /hover\.changePct\.toFixed\(2\)/,
    "must not re-derive signed text inline — use fmtChangePct"
  );
  assert.match(src, /changePctTone\(hover\.changePct\)/, "color must use the shared tone helper");
  assert.match(src, /\{fmtChangePct\(hover\.changePct\)\}/, "text must use the shared formatter");
});
