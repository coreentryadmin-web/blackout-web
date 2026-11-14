> **kind:** FINDING

# AdminBieDashboard's "Duplicate check" headline presents a LIMIT-20-capped sample's length as the exact duplicate-group count

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (correctness — a dashboard headline can under-report a real-data-integrity-bug's severity; display-only, no decision/mutation logic touched) |

## Root cause

`GET /api/admin/bie-report` (`src/app/api/admin/bie-report/route.ts`) calls
`fetchDuplicateAlertGroups(20)` (`src/lib/db.ts`) to populate the "Duplicate check" line on
`AdminBieDashboard`'s "Audit trail" panel. That function's own query is:

```sql
SELECT alert_type, source_key, COUNT(*)::int AS n
FROM alert_audit_log
GROUP BY alert_type, source_key
HAVING COUNT(*) > 1
ORDER BY n DESC
LIMIT 20
```

— `ORDER BY n DESC LIMIT 20`, so it can never return more than 20 rows no matter how many real
`(alert_type, source_key)` groups actually violate `alert_audit_log`'s own documented dedup
invariant (one row per real alert — see `docs/bie/AUDIT-TRAIL-SCHEMA.md` and the module's own
doc comment on `fetchDuplicateAlertGroups`).

`AdminBieDashboard.tsx` then rendered the headline straight from that capped array's own
length:

```tsx
Duplicate check: {duplicateAlerts.length === 0
  ? "0 duplicate rows found — ..."
  : `${duplicateAlerts.length} duplicate group(s) found — a dedup write-path has a bug: ${duplicateAlerts
      .slice(0, 3)
      .map((d) => `${d.alert_type} ×${d.count}`)
      .join(", ")}.`}
```

So if the dedup invariant were ever genuinely broken badly enough to produce, say, 40 duplicate
groups, this panel — whose entire purpose is to catch exactly that failure — would read "20
duplicate group(s) found", silently understating the real scope by half, with zero disclosure
that 20 is a query-LIMIT ceiling rather than an exact count. This is the identical "a bounded
sample's `.length` is presented as if it were an unbounded total" bug class this exact codebase
has already found and fixed twice elsewhere, independently, for the identical reason:

- `error-sink.ts`'s `countAuthFailures` (referenced by this file's own doc comments as already
  fixed).
- `admin-gex-health.ts`'s "Regime events (24h)" headline, fixed by adding
  `countGexRegimeEventsSince` (a real, unbounded `COUNT(*)`) specifically because
  `summarizeRegimeEvents`'s own doc comment says: *"`totalCount` must be a REAL, unbounded count
  ..., never `rows.length` — ... Deriving the headline ... from the sample's own length would
  then silently plateau at the cap no matter how much larger the real count is."*

`fetchDuplicateAlertGroups`'s own `duplicate_alerts` field in the API response was never given
that same real-count sibling — this is the one place in `AdminBieDashboard.tsx` where the exact
bug class the codebase had already named and fixed twice was still live.

## Fix

Added `countDuplicateAlertGroups()` to `src/lib/db.ts` — a real, unbounded `COUNT(*)` over the
same `GROUP BY alert_type, source_key HAVING COUNT(*) > 1` shape `fetchDuplicateAlertGroups`
already uses, with no `ORDER BY`/`LIMIT` (only the count is needed, so no row ordering cost):

```ts
export async function countDuplicateAlertGroups(): Promise<number> {
  await ensureSchema();
  const res = await dbQuery<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM (
       SELECT 1 FROM alert_audit_log
       GROUP BY alert_type, source_key
       HAVING COUNT(*) > 1
     ) dup_groups`
  );
  return Number(res.rows[0]?.count ?? 0);
}
```

Wired it through `route.ts` as a sibling fetch (same `Promise.all`, same fail-open
`.catch(() => null)` discipline as every other leg in that route — `null` means "the count query
itself failed," never conflated with a real zero) and exposed it as
`duplicate_alert_groups_total` on the API payload, alongside the existing `duplicate_alerts`
sample array (kept, unchanged, still used for the detail list of up to 3 example groups).

`AdminBieDashboard.tsx` now derives:

```ts
const duplicateAlertGroupsTotal = data?.duplicate_alert_groups_total ?? duplicateAlerts.length;
```

(falling back to the sample's own length only when the dedicated count query failed — never
reporting *fewer* groups than the sample it's about to render) and uses that for both the
headline count and the `admin-bie-error-text` tone trigger, while still listing up to 3 example
groups from the existing capped sample. When the real total exceeds the sample shown, the line
now also discloses it explicitly, e.g.:

> Duplicate check: 40 duplicate group(s) found — a dedup write-path has a bug: zerodte_commit
> ×3, nighthawk_published ×2, nighthawk_rejected ×2, +20 more group(s) not shown.

## Evidence (RED → GREEN)

Two new regression tests, both run on Node 20
(`npx tsx --experimental-test-module-mocks --test <file>`):

1. `src/lib/db.test.ts` — `"countDuplicateAlertGroups runs a real, unbounded COUNT(*) — never a
   LIMIT-capped sample"`: source-text assertion (same pattern as this file's own existing
   `countGexRegimeEventsSince` test) that the new function's body contains a real `COUNT(*)`
   aggregate, no `LIMIT`, and the same `GROUP BY`/`HAVING` shape as `fetchDuplicateAlertGroups`
   (so the two numbers can never disagree for a reason other than sample truncation).
   - RED (pre-fix, function doesn't exist): `assert.ok(start > 0, "countDuplicateAlertGroups
     exists")` fails.
   - GREEN (post-fix): 48/48 pass in `db.test.ts`.

2. `src/components/admin/admin-bie-duplicate-alerts-total.test.ts` (new file) — source-text
   assertion (this repo's established convention for "use client" components with no React
   Testing Library — see `AdminLaunchStatusPanel.test.ts` /
   `admin-bie-auth-failures-tone.test.ts`) that the "Duplicate check" paragraph reads its
   headline from `duplicateAlertGroupsTotal`, not `duplicateAlerts.length`.
   - RED (pre-fix): fails — no `duplicateAlertGroupsTotal` identifier exists yet.
   - GREEN (post-fix): passes.

Verified the RED state directly (not just by removing the fix mentally): swapped `db.ts`,
`route.ts`, `AdminBieDashboard.tsx` back to their pre-fix `origin/main` content (via
`git show origin/main:<path>`, per this repo's sandbox-stash-sharing caution), re-ran both new
tests — both failed as described above — then restored the fixed files and re-ran: both pass.

Also ran:
- `src/lib/db.test.ts` full file: 48/48 pass.
- `src/components/admin/*.test.ts` + `*.test.tsx` (all 24 files in the directory, including the
  pre-existing `admin-bie-auth-failures-tone.test.ts`): 89/89 pass, no regressions.
- `npx tsc --noEmit`: clean.

Full-suite `npm test` was not run (sandbox contention risk per `CLAUDE.md`'s shared-worktree
caution — this fix touches only `db.ts`/one API route/one dashboard component, and the targeted
sweep above already covers every test file that imports any of the three changed symbols).

## Blast radius

- `src/lib/db.ts` — one new exported function (`countDuplicateAlertGroups`), additive, no
  existing function's behavior changed. `fetchDuplicateAlertGroups` itself is untouched.
- `src/app/api/admin/bie-report/route.ts` — one new parallel fetch leg (fail-open, same
  discipline as every sibling leg) and one new response field
  (`duplicate_alert_groups_total`). No existing field's shape or value changed.
- `src/components/admin/AdminBieDashboard.tsx` — one new optional type field, one new derived
  const, and the "Duplicate check" paragraph's headline/tone source switched from
  `duplicateAlerts.length` to the new real total. The detail list (up to 3 example groups) and
  the zero-case message are unchanged.
- No other file imports `countDuplicateAlertGroups`, `fetchDuplicateAlertGroups`, or reads
  `duplicate_alerts`/`duplicate_alert_groups_total` from this route's payload — confirmed by
  grep. This is a display/summary-calculation fix only: no admin action, mutation, gate, or
  decision-logic path is touched (the ack/resolve incident buttons and every other panel on this
  dashboard are untouched).

## Files

- `src/lib/db.ts` — new `countDuplicateAlertGroups` function
- `src/lib/db.test.ts` — one new regression test
- `src/app/api/admin/bie-report/route.ts` — wires the new count through
- `src/components/admin/AdminBieDashboard.tsx` — headline/tone now use the real total
- `src/components/admin/admin-bie-duplicate-alerts-total.test.ts` — new regression test
- `docs/audit/findings-staging/2026-11-14-admin-bie-duplicate-alerts-limit-as-total.md` — this file
