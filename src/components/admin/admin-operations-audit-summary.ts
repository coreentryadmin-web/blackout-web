/**
 * Resolves what the Operations Center hero strip's "audit" MetricChip
 * should display.
 *
 * `AdminOperationsDashboard.tsx`'s hero strip shows five chips side by
 * side: `critical`, `warning`, `open` (all derived from the unfiltered
 * incidents feed), `errors` (the unfiltered error-sink feed length), and
 * `audit`. The first four never move because of anything an admin does
 * further down the page — they are genuine platform-wide counts.
 *
 * The Audit Trail panel below the hero has its own free-text Action/Actor
 * filters, and `GET /api/admin/audit-log` intentionally returns a `total`
 * SCOPED to those filters (correct for that panel's own "N total actions
 * logged" kicker, which sits right beside the filter inputs). Before this
 * fix, the hero chip reused that same filtered `total` — so typing an
 * Actor filter below silently shrank the hero's "audit" count too, e.g.
 * from "audit: 1842 entries" to "audit: 0 entries" the moment a filter
 * matched nothing, directly contradicting its unfiltered sibling chips and
 * implying the platform's whole audit trail had just vanished.
 *
 * The route now also returns `total_unfiltered`, a genuine platform-wide
 * row count unaffected by any filter. This picks that value for the hero,
 * falling back to `total` only if the server hasn't sent it (e.g. a
 * response captured before this fix shipped, during a rolling deploy).
 */
export type AuditHeroTotals = {
  total: number;
  totalUnfiltered?: number | null;
};

export function resolveAuditHeroTotal(totals: AuditHeroTotals): number {
  return typeof totals.totalUnfiltered === "number" && Number.isFinite(totals.totalUnfiltered)
    ? totals.totalUnfiltered
    : totals.total;
}
