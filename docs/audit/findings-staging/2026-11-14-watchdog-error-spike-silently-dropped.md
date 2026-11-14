> **kind:** FINDING

# `evaluateCronWatchdogAudit` mirror never exposed `error_spike:"warning"`, and `full-site-deep-audit.mjs` consulted neither flag — a real P0/P1 ops-collect finding reported as a clean "ok"

| | |
|---|---|
| **Status** | FIXED |
| **Severity** | P2 (audit-tooling correctness — a monitoring script silently under-reports a real production alert condition, not a crash) |

## Root cause

This is the "mirror audit" bug class from round 587's `ledger-pnl-expect.mjs` finding, found by
comparing `scripts/audit/lib/watchdog-audit-eval.mjs`'s own header claim ("Mirrors ops-collect")
against what `scripts/ops-collect-action-items.mjs` actually does today for the `error_spike`
field, and then against every caller of the mirror.

`ops-collect-action-items.mjs`'s real severity ladder for the cron-staleness-watchdog payload's
`error_spike` field (verified live in this repo, lines ~257-260):

```js
if (wj.error_spike === "critical") {
  add("P0", "watchdog", "watchdog:error-spike", ..., `${wj.error_count} errors in ${wj.error_window_min}m`);
} else if (wj.error_spike === "warning") {
  add("P1", "watchdog", "watchdog:error-spike", ..., `${wj.error_count} errors in ${wj.error_window_min}m`);
}
```

`evaluateCronWatchdogAudit` (the shared mirror three other audit scripts — `cron-audit-query.mjs`,
`gha-rth-audit.mjs`, `full-site-deep-audit.mjs` — import instead of each re-deriving this logic)
only ever computed `criticalErrorSpike = body.error_spike === "critical"`. There was no
`warningErrorSpike` field at all. A real `error_spike: "warning"` payload (genuinely P1-worthy per
ops-collect, i.e. a real, non-empty finding) fell through **every** branch of the returned verdict
silently:

- not a `failKey` (that array is sourced from `rth_stale_keys` only),
- not in `warnKeys` (sourced from `problem_keys` only — `error_spike` was never read there either),
- `criticalErrorSpike` is `false` for `"warning"`,
- so `summary` fell all the way through to the literal string `"ok"`.

Compounding this, `scripts/full-site-deep-audit.mjs`'s cron-watchdog block (`auditCrons()`)
re-derives its own pass/fail decision from the verdict's individual fields instead of trusting
`shouldFail`, and it **never read `criticalErrorSpike` at all** — not just the missing warning
flag. Its final "clean board" gate was:

```js
if (!wdVerdict.failKeys.length && !(inRthOpenWindow() && wdVerdict.nonRthProblems.length)) {
  ok("crons", "watchdog", wdVerdict.summary);
}
```

So a bare **critical** error spike (ops-collect pages P0) with zero stale cron jobs and zero
non-RTH problem keys printed `✓ watchdog → ok` in this deep-audit script, the exact failure shape
this whole toolkit exists to catch — a monitoring surface reporting green while the live system is
actively paging on the same payload. `cron-audit-query.mjs` and `gha-rth-audit.mjs` were not
affected the same way: `cron-audit-query.mjs` already OR's in `verdict.criticalErrorSpike`
directly when deciding `shouldFail`, and separately prints the raw `body.error_spike` string
unconditionally, so a critical spike is never silently lost there (a bare warning spike also isn't
failed there, correctly matching ops-collect's non-paging P1 treatment). `gha-rth-audit.mjs` checks
`wdVerdict.shouldFail` directly (which already included `criticalErrorSpike`), so it correctly
failed on a critical spike before this fix too — only its warning-tier case stayed a cosmetic,
console-only gap (an "✓ ok" printed instead of a `⚠` line) and was left as-is here since it does
not affect that script's actual pass/fail verdict, to keep this PR to one clear functional bug.

## Fix

1. `scripts/audit/lib/watchdog-audit-eval.mjs`: added `warningErrorSpike = body.error_spike ===
   "warning"` to the computed verdict, and extended `summary`'s branch to surface either tier
   (`criticalErrorSpike || warningErrorSpike`) instead of only the critical one, so a warning spike
   no longer renders as `"ok"`. `shouldFail` is unchanged (still critical-only), matching
   ops-collect's own severity split exactly (critical pages/fails, warning is a visible P1 that
   does not fail the run).
2. `scripts/full-site-deep-audit.mjs`'s `auditCrons()`: added explicit handling —
   `wdVerdict.criticalErrorSpike` now reports `fail(..., "P0")`, `wdVerdict.warningErrorSpike`
   reports `fail(..., "P1")`, and the final "clean board" `ok()` gate now also requires both flags
   to be false. This makes the script's own ad hoc re-derivation agree with `shouldFail`/ops-collect
   again instead of silently omitting the error-spike signal entirely.

## Evidence (RED → GREEN)

Isolated the pre-fix production files via `git show origin/main:<path>` (never `git stash` — this
sandbox shares one working tree across concurrent agents) and ran the new tests against them:

- RED (pre-fix `watchdog-audit-eval.mjs` + `full-site-deep-audit.mjs`, new tests added):
  `scripts/audit/lib/watchdog-audit-eval.test.ts`'s new "warning error spike is surfaced" test
  failed (`v.warningErrorSpike` was `undefined`, expected `true`), and
  `scripts/full-site-deep-audit.test.mjs`'s new source-regex test failed (no
  `wdVerdict.criticalErrorSpike`/`wdVerdict.warningErrorSpike`/`watchdog-error-spike` references in
  the source) — 2 failing, 10 passing.
- GREEN (post-fix): both new tests pass, 12/12 (then 13/13 once `cron-audit-query.test.mjs` is run
  alongside it, confirming no regression there).

Ran on Node 20 (`/opt/node20/bin/node`) via
`npx tsx --experimental-test-module-mocks --test scripts/audit/lib/watchdog-audit-eval.test.ts scripts/full-site-deep-audit.test.mjs scripts/cron-audit-query.test.mjs`.

## Blast radius

- `scripts/audit/lib/watchdog-audit-eval.mjs` is imported by exactly three callers:
  `cron-audit-query.mjs` (unaffected — already read `criticalErrorSpike` directly and the raw
  `body.error_spike` string separately, so its behavior is unchanged by this fix), `gha-rth-audit.mjs`
  (unaffected pass/fail-wise — already keyed on `shouldFail`; its warning-tier console cosmetics
  are a disclosed, intentionally out-of-scope follow-up, not touched here), and
  `full-site-deep-audit.mjs` (the one genuinely fixed here).
- No other file reads `criticalErrorSpike`/`warnKeys`/`failKeys`/`nonRthProblems` from this
  function's return value, so adding `warningErrorSpike` and widening the `summary` branch cannot
  break an existing consumer's contract — verified by grepping every call site in the repo.

## Files

- `scripts/audit/lib/watchdog-audit-eval.mjs` — added `warningErrorSpike`, widened `summary`
- `scripts/audit/lib/watchdog-audit-eval.test.ts` — one new regression test
- `scripts/full-site-deep-audit.mjs` — `auditCrons()` now consults both error-spike flags
- `scripts/full-site-deep-audit.test.mjs` — one new regression test
- `docs/audit/findings-staging/2026-11-14-watchdog-error-spike-silently-dropped.md` — this file
