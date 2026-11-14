> **kind:** FINDING

## scripts/heatmap-matrix-audit.mjs's deriveWalls claimed to mirror heatmap-verifier.ts but never got that file's own 2026-11-01 tie-break fix — FIXED

| | |
|---|---|
| **Area** | `scripts/heatmap-matrix-audit.mjs` (whole-market GEX matrix deep audit — INV-3a/b/c wall/king cross-check) |
| **Severity** | P3 — audit-tooling false-positive risk, not a live product bug |
| **Status** | FIXED |

### What's actually wrong

`scripts/heatmap-matrix-audit.mjs`'s own module header says it "Mirrors the invariant layers in
`src/lib/correctness/heatmap-verifier.ts`." Its local `deriveWalls(strikeTotals, spot)` scanned
`Object.entries(strikeTotals ?? {})` directly, with no sort step, to pick the call wall
(argmax +net gamma, optionally side-constrained above spot), put wall (argmin −net gamma, below
spot) and King (argmax |net| gamma).

`src/lib/correctness/heatmap-verifier.ts` carries its own exported `deriveWalls` with the identical
contract — and that file's own header documents a **BUG FIX dated 2026-11-01**: its `deriveWalls`
used to have this exact same unsorted scan, and was fixed to sort `Object.entries(strikeTotals)`
ascending by numeric strike *before* the scan, because `strikeTotals` carries SPX-style decimal
keys (`"7700.5"`) which are not JS integer-index keys, so `Object.entries()`/`Object.keys()`
enumerates them in **insertion order**, not numeric order. On an exact gamma tie between two
strikes, an unsorted strict `>`/`<` scan picks whichever strike the payload happened to insert
first — not a function of the actual data. The in-app fix (and the matching production
`wallsFromStrikeTotals`/`kingFromStrikeTotals` in `gex-cross-validation-core.ts`, fixed earlier)
makes a tie deterministically keep the **lower** strike regardless of insertion order.

That 2026-11-01 fix was applied only inside `heatmap-verifier.ts` itself. The separate, standalone
`scripts/heatmap-matrix-audit.mjs` — which explicitly claims to mirror that same file — carried its
own independent, unsorted copy of the identical logic and was never updated. There was no test file
for `heatmap-matrix-audit.mjs` at all, so nothing would have caught the two copies diverging.

### Why this matters

This script's `deriveWalls` is the independent oracle its own `sameStrike()` check compares against
the SERVED `block.call_wall`/`block.put_wall` (lines ~159-166, the INV-3a/b analogue this script
runs against the live `/api/market/gex-heatmap` payload). On a real tied SPX-style decimal-strike
book, the unsorted mirror could compute a *different* call/put wall than the deterministic value
production actually serves, and the script would then report a false
`"independent max(+net_gex) mismatch"` flag against a correct, healthy payload — the exact
flicker/false-positive failure mode `heatmap-verifier.ts`'s own 2026-11-01 fix comment describes for
its sibling.

### Concrete divergence (proven)

```
strikeTotals = { "7700.5": 5e9 (inserted first), "7650.5": 5e9 (exact tie, LOWER strike), "7800.5": 1e9 }

Production (sorted-scan, heatmap-verifier.ts's deriveWalls / gex-cross-validation-core.ts's
wallsFromStrikeTotals): callWall = 7650.5 (lower strike wins the tie, deterministically).

heatmap-matrix-audit.mjs's OLD unsorted scan: callWall = 7700.5 (whichever strike came first in the payload).
```

### The fix

Extracted the pure `deriveWalls` helper into a new file,
`scripts/audit/lib/heatmap-matrix-wall-derive.mjs`, adding the missing sort-ascending-by-strike
step before the scan (now byte-for-byte matching `heatmap-verifier.ts`'s fixed `deriveWalls`).
`scripts/heatmap-matrix-audit.mjs` now imports this helper instead of carrying its own local copy.

Added `scripts/audit/lib/heatmap-matrix-wall-derive.test.mjs` — a genuine oracle-parity test that
imports the REAL, exported `deriveWalls` from `src/lib/correctness/heatmap-verifier.ts` (stubbing
only its `server-only` import, the same recipe `heatmap-verifier.test.ts` already uses) and asserts
the audit script's copy agrees with it on tied-strike fixtures (call wall, put wall, king, under the
spot side-constraint too) and ordinary non-tied SPY/SPX books.

### Evidence

```
# RED (pre-fix, unsorted scan restored temporarily to prove the bug, never committed):
not ok 1 - REGRESSION: an exact tie on SPX-style decimal strikes ...
  expected: 7650.5
  actual: 7700.5
not ok 2 - tie-break determinism holds under the spot side-constraint too ...
  expected: 700.5
  actual: 710.5
# tests 4 / pass 2 / fail 2

# GREEN (fix restored):
# tests 4 / pass 4 / fail 0
```

Run with `npx tsx --experimental-test-module-mocks --test scripts/audit/lib/heatmap-matrix-wall-derive.test.mjs`
(Node 20). `node --check` clean on both touched `.mjs` files; no `.ts` files touched, so `tsc
--noEmit` is unaffected.

### Blast radius

Three files: new `scripts/audit/lib/heatmap-matrix-wall-derive.mjs` (the fixed, now-importable
helper), new `scripts/audit/lib/heatmap-matrix-wall-derive.test.mjs` (the parity test), and
`scripts/heatmap-matrix-audit.mjs` (now imports the helper instead of defining its own copy — one
less drift surface). No production code touched; `deriveFlip` in the same audit script was checked
line-by-line against `heatmap-verifier.ts`'s `deriveCumulativeGammaFlip` and already matches exactly
(both are deliberately independent, from-scratch re-derivations per that file's own header, not
import-based) — left unchanged.

### Fix rationale

Extracting to an importable module (rather than just adding a same-file test) was chosen because
`heatmap-matrix-audit.mjs` runs live network calls and `process.exit()` at the top level with no
`import.meta.url` guard, so it cannot itself be `import`ed by a test runner — a sibling pure module
is the only way to get this logic under test at all, and it also means the CLI script no longer
carries its own duplicate copy of the logic going forward (one implementation, not two kept in
sync by hand).
