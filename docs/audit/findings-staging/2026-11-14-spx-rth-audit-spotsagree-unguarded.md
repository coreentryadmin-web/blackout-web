## 2026-11-14 — [FINDING, P3 audit tooling] `spx-rth-all-day-audit.mjs`'s `spxCrossEndpointCheck` called `spotsAgree` without the `Number.isFinite` pre-guard every other call site in this repo uses — FIXED

> **kind:** `FINDING`

| | |
|---|---|
| **Status** | FIXED — this PR |
| **Found by** | Round 585's whole-site sweep (Angle 3), a specifically-flagged gap in `scripts/audit/lib/cross-tool-tolerance.mjs` callers carried over from the prior round |
| **Scope** | `scripts/spx-rth-all-day-audit.mjs`'s `spxCrossEndpointCheck` only. `cross-tool-tolerance.mjs` itself and every other caller are correct and untouched. |

### Summary

`cross-tool-tolerance.mjs`'s `spotsAgree(a, b, spotHint)` has an internal fallback: a missing/NaN
input is treated as "agreeing" rather than raising —

```js
export function spotsAgree(a, b, spotHint) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return true;
  ...
}
```

— which exists so a caller cannot crash on bad data, but is meant to be backed up at every call
site by an explicit `Number.isFinite` guard that declares the fail-closed intent rather than
silently relying on this internal default. Every other call site in the repo does exactly that:
`spx-dashboard-e2e-audit.mjs`, `vector-rth-minute-audit.mjs`, `grid-rth-all-day-audit.mjs`,
`zerodte-integration-audit.mjs`, and even this SAME file's own `deskLaneCheck` (a few dozen lines
below the bug) all write `if (Number.isFinite(x) && Number.isFinite(y) && !spotsAgree(x, y, y))`.

`spxCrossEndpointCheck`'s two calls were the only ones in the repo that skipped the guard and
called `spotsAgree` bare:

```js
if (!spotsAgree(liveSpot, hmSpot, hmSpot)) { ... }
if (!spotsAgree(hmSpot, posSpot, hmSpot)) { ... }
```

A missing/NaN `liveSpot`, `hmSpot`, or `posSpot` (a heatmap/positioning/merged-desk endpoint
returning no usable spot) is therefore a silent pass-through of `spotsAgree`'s internal
"non-finite input -> treat as agreeing" default at this one call site, instead of the explicit,
auditable guard every sibling check in this codebase declares for itself. That default is an
implementation detail of `cross-tool-tolerance.mjs` that these two calls were implicitly and
invisibly depending on — nothing at the call site documented or asserted it, unlike every other
caller.

### Fix

Added the same two-sided `Number.isFinite` guard every sibling call site already uses, to both
calls in `spxCrossEndpointCheck`:

```js
if (Number.isFinite(liveSpot) && Number.isFinite(hmSpot) && !spotsAgree(liveSpot, hmSpot, hmSpot)) { ... }
if (Number.isFinite(hmSpot) && Number.isFinite(posSpot) && !spotsAgree(hmSpot, posSpot, hmSpot)) { ... }
```

This makes the fail-closed intent explicit and self-documenting at the call site, matching the
established repo-wide convention, and removes this check's dependence on an internal default of a
shared helper that no other caller relies on.

### Fix rationale

The minimal, convention-matching change is to mirror the guard every other caller already uses
rather than invent a new policy here. A more invasive alternative (e.g. pushing an explicit
"data gap" issue when a spot is missing) was considered but rejected as scope creep beyond what
was asked and beyond what any existing sibling call site does — if that policy is wanted, it
belongs as a deliberate, repo-wide decision applied to all `spotsAgree`/`flipsAgree` call sites
at once, not as a one-off special case in this single check.

### Blast radius

Single function, single file — `spxCrossEndpointCheck` is the only consumer of these two
`spotsAgree` calls. `cross-tool-tolerance.mjs` and every other audit script's own
`spotsAgree`/`flipsAgree` call sites were read (not edited) to confirm the convention this fix
now matches.

### Evidence

- No existing test file covered this orchestrator script (it is a live, network-calling harness
  with no exported pure functions — the same shape as `full-site-deep-audit.mjs`, whose own test
  file, `full-site-deep-audit.test.mjs`, already establishes the repo's precedent for pinning
  source-level invariants on scripts like this rather than skipping a test, since a true
  behavioral test would need a live server and live upstream data this sandbox does not have).
  Followed that same established pattern: added `scripts/spx-rth-all-day-audit.test.mjs`
  asserting (a) each of the two specific `spotsAgree` calls carries its two-sided
  `Number.isFinite` guard, and (b) generally, every `spotsAgree`/`flipsAgree` call anywhere in
  this file is immediately preceded by a visible `Number.isFinite` guard (so a future unguarded
  call added elsewhere in this file would also be caught).
- RED: isolated the pre-fix source via `git show origin/main:scripts/spx-rth-all-day-audit.mjs` —
  all 3 new tests failed against it (`line 157 calls spotsAgree/flipsAgree without a visible
  Number.isFinite guard: if (!spotsAgree(liveSpot, hmSpot, hmSpot)) {`).
- GREEN: all 3 pass against the fixed source.
- `npx tsx --experimental-test-module-mocks --test scripts/spx-rth-all-day-audit.test.mjs` —
  3/3 pass.
