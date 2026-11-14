> **kind:** FINDING

## vector-phase1-rth-monitor.mjs could never produce a real metric — three independent bugs — FIXED

| | |
|---|---|
| **Area** | `scripts/audit/vector-phase1-rth-monitor.mjs` (admin-route API-contract drift, round 599 "unwired admin scripts" sweep) |
| **Severity** | P3 — tooling integrity, not a live product bug |
| **Status** | FIXED |

### What's actually wrong

`vector-phase1-rth-monitor.mjs` (not referenced from any `package.json` script value and not
imported/spawned by any other script — confirmed by a repo-wide grep, same unwired-tooling gap
round 597 found in `prod-admin-login-smoke.mjs`, PR #8027) polls `GET /api/admin/cron-health`
during RTH to validate a Phase 1 latency improvement for three vector crons. Live-testing it
against production surfaced THREE independent bugs stacked on top of each other, each one hiding
the next:

**1. `import fetch from 'node:fetch'` — not a real module.** `node:fetch` does not exist (Node
18+ already exposes `fetch` as a global). Confirmed live: `import('node:fetch')` throws
`"No such built-in module"`. This script has never survived its own startup.

**2. CLI arg parsing truncates any value containing more than one `=`.**
```js
const [k, v] = arg.split('=');
```
`split('=')` splits on every `=` in the string; destructuring only keeps the first two pieces.
This repo's standard admin-auth cookie (CLAUDE.md's "Access reality" §1, and exactly what
`mintClerkPremiumSession`'s `cookieHeader` returns) is `__session=<jwt>; __client_uat=<epoch>` —
which contains a SECOND `=` at `__client_uat=`. Confirmed live: parsing
`--cookie=__session=<jwt>; __client_uat=1234567890` yields `args.cookie === "__session"` — the
JWT and the `__client_uat` cookie are both silently dropped, so `fetchCronHealth` sends
`Cookie: __session` (no value, no uat cookie) and gets a 401 on every real invocation.

**3. `cronHealth[cronName]` indexes a key that has never existed on the response.**
`CronHealthPayload` (`src/lib/admin-cron-health.ts`) has no top-level key per cron — every job
lives in the `jobs` ARRAY, each entry carrying its own `key`/`name`. Even with bug #2 fixed (a
real 200 response with real data), `cronHealth['vector-pick-sweep']` still reads `undefined`.

Because bug #1 kills the script before it even starts, bugs #2 and #3 were never exercised by
anyone running it as documented — this script has, as far as can be determined, never once
produced a real metric since it was written.

### Live evidence (confirmed against production, not just read from source)

Minted a real temporary Clerk admin session and ran the script's actual CLI entrypoint end to end:

- Before any fix: `node --import tsx scripts/audit/vector-phase1-rth-monitor.mjs ...` → immediate
  crash on `import fetch from 'node:fetch'`.
- After fixing #1 only, with a real two-cookie header passed via `--cookie=`: output
  `{"timestamp":"...","phase1_crons":{}}` — empty, because bug #2 truncated the cookie to
  `__session` and the live route returned 401.
- After fixing #1 and #2 (confirmed the real `GET /api/admin/cron-health` 200 response's
  `jobs` is an array via a direct fetch — 50 entries, `vector-pick-sweep` found at
  `jobs.find(j => j.key === 'vector-pick-sweep')`, NOT at `cronHealth['vector-pick-sweep']`
  which is `undefined`): still empty `phase1_crons: {}`, because bug #3's direct top-level
  index never resolved.
- After all three fixes, same real admin session, same live route:
  ```json
  {"timestamp":"...","phase1_crons":{
    "vector-pick-sweep":{"last_status":"skipped","last_message":"Outside cash RTH",
      "runs_24h":{"ok":18,"failed":0,"skipped":80}, ...},
    "vector-dark-pool-warm":{"last_status":"skipped", ..., "runs_24h":{"ok":4,"failed":0,"skipped":5}},
    "vector-full-state-snapshot":{"last_status":"skipped", ..., "runs_24h":{"ok":7,"failed":0,"skipped":11}}
  }}
  ```
  Real data, real job keys, real `runs_24h` buckets — all three crons resolved correctly.

Temp user deleted after every probe step (confirmed via a Clerk-API sweep showing zero matching
temp users remaining at the end), per the standing "Access reality" policy.

### Why this matters

Same class as #8027 and this round's sibling `vector-bead-probe.mjs` fix: an unwired, manually-run
operational script whose entire purpose (validating a specific latency fix during a live RTH
window) could never have worked, and nothing in CI or `npm test` would ever catch that, because
nothing ever runs it. Anyone who followed the script's own documented usage (mint a session, run
with `--cookie=...`) during a real Phase 1 validation window would have gotten either an instant
crash or a silently-empty `phase1_crons: {}` on every tick — reading as "no data yet" rather than
"this tool never worked," for however long the monitoring window ran.

### The fix

1. Removed the bogus `node:fetch` import (Node's global `fetch` needs no import).
2. Changed arg parsing to split on the first `=` only (`arg.indexOf('=')` + two `slice` calls)
   instead of `split('=')` + destructuring.
3. Changed `extractPhase1Metrics` to build a `Map` from `cronHealth.jobs` keyed by `key ?? name`
   and look up each Phase 1 cron name through that map, instead of indexing the envelope
   directly.

Each fix carries an inline comment recording the live-verified real behavior so this doesn't
silently drift back. No product code touched — this is purely the script's own bugs. `node --check
scripts/audit/vector-phase1-rth-monitor.mjs` confirms the file still parses; the script is not
wired to `npm test`/`tsc` (plain `.mjs`, driven manually during a live RTH window per its own
header), so there is no automated regression test to add here beyond the live end-to-end
verification above and the inline comments — consistent with how this toolkit treats other
ad-hoc, not-npm-wired prod monitoring scripts.

### Blast radius

Single file, no other script in this sweep shares any of these three bugs. The arg-parsing bug
(`split('=')` + destructuring) is a pattern worth a quick grep in any OTHER ad-hoc script that
takes a `--cookie=` flag, but a repo-wide check found no other script parsing a cookie flag the
same fragile way — the sibling scripts checked in this same round (`vector-bead-probe.mjs`,
`tier-access-e2e.mjs`, etc.) either use `audit-auth-fetch.mjs`'s own session-minting helper
directly (no raw `--cookie=` CLI flag at all) or a safer `/^--([^=]+)(?:=(.*))?$/` regex that
already captures everything after the first `=` correctly.
