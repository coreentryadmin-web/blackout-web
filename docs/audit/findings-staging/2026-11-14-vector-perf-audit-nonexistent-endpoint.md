> **kind:** FINDING

## `vector-perf-audit.mjs` targets a non-existent endpoint and would silently collect zero samples for its full 6-hour run — FIXED (fails loudly and fast instead)

**Where:** `scripts/audit/vector-perf-audit.mjs` and its sibling `scripts/audit/vector-perf-analysis.mjs`,
both claimed complete in `docs/audit/VECTOR-PHASE2-STATUS.md` ("Summary — All Scripts Complete ✓",
items 7 and 8).

**Context — why this file, now:** fifth and final instance found in this round's sweep of every
script this status doc marks "DONE" (after `vector-gex-depth-consistency.mjs` #8015,
`vector-ui-comprehensive-audit.mjs` #8016, `vector-pivot-scenario-drill.mjs` #8018,
`vector-invalidation-edge-cases.mjs` #8019). This one is a different flavor of the same root
problem — not fabricated data, a nonexistent target.

**Root cause:** `vector-perf-audit.mjs` fetches `/api/market/vector/metrics` on an interval, with
its own inline comment admitting the target is "hypothetical" ("In real implementation, this would
be an actual instrumented endpoint"). Confirmed by direct checks:
- `find`/`grep` across `src/app/api/market/vector/` — no `metrics` route exists.
- Repo-wide grep for `cache.*hit_rate`, `sse.*p50_ms`, `universe.*age_ms` (the exact sample shape
  this script expects) — zero matches outside the script itself.
- **Live confirmation**: `GET /api/market/vector/metrics` against production returns a real `404`.

As originally written, the collector's `catch`/non-ok branch only logged a `WARN` and scheduled the
next attempt — it would run for its full configured duration (default 6 hours), collect **zero**
real samples every single tick, and write an effectively-empty output file. Its sibling
`vector-perf-analysis.mjs` does already handle an empty input honestly (`log('No samples to
analyze', 'WARN'); process.exit(1);`) — credit where due, that part was never broken — but nothing
upstream would ever have produced a non-empty file to feed it, and both scripts were marked "✓
DONE" regardless.

**Blast radius:** low — a long-running collector that produces an empty file and exits cleanly
reads as "ran clean, nothing to report" rather than "never had anything to measure", the exact
absence-as-fact trap CLAUDE.md's "Environment realities" section warns about elsewhere in this
repo. The only people affected are whoever ran this by hand for hours expecting real cache-hit-rate/
SSE-latency numbers, or who trusted the status doc's claim that Vector's performance had been
measured.

**Fix rationale:** building the real instrumentation (`fetchVectorFullState` cache hit/miss
logging, `buildVectorStreamPayload` latency timing) and the route that serves it is genuine new
production work — out of scope for an audit-tooling correction PR. Per CLAUDE.md's remedy
guidance, the honest fix for a script whose target infrastructure doesn't exist yet is to stop
letting it run silently to a false-clean completion: fail loudly and fast instead, and correct the
doc to stop claiming "DONE."

**Fix:**
- `scripts/audit/vector-perf-audit.mjs`: added a startup `WARN` stating the endpoint is unconfirmed
  to exist; added a `consecutiveFailures` counter that hard-aborts with a clear, explicit error
  message and `process.exit(1)` after 12 consecutive failures (~1 minute at the default 5s
  interval) instead of looping for the full configured duration.
- `docs/audit/VECTOR-PHASE2-STATUS.md`: corrected the UNKNOWN #6 table's "Instrumentation" line and
  the "Scripts delivered" summary lines for both scripts (items 7 and 8), stating plainly that the
  real instrumentation/endpoint remain unbuilt.

**Evidence:**
- Live-verified `GET /api/market/vector/metrics` → HTTP 404 against production.
- Ran the fixed script against the live default base with `--interval=300 --duration=60000`:
  printed the startup warning, 12 consecutive `[WARN] Metrics endpoint unavailable (404) — N/12`
  lines, then `[FAIL] Aborting: 12 consecutive failures... Collected 0 real sample(s)... do not
  read the resulting (likely empty) <file> as evidence of anything`, exit code 1 — in roughly 4
  seconds, instead of running for up to 6 hours before anyone would notice nothing was collected.

| **Status** | FIXED (fails loudly/fast; real instrumentation remains a separate, unstarted follow-up — documented, not claimed done) |
|---|---|
