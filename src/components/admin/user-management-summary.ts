/**
 * Decides whether the admin User Management table's "Total users" stat tile and pagination
 * footer should describe the whole platform or the CURRENTLY NARROWED result set.
 *
 * FINDINGS 2026-11-14: a free-text search (`query`) narrows the result set exactly the same way
 * the Access-type/Clerk-role dropdowns do — `GET /api/admin/users` honors `q` in its Clerk/
 * Postgres filter and returns the real, query-scoped `total` — but `UserManagement.tsx` used to
 * gate on `accessFilter || roleFilter` only, omitting `query`. Searching by name/email alone
 * (with the two dropdowns left at "All") therefore fell through to the SITE-WIDE
 * `globalStats.total`, producing a self-contradictory footer: e.g. a 3-result search for "smith"
 * on a 5,000-user platform rendered "Showing 1–3 of 5000 users · page 1 of 1" — `pages`,
 * `showingFrom` and `showingTo` were all correctly derived from the real, query-scoped API
 * response; only this one number silently reverted to the unfiltered platform count.
 *
 * Pure and framework-free so it's directly unit-testable, same shape as the sibling
 * `user-management-request-guard.ts`.
 */
export function isUsersListFiltered(input: {
  accessFilter: string;
  roleFilter: string;
  query: string;
}): boolean {
  return Boolean(input.accessFilter || input.roleFilter || input.query);
}

/**
 * The number the "Total users"/"Matching" stat tile and the pagination footer should both show.
 * Filtered (any of access/role/query set) → the real, scope-matching total the API already
 * returned. Unfiltered → the whole-platform total from `getAdminUserListStats()`, falling back
 * to the scoped total only if that global figure hasn't loaded yet.
 */
export function resolveUsersSummaryTotal(input: {
  isFiltered: boolean;
  queryScopedTotal: number;
  globalTotal: number | null | undefined;
}): number {
  return input.isFiltered ? input.queryScopedTotal : (input.globalTotal ?? input.queryScopedTotal);
}
