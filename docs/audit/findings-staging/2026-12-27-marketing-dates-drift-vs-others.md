> **kind:** FINDING

# Marketing sitemap dates drift guard failing on `main` — `#8126` touched `/vs/others` without regenerating `marketing-dates.ts`

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P3 (CI-blocking, not member-facing — the drift guard is a `verify`-required CI step, so every PR rebasing onto `main` was blocked, not just this lane's) |

## Root cause

`src/lib/seo/marketing-dates.ts` hardcodes each marketing page's `lastModified` date, derived from
`git log -1 --format=%ad -- <file>` per page (`scripts/seo/generate-marketing-dates.mjs`) and
checked for drift in CI by `scripts/check-marketing-dates-drift.mjs` (a required `verify` step,
per CLAUDE.md's "recurring SEO regression" note on this exact check).

PR #8126 ("Honest record copy: homepage + FAQ", merged 2026-12-27) edited
`src/app/(marketing)/vs/others/page.tsx` as part of its homepage/FAQ copy sweep, but did not
regenerate `marketing-dates.ts` afterward. The committed file still carried `"/vs/others":
"2026-12-26"` while the page's real last-touching commit (`9750b570b`) was dated `2026-12-27` —
confirmed directly: `git log -1 --format=%ad --date=short -- "src/app/(marketing)/vs/others/page.tsx"`
→ `2026-12-27 9750b570b... Honest record copy: homepage + FAQ (#8126)`.

This left `main` itself failing its own `verify` job (`check-marketing-dates-drift.mjs` → `FAIL:
src/lib/seo/marketing-dates.ts is stale`), discovered when an unrelated SEO-lane docs-only PR
(#8068, a `RUN-LOG.md` update) rebased onto `main` and inherited the red check — the failure was
not caused by that PR's own diff, confirmed by running the same drift check directly against
`origin/main` before any of this lane's changes.

## Blast radius

Every open or future PR that rebases onto `main` inherits this same `verify` failure until fixed —
not limited to this lane's PRs. No live/member-facing impact: the drift only affects the
`lastModified` value in the sitemap for one page, one day stale, not page content or availability.

## Fix

Regenerated the file mechanically and committed the result:
```
node scripts/seo/generate-marketing-dates.mjs > src/lib/seo/marketing-dates.ts
```
Single-line diff: `"/vs/others": "2026-12-26"` → `"/vs/others": "2026-12-27"`. No other pages
drifted. Re-ran `node scripts/check-marketing-dates-drift.mjs` → `OK: marketing-dates.ts matches
the generator output.` `npx tsc --noEmit` clean. `npx tsx --experimental-test-module-mocks --test
src/lib/seo/marketing-dates.test.ts` → 3/3 pass (unchanged, pre-existing tests; no new test added
since this is a mechanical regeneration of a generated file, not new logic).

## Fix rationale

The generator script already exists and is the single source of truth for this file — regenerating
it is the only correct fix. No change to the generator, the drift-check script, or any page content
was needed or made; this is purely a missed regeneration step in a prior PR, not a bug in the
tooling itself.
