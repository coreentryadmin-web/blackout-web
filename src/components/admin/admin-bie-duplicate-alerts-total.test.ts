import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

// Regression for a live admin-UI bug: AdminBieDashboard's "Duplicate check" line presented
// `duplicateAlerts.length` as if it were the exact count of duplicate (alert_type, source_key)
// groups in alert_audit_log — but that array comes from fetchDuplicateAlertGroups' own
// `ORDER BY n DESC LIMIT 20` sample (/api/admin/bie-report calls it with limit=20), so the
// headline could never read above 20 no matter how many real duplicate groups the dedup
// invariant had actually broken into. The same "sample length presented as an exact total"
// bug class this codebase already fixed twice (error-sink.ts's countAuthFailures,
// admin-gex-health.ts's "Regime events (24h)" headline via countGexRegimeEventsSince).
// Source-text assertion (this repo's convention for "use client" components with no React
// Testing Library, see AdminLaunchStatusPanel.test.ts / admin-bie-auth-failures-tone.test.ts)
// rather than a render test.
test("AdminBieDashboard's Duplicate check headline count is the real unbounded total, not the capped sample's length", () => {
  const src = readFileSync(join(root, "src/components/admin/AdminBieDashboard.tsx"), "utf8");

  // The real-total derivation must exist and fall back to the sample length ONLY when the
  // dedicated count itself is unavailable (never silently treat "unknown" as "fewer than
  // the sample it's about to render").
  assert.match(
    src,
    /const duplicateAlertGroupsTotal = data\?\.duplicate_alert_groups_total \?\? duplicateAlerts\.length;/,
    "expected a duplicateAlertGroupsTotal derived from the real count, falling back to the sample length only on failure"
  );

  const start = src.indexOf('Duplicate check:');
  assert.ok(start > 0, 'expected to find the "Duplicate check" paragraph');
  const block = src.slice(Math.max(0, start - 300), start + 500);

  assert.match(
    block,
    /duplicateAlertGroupsTotal/,
    'the "Duplicate check" paragraph must read its headline count from duplicateAlertGroupsTotal'
  );
  assert.doesNotMatch(
    block,
    /duplicateAlerts\.length === 0\s*\n\s*\?[\s\S]{0,40}: `\$\{duplicateAlerts\.length\}/,
    "must not regress to presenting the LIMIT-20-capped sample's own length as the exact duplicate-group count"
  );
});
