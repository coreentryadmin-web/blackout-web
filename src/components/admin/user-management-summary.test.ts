import assert from "node:assert/strict";
import { test } from "node:test";
import { isUsersListFiltered, resolveUsersSummaryTotal } from "./user-management-summary";

// FINDINGS 2026-11-14: see user-management-summary.ts's own header. A free-text search alone
// (no Access-type/Clerk-role dropdown touched) used to fall through to the SITE-WIDE total.
test("isUsersListFiltered: a bare text search counts as filtered, same as access/role", () => {
  assert.equal(
    isUsersListFiltered({ accessFilter: "", roleFilter: "", query: "smith" }),
    true,
    "a free-text search must be treated as a filter, not ignored"
  );
  assert.equal(isUsersListFiltered({ accessFilter: "premium", roleFilter: "", query: "" }), true);
  assert.equal(isUsersListFiltered({ accessFilter: "", roleFilter: "member", query: "" }), true);
  assert.equal(
    isUsersListFiltered({ accessFilter: "", roleFilter: "", query: "" }),
    false,
    "no filter active at all → unfiltered"
  );
});

test("resolveUsersSummaryTotal: a text-only search reports the real matching total, not the site-wide one", () => {
  // The exact shape of the bug: 5000-user platform, a 3-result name search, no dropdown touched.
  const total = resolveUsersSummaryTotal({
    isFiltered: isUsersListFiltered({ accessFilter: "", roleFilter: "", query: "smith" }),
    queryScopedTotal: 3,
    globalTotal: 5000,
  });
  assert.equal(total, 3, "a filtered view must show the real matching count, not the site total");
});

test("resolveUsersSummaryTotal: unfiltered view shows the site-wide total once loaded", () => {
  const total = resolveUsersSummaryTotal({
    isFiltered: false,
    queryScopedTotal: 50, // the current page's own fetch total, e.g. one page's worth
    globalTotal: 5000,
  });
  assert.equal(total, 5000);
});

test("resolveUsersSummaryTotal: unfiltered view falls back to the scoped total before global stats load", () => {
  const total = resolveUsersSummaryTotal({
    isFiltered: false,
    queryScopedTotal: 50,
    globalTotal: null,
  });
  assert.equal(total, 50);
});

test("resolveUsersSummaryTotal: an access/role-dropdown filter still reports the real matching total", () => {
  const total = resolveUsersSummaryTotal({
    isFiltered: isUsersListFiltered({ accessFilter: "premium", roleFilter: "", query: "" }),
    queryScopedTotal: 812,
    globalTotal: 5000,
  });
  assert.equal(total, 812);
});
