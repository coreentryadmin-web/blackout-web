> **kind:** FINDING

## `vector-invalidation-edge-cases.mjs` tested a hand-rolled inline regex against itself instead of the real `parseInvalidationLevel` — FIXED

**Where:** `scripts/audit/vector-invalidation-edge-cases.mjs`, claimed complete in
`docs/audit/VECTOR-PHASE2-STATUS.md` ("Summary — All Scripts Complete ✓", item 5).

**Context — why this file, now:** part of round 593's sweep of every script this status doc marks
"DONE", triggered by an earlier round finding `vector-gex-depth-consistency.mjs` entirely fictional
despite the same claim. This is the fourth instance found in the same doc (after
`vector-gex-depth-consistency.mjs` #8015, `vector-ui-comprehensive-audit.mjs` #8016, and
`vector-pivot-scenario-drill.mjs` #8018).

**Root cause:** the script's header claims it "Tests all 5 edge cases for `parseInvalidationLevel`
(fix #3136)" — but it never imported that function. Each test closure defined and ran its OWN
inline regex, e.g.:

```js
test('Recognize "5m close < 8.50" as invalidation not timeframe', [8.5, 8.50], () => {
  const text = '5m close < 8.50 (wall breaks)';
  const match = text.match(/close\s*[<>]=?\s*([0-9.]+)/);
  return match ? parseFloat(match[1]) : null;
});
```

This tests whether a regex written three lines above, in the same test, matches a string written
two lines above that — it can only ever confirm the test author's own arithmetic, never the real
`parseInvalidationLevel` in `src/features/vector/lib/vector-pick-live-status.ts`. A real regression
in the production parser (e.g. the exact sub-$10 bug fix #3136 was written to fix) would not have
been caught no matter how broken the real function became, because the test never called it.

**Blast radius:** not wired with `--import tsx` in `package.json` (needed now that the fixed
version imports real `.ts`) — fixed here alongside the script. Not part of CI.

**Fix rationale:** direct import, not a rebuild — `parseInvalidationLevel` is already exported from
production and already has its own targeted unit tests in `vector-pick-live-status.test.ts`
covering the sub-$10 case this audit script also claims to cover. The fix makes this script
genuinely redundant-but-honest coverage of the same function from a standalone CLI, rather than a
disconnected fake.

One genuinely informative correction fell out of switching to the real function: probed the real
regex (`/([\d,]+(?:\.\d+)?)/g`) directly and confirmed it has **no sign character in its character
class at all** — `parseInvalidationLevel("spread close < -0.50")` returns `0.5` (the magnitude),
not `-0.5`. The old fake test accepted `[null, -0.5]` as "either is fine" for this exact case,
which papered over this real, checkable production behavior instead of asserting it. The fixed
script now asserts the magnitude-only behavior explicitly.

**Fix:**
- `scripts/audit/vector-invalidation-edge-cases.mjs`: removed all 5 inline regex reimplementations;
  imports and calls the real `parseInvalidationLevel` for every one of the (now 11, was 10)
  assertions. Switched from loose array-of-acceptable-values expectations to exact `Object.is`
  comparisons against values probed from the real function, including the corrected
  negative-magnitude behavior above.
- `package.json`: `validate:vector-invalidation-edge` now runs `node --import tsx ...` (required to
  resolve the real `.ts` import — previously ran plain `node`).
- `docs/audit/VECTOR-PHASE2-STATUS.md`: corrected the "Invalidation Edge Cases" table and the
  "Scripts delivered" summary line with a dated note.

**Evidence (RED → GREEN):**
- GREEN (post-fix): `npm run validate:vector-invalidation-edge` → 11/11 pass, exit 0.
- RED proof the fix actually exercises production: temporarily commented out the real function's
  timeframe-tail-skip guard (`if (tail === "m" || tail === "M" || tail === "H") continue;`) in
  `vector-pick-live-status.ts`, re-ran the same command — 5 of 11 assertions failed (the sub-$10
  cases wrongly extracted the "5"/"15" timeframe prefix instead of 8.5/3.25, the explicit
  timeframe-skip cases wrongly returned 5/1/10 instead of null), exit 1, 6 pass / 5 fail. Reverted
  the production file (`git checkout --`), confirmed `git status` clean, re-ran — 11/11 pass again.
  The old reimplementation could never have shown this, since it never touched the real file.

| **Status** | FIXED |
|---|---|
