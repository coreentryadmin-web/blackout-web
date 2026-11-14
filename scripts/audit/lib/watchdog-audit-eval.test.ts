import assert from "node:assert/strict";
import test from "node:test";

import { evaluateCronWatchdogAudit } from "./watchdog-audit-eval.mjs";

test("evaluateCronWatchdogAudit: off-hours swing-discovery problem does not fail", () => {
  const v = evaluateCronWatchdogAudit(
    { problem_keys: ["swing-discovery"], rth_stale_keys: [], problems: 1 },
    { inRth: false }
  );
  assert.equal(v.shouldFail, false);
  assert.deepEqual(v.failKeys, []);
  assert.deepEqual(v.warnKeys, ["swing-discovery"]);
});

test("evaluateCronWatchdogAudit: in-RTH swing-discovery problem is warn-only (ops P1)", () => {
  const v = evaluateCronWatchdogAudit(
    { problem_keys: ["swing-discovery"], rth_stale_keys: [], problems: 1 },
    { inRth: true }
  );
  assert.equal(v.shouldFail, false);
  assert.deepEqual(v.warnKeys, ["swing-discovery"]);
});

test("evaluateCronWatchdogAudit: RTH stale keys fail", () => {
  const v = evaluateCronWatchdogAudit(
    { problem_keys: ["zerodte-warm"], rth_stale_keys: ["zerodte-warm"] },
    { inRth: true }
  );
  assert.equal(v.shouldFail, true);
  assert.deepEqual(v.failKeys, ["zerodte-warm"]);
});

test("evaluateCronWatchdogAudit: critical error spike fails off-hours", () => {
  const v = evaluateCronWatchdogAudit(
    { problem_keys: [], rth_stale_keys: [], error_spike: "critical" },
    { inRth: false }
  );
  assert.equal(v.shouldFail, true);
  assert.equal(v.criticalErrorSpike, true);
});

// ops-collect-action-items.mjs pages P1 on `error_spike === "warning"` (same tier as an
// off-hours problem_key) — a real, non-empty finding, not a clean board. Before this fix,
// `warningErrorSpike` did not exist on the returned verdict at all: a bare warning-tier spike
// (no stale/problem keys alongside it) produced `shouldFail:false` AND `summary:"ok"`, which a
// caller reading only this verdict cannot distinguish from "nothing to report" — exactly the
// silent-drop this helper exists to prevent for the RTH-stale/critical cases.
test("evaluateCronWatchdogAudit: warning error spike is surfaced, not silently dropped as ok", () => {
  const v = evaluateCronWatchdogAudit(
    { problem_keys: [], rth_stale_keys: [], error_spike: "warning" },
    { inRth: false }
  );
  assert.equal(v.shouldFail, false, "warning tier must not fail the overall audit (that's critical-only)");
  assert.equal(v.warningErrorSpike, true);
  assert.notEqual(v.summary, "ok", "a real P1 ops-collect finding must not summarize as a clean board");
});
