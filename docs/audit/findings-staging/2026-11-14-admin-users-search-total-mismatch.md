> **kind:** FINDING

## Admin User Management's "Total users" stat tile and pagination footer ignored a free-text search, showing the site-wide total instead of the real match count — FIXED

**Where:** `src/components/admin/UserManagement.tsx` — the `totalUsers` derivation, the "Total
users"/"Matching" `MegaStat` label, and the pagination footer's branch condition (three separate
spots, all gated on the same stale check).

**Root cause:** all three spots gated on `accessFilter || roleFilter` only:

```ts
const totalUsers = accessFilter || roleFilter ? total : (globalStats?.total ?? total);
// ...
label={accessFilter || roleFilter ? "Matching" : "Total users"}
// ...
{accessFilter || roleFilter ? (<>Showing {showingFrom}–{showingTo} of {total} matching</>) : (...)}
```

but a free-text search (`query`, the Search box) narrows the result set exactly the same way the
Access-type/Clerk-role dropdowns do: `fetchUsers()` sends `q=<query>` to
`GET /api/admin/users`, and that route (`src/app/api/admin/users/route.ts`) honors it via
`listClerkUserIdsByDbFilters`'s Postgres filter (the DB-backed path) or Clerk's own
`getUserList({ query / emailAddress })` (the Clerk-only path), returning the real, query-scoped
`total`/`totalCount` either way. `globalStats` (`getAdminUserListStats()`) is always the
whole-platform breakdown, independent of any filter — that's correct and intentional for the four
Premium/Free/Community/Admin tiles, but `totalUsers` conflated "whole-platform total" with "the
number this table is currently showing," and the condition deciding which one to use never
checked `query`.

Concretely: an admin typing a name/email into Search (leaving both dropdowns at "All") sees the
table correctly narrow to the real matches (`users`, `pages`, `page` are all real, query-scoped
API state), while the "Total users" tile and the footer's "Showing X–Y of {totalUsers} users"
silently kept showing the SITE-WIDE count — e.g. a 3-result search on a 5,000-user platform would
render the self-contradictory `"Showing 1–3 of 5000 users · page 1 of 1"` (there cannot be only 1
page of a 5000-row result at 50/page), misleading the admin about how many real matches exist.

**Evidence (RED → GREEN, extracted pure logic to make it unit-testable without a JSX render
harness — this file already uses pure-sibling-module extraction for its other guard logic, see
`user-management-request-guard.ts`):** wrote `src/components/admin/user-management-summary.ts`
(`isUsersListFiltered`, `resolveUsersSummaryTotal`) and
`user-management-summary.test.ts`. RED, run against a file-copy with the pre-fix logic
(`isUsersListFiltered` omitting `query`, i.e. `Boolean(accessFilter || roleFilter)`): `npx tsx
--experimental-test-module-mocks --test user-management-summary.test.ts` → 3 pass / **2 fail**
(the query-only-search case asserted `3` but got `5000`). GREEN, same test file against the real
fixed module: 5/5 passing. `npx tsc --noEmit` clean on the whole project (Node 20,
`/opt/node20/bin`); existing `UserManagement.test.ts` source-pattern tests (8/8) still pass
unchanged.

**Fix:** extracted the filtered/unfiltered decision into `isUsersListFiltered({ accessFilter,
roleFilter, query })` (now includes `query`) and the total-to-display into
`resolveUsersSummaryTotal({ isFiltered, queryScopedTotal, globalTotal })`, both pure and
framework-free. `UserManagement.tsx` now computes `isFiltered` once and reuses it at all three
call sites instead of re-deriving (and potentially re-drifting) the same condition three times.

**Fix rationale:** extracting to a pure, directly-unit-tested module (rather than a source-text
regex assertion, this file's other fallback pattern) was preferred here because the bug is a
real value-computation defect, not a wiring/structural one — a genuine RED→GREEN assertion on the
actual numbers is stronger evidence than a pattern match on the JSX. Left the four platform-wide
stat tiles (Premium/Free/Community/Admin counts) untouched — those are deliberately always
whole-platform figures regardless of the current search/filter, which is correct existing
behavior, not part of this bug.

**Blast radius:** only the "Total users"/"Matching" tile and the footer's branch/count are
affected. The `premiumCount`/`adminCount`/`freeCount`/`communityCount` tiles, the `users`/`pages`/
`page`/`showingFrom`/`showingTo` values (already correctly query-scoped via the real API
response), and every other admin filter/action path are unchanged.

| **Status** | FIXED |
