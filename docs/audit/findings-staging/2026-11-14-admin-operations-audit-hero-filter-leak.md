> **kind:** FINDING

# Operations Center hero "audit" chip silently shrank to the Audit Trail panel's own filtered count

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (admin-tooling data-integrity/UI-contradiction — misleads an operator about the platform's real audit history, no member-facing or trading impact) |

## Root cause

`AdminOperationsDashboard.tsx`'s hero strip (`TabCommandHero`'s `chips`) shows five `MetricChip`s
side by side: `critical`, `warning`, `open` (all derived from the unfiltered incidents feed),
`errors` (the unfiltered error-sink feed's own length), and `audit`. The first four are genuine,
platform-wide counts — nothing an admin does further down the page moves them.

The `audit` chip was wired to `audit.total`:

```tsx
<MetricChip label="audit" value={`${audit.total} entries`} tone="violet" />
```

`audit.total` comes straight from `GET /api/admin/audit-log`'s own `total` field — and that field
is, correctly, **scoped to the request's own `action`/`actor` query params**:

```ts
const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
...
dbQuery<{ count: string }>(`SELECT COUNT(*)::text AS count FROM admin_audit_log ${where}`, filterParams)
```

Those `action`/`actor` params are set from the Audit Trail panel's own two free-text filter
boxes, hundreds of lines further down the same component (`FilterSearch label="Action"` /
`FilterSearch label="Actor"`, `auditAction`/`auditActor` state). `loadAudit()` depends on both,
so **every keystroke in either filter box refetches `audit.total` scoped to that filter** — and
because the hero chip and the Audit Trail panel's own kicker (`{audit.total} total actions
logged`) both read the exact same state field, the hero chip silently inherited the filter too.

Concrete, reproducible example: a platform with 1,842 rows in `admin_audit_log`. An admin opens
Operations, sees `audit: 1842 entries` in the hero (correct). They then type an actor email into
the Audit Trail panel's "Actor" filter to review one teammate's actions. If that email matches
zero rows this session (a typo, or genuinely zero actions from that actor), the Audit Trail
panel's own kicker correctly reads "0 total actions logged" — but the **hero chip at the top of
the page, visually grouped with `critical`/`warning`/`open`/`errors` as if it were an equally
unfiltered platform vital, also drops to `audit: 0 entries`**. The platform still has 1,842 audit
rows; nothing happened to them. The hero is directly self-contradicting its own sibling chips,
which never move for the same filter change, and an admin glancing only at the hero (or sharing a
screenshot of it) would reasonably conclude the entire audit trail had been wiped.

This is the same underlying failure mode round 555 found in `UserManagement.tsx` (PR #7974) — a
single piece of filtered-count state reused in a place that needs an unfiltered one — just the
mirror direction: round 555's bug was a summary that *failed to narrow* when it should have;
this one is a summary that *narrows when it must not*, because it shares state with a filter
panel elsewhere on the same page.

## Fix

1. `src/app/api/admin/audit-log/route.ts` now returns a second field, `total_unfiltered`: a
   genuine `COUNT(*)` with no `WHERE` clause. It is computed with one extra query only when a
   filter is actually active (`where` non-empty) — with no filter, the two counts are identical
   by construction, so the extra query is skipped rather than always paid for. `total` is left
   untouched (still filter-scoped, still correct for the Audit Trail panel's own kicker).
2. New pure helper `src/components/admin/admin-operations-audit-summary.ts`:
   `resolveAuditHeroTotal({ total, totalUnfiltered })` returns `totalUnfiltered` when the server
   sent a valid finite number, falling back to `total` only for an older/missing response shape
   (e.g. mid-rolling-deploy).
3. `AdminOperationsDashboard.tsx`: `AuditState` gains a `totalUnfiltered` field, populated from
   the new response field; the hero chip now reads
   `` `${resolveAuditHeroTotal(audit)} entries` `` instead of `audit.total` directly. The Audit
   Trail panel's own kicker is **intentionally left as `audit.total`** — it sits right beside the
   filter inputs, so showing the filter-scoped count there is correct, not a second instance of
   this bug.

## Evidence (RED → GREEN)

New file `src/components/admin/admin-operations-audit-summary.test.ts`, 5 tests:
- `resolveAuditHeroTotal` correctness (reproduces the exact scenario: `total:0`,
  `totalUnfiltered:1842` → must return `1842`, not `0`), unaffected-by-narrowing, fallback when
  the server omits/nulls the field, and the no-filter-active identity case.
- A wiring check reads `AdminOperationsDashboard.tsx`'s own source and asserts the hero `audit`
  chip's line matches `resolveAuditHeroTotal(audit)` and does **not** match the old
  `${audit.total}` pattern — this is the test that actually catches a regression back to the bug.

RED→GREEN proved directly (file-copy isolation, no `git stash`): reverted just the hero chip's
JSX back to `` `${audit.total} entries` `` — the wiring test failed
(`AssertionError: the hero audit chip must use resolveAuditHeroTotal(audit), never audit.total
directly`, 4/5 pass). Restored the fix — 5/5 pass.

Ran on Node 20 (`/opt/node20/bin`):
```
npx tsx --experimental-test-module-mocks --test src/components/admin/admin-operations-audit-summary.test.ts
# 5/5 pass
npx tsx --experimental-test-module-mocks --test src/components/admin/admin-operations-audit-request-guard.test.ts src/components/admin/AdminUi.test.ts
# 8/8 pass, no regression to the sibling race-guard tests that already cover this same panel
npx tsc --noEmit
# clean
npx eslint src/app/api/admin/audit-log/route.ts src/components/admin/AdminOperationsDashboard.tsx src/components/admin/admin-operations-audit-summary.ts src/components/admin/admin-operations-audit-summary.test.ts
# clean
```
Full-suite run was not performed this round (sandbox contention discipline — see CLAUDE.md's
concurrent-agents note); the scoped runs above cover every file this fix touches plus its
directly-adjacent sibling tests (same component, same panel).

## Blast radius

- `src/app/api/admin/audit-log/route.ts` — only consumer is `AdminOperationsDashboard.tsx` (grep
  confirms no other caller of this route). The added `total_unfiltered` field is additive; no
  existing field changed shape or meaning.
- `AdminOperationsDashboard.tsx` — the ONLY other reader of `audit.total` is the Audit Trail
  panel's own kicker (`{audit.total} total actions logged`), which is deliberately left
  unchanged because it is correctly scoped there.
- No other admin surface reads this route or this component's state.

## Files

- `src/app/api/admin/audit-log/route.ts` — adds `total_unfiltered` to the response
- `src/components/admin/admin-operations-audit-summary.ts` — new pure helper
- `src/components/admin/admin-operations-audit-summary.test.ts` — new regression tests
- `src/components/admin/AdminOperationsDashboard.tsx` — wires the hero chip through the helper
- `docs/audit/findings-staging/2026-11-14-admin-operations-audit-hero-filter-leak.md` — this file
