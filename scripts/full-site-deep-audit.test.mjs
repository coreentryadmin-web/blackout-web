import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "full-site-deep-audit.mjs"), "utf8");

test("full-site-deep-audit uses side-constrained wallsFromStrikeTotals, not unconstrained deriveWalls", () => {
  assert.match(src, /wallsFromStrikeTotals/);
  assert.match(src, /gex-wall-invariants\.mjs/);
  assert.equal(src.includes("function deriveWalls"), false);
});

test("full-site-deep-audit PREMIUM-CAP check uses the real $35/share cap, not a stale $20", () => {
  const constantsSrc = readFileSync(
    join(here, "..", "src", "features", "nighthawk", "lib", "constants.ts"),
    "utf8"
  );
  const match = constantsSrc.match(/export const MAX_OPTION_PREMIUM_PER_SHARE = (\d+);/);
  assert.ok(match, "MAX_OPTION_PREMIUM_PER_SHARE not found in nighthawk constants.ts");
  const realCap = Number(match[1]);

  assert.match(src, /NIGHTHAWK_PREMIUM_CAP_PER_SHARE\s*=\s*(\d+)/);
  const auditCap = Number(src.match(/NIGHTHAWK_PREMIUM_CAP_PER_SHARE\s*=\s*(\d+)/)[1]);
  assert.equal(auditCap, realCap, "audit's premium cap has drifted from the real product constant");

  // Guards against reintroducing a second, hardcoded cap literal in the PREMIUM-CAP check itself.
  assert.equal(/ep > 20\)/.test(src), false);
});

test("full-site-deep-audit SPX desk + heatmap honor off-hours cash RTH", () => {
  assert.match(src, /isApproxUsCashRth/);
  assert.match(src, /evaluateSpxDeskSmoke/);
  assert.match(src, /off-hours \(spot unsettled/);
});

test("full-site-deep-audit SPX oracle follows data-validator RTH/off-hours ground truth", () => {
  assert.match(src, /spxOracleVerdict/);
  assert.match(src, /marketstatus\/now/);
  assert.match(src, /I:SPX\/prev/);
  assert.doesNotMatch(src, /if \(d > 5\) fail\("oracle", "SPOT"/);
});

test("full-site-deep-audit SPX desk spot uses shared deploy-smoke evaluator", () => {
  assert.match(src, /evaluateSpxDeskSmoke/);
  assert.doesNotMatch(src, /if \(!\(spot > 0\)\) fail\("spx-desk", "SPOT"/);
});

test("full-site-deep-audit cron watchdog fails only on RTH stale during session", () => {
  assert.match(src, /evaluateCronWatchdogAudit/);
  assert.match(src, /STALE-RTH-/);
});

// Found 2026-11-14: evaluateCronWatchdogAudit's error_spike signal (ops-collect-action-items.mjs
// pages P0 on "critical", P1 on "warning") was computed but never consulted here — a bare error
// spike with zero stale cron jobs printed a clean "ok" while the live system paged on it. The
// final "clean board" ok() gate must also be gated on the error-spike flags, not just on
// failKeys/nonRthProblems, or the same silent drop reappears on the next refactor.
test("full-site-deep-audit cron watchdog surfaces error_spike instead of silently reporting ok", () => {
  assert.match(src, /wdVerdict\.criticalErrorSpike/);
  assert.match(src, /wdVerdict\.warningErrorSpike/);
  assert.match(src, /watchdog-error-spike/);
  // The final ok() must be conditioned on both flags being false, not just failKeys/nonRthProblems.
  const okGateMatch = src.match(
    /if\s*\(\s*!wdVerdict\.failKeys\.length\s*&&\s*!wdVerdict\.criticalErrorSpike\s*&&\s*!wdVerdict\.warningErrorSpike/
  );
  assert.ok(okGateMatch, "final watchdog ok() gate must exclude both criticalErrorSpike and warningErrorSpike");
});
