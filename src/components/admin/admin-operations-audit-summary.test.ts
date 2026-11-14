import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { resolveAuditHeroTotal } from "./admin-operations-audit-summary";

// Regression (DISCOVERY round 560): AdminOperationsDashboard.tsx's hero strip
// shows an "audit" MetricChip alongside `critical` / `warning` / `open` /
// `errors` — all genuine, platform-wide counts untouched by anything an
// admin types into a filter box further down the page. The Audit Trail
// panel below has its own free-text Action/Actor filters, and
// GET /api/admin/audit-log intentionally returns `total` SCOPED to those
// filters (correct for that panel's own "N total actions logged" kicker).
// Before this fix, the hero chip reused that SAME filtered `total`, so
// typing an Actor filter that matched nothing silently shrank the hero
// from e.g. "audit: 1842 entries" to "audit: 0 entries" — directly
// contradicting its unfiltered sibling chips and implying the platform's
// entire audit trail had vanished, when really 1842 rows still exist and
// only 0 matched one admin's local, unrelated filter.
test("resolveAuditHeroTotal uses the platform-wide count, not the filter-scoped one, when both are present", () => {
  // Reproduces the exact contradiction: an Actor filter matches nothing
  // (filtered total 0) while the real audit log still has 1842 rows.
  const total = resolveAuditHeroTotal({ total: 0, totalUnfiltered: 1842 });
  assert.equal(
    total,
    1842,
    "the hero chip must show the real platform-wide row count, never the Audit Trail panel's own filtered total"
  );
});

test("resolveAuditHeroTotal is unaffected by narrowing the filter further", () => {
  // Same platform-wide total (842), two different filter-scoped totals
  // (12, then 3 as the admin keeps typing) — the hero figure must not move.
  assert.equal(resolveAuditHeroTotal({ total: 12, totalUnfiltered: 842 }), 842);
  assert.equal(resolveAuditHeroTotal({ total: 3, totalUnfiltered: 842 }), 842);
});

test("resolveAuditHeroTotal falls back to `total` when the server has not sent an unfiltered count", () => {
  // Guards a rolling deploy / stale-cache window: an older response shape
  // (pre-fix) or an explicit `null` must not crash or silently show 0.
  assert.equal(resolveAuditHeroTotal({ total: 57 }), 57);
  assert.equal(resolveAuditHeroTotal({ total: 57, totalUnfiltered: null }), 57);
});

test("resolveAuditHeroTotal matches `total` exactly when no filter is active (both counts equal)", () => {
  assert.equal(resolveAuditHeroTotal({ total: 1842, totalUnfiltered: 1842 }), 1842);
});

// Wiring regression: AdminOperationsDashboard.tsx's hero "audit" chip must
// route through resolveAuditHeroTotal(audit) rather than reading
// `audit.total` directly. Before this fix the chip was literally
// `${audit.total} entries}` — reintroducing that would pass every test
// above (the helper itself still works) while silently un-fixing the bug
// at its one real call site, so the wiring itself needs its own check.
test("AdminOperationsDashboard's hero audit chip is wired through resolveAuditHeroTotal, not audit.total directly", () => {
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "AdminOperationsDashboard.tsx"),
    "utf8"
  );
  const chipLine = src.split("\n").find((line) => line.includes('label="audit"'));
  assert.ok(chipLine, "expected to find the hero audit MetricChip in AdminOperationsDashboard.tsx");
  assert.match(
    chipLine!,
    /resolveAuditHeroTotal\(audit\)/,
    "the hero audit chip must use resolveAuditHeroTotal(audit), never audit.total directly"
  );
  assert.doesNotMatch(
    chipLine!,
    /\$\{audit\.total\}/,
    "the hero audit chip must not read the Audit Trail panel's filter-scoped audit.total directly"
  );
});
