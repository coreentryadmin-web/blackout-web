import test, { mock } from "node:test";
import assert from "node:assert/strict";

// BUG FIX (2026-11-14): flow-anomaly-scope.ts's classifyFlowAnomalies() used to stand in a bare
// literal `99` for the one-sided-book sentinel ratio instead of importing the real
// `ONE_SIDED_RATIO` constant from flow-anomaly-detection.ts — exactly the maintenance hazard that
// file's own header comment calls out for the OTHER threshold constants it imports ("duplicating
// the numbers instead of importing them would make a DELIBERATE threshold change look like a bug
// here"). `ONE_SIDED_RATIO` happens to equal 99 today, so the duplication was silent; this test
// proves the shadow recompute now tracks the REAL constant rather than a frozen copy of its
// current value, by mocking flow-anomaly-detection.ts to export a deliberately-different sentinel
// (42) and asserting classifyFlowAnomalies' one-sided-book output reflects it.
//
// Isolated in its own file (not appended to flow-anomaly-scope.test.ts) because that file already
// statically imports flow-anomaly-scope.ts at module-load time, before any mock.module() call in
// one of its test bodies could run — the mock would be installed too late to affect an
// already-cached module graph. This file performs ZERO static import of flow-anomaly-scope.ts or
// flow-anomaly-detection.ts; both are loaded via a dynamic import() AFTER the mock is registered,
// per node:test's --experimental-test-module-mocks (already passed by scripts/run-tests.mjs — see
// CLAUDE.md's "Environment realities" note on this exact flag for ad-hoc `npx tsx --test` runs).
//
// Relative specifier (not the "@/..." alias) — tsx's alias rewrite only applies to statically-
// parsed top-level `import ... from` statements, not to mock.module()'s string argument or a
// dynamic import() call (same convention as flow-gex-enrichment.test.ts / relative-volume-
// source.test.ts). This file lives at src/lib/correctness/, so "../../app/api/cron/market-regime-
// detector/flow-anomaly-detection" resolves to the same absolute file
// "@/app/api/cron/market-regime-detector/flow-anomaly-detection" aliases to (tsconfig.json's
// "@/*" -> "./src/*").
mock.module("../../app/api/cron/market-regime-detector/flow-anomaly-detection", {
  namedExports: {
    // Real values, copied — these five are untouched by this test and must stay faithful to the
    // real module so the OTHER classification branches (large-print / skew-threshold / near-miss)
    // behave exactly as they would unmocked.
    LARGE_PRINT_THRESHOLD: 2_000_000,
    LARGE_PRINT_NEAR_MISS_FLOOR: 1_000_000,
    SKEW_RATIO_THRESHOLD: 10,
    SKEW_RATIO_NEAR_MISS_FLOOR: 5,
    SKEW_MIN_TOTAL_PREMIUM: 500_000,
    // Deliberately DIFFERENT from the real ONE_SIDED_RATIO (99) — the whole point of this test.
    ONE_SIDED_RATIO: 42,
  },
});

test("classifyFlowAnomalies: one-sided-book ratio tracks the imported ONE_SIDED_RATIO, not a frozen 99", async () => {
  const { classifyFlowAnomalies } = await import("./flow-anomaly-scope");

  // A single call print with no offsetting put premium — callPrem > 0, putPrem === 0, total
  // ($600k) clears SKEW_MIN_TOTAL_PREMIUM ($500k) but the print itself is well under
  // LARGE_PRINT_THRESHOLD/LARGE_PRINT_NEAR_MISS_FLOOR, so the ONLY anomaly this can produce is
  // DIRECTIONAL_FLOW_SKEW via the one-sided sentinel branch.
  const rows = [{ ticker: "AAPL", premium: 600_000, option_type: "CALL" }];
  const { anomalies, nearMisses } = classifyFlowAnomalies(rows);

  assert.equal(nearMisses.length, 0, "a one-sided book clears the threshold via the sentinel, never lands in the near-miss band");
  assert.equal(anomalies.length, 1);
  assert.equal(anomalies[0]!.anomaly_type, "DIRECTIONAL_FLOW_SKEW");
  assert.equal(anomalies[0]!.direction, "bullish");
  // Pre-fix this was the hardcoded `99` regardless of what flow-anomaly-detection.ts actually
  // exports — this assertion is RED on the pre-fix source and GREEN once the sentinel is imported.
  assert.equal(anomalies[0]!.metric_value, 42, "must reflect the mocked ONE_SIDED_RATIO (42), not a hardcoded 99");
});
