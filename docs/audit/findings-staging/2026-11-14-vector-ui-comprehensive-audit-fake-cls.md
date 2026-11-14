> **kind:** FINDING

## `vector-ui-comprehensive-audit.mjs` fabricated a hardcoded `cls: 0.001` pass for every non-blank screenshot, marked "DONE" in a status doc — FIXED

**Where:** `scripts/audit/vector-ui-comprehensive-audit.mjs`'s `analyzeScreenshot()` function (now
renamed `checkScreenshotCaptured()`), claimed complete in `docs/audit/VECTOR-PHASE2-STATUS.md`
("Summary — All Scripts Complete ✓", item 3) and listed as the tool for the "Tap targets" and
"Horizontal overflow" rows in the same doc's UNKNOWN #5 table.

**Context — why this file, now:** this round's "audit-fiction sweep" was launched after an earlier
round found `vector-gex-depth-consistency.mjs` entirely fictional (hardcoded scenarios, one a
literal self-vs-self tautology) despite being marked "DONE" in this same status doc. Sweeping the
doc's other 7 "DONE" scripts for the same shape found this one as a second genuine instance.

**Root cause:** the script's real parts are genuinely real — it mints a real temp Clerk session,
drives `proxy-browser.cjs` (the real CONNECT-tunnel Chromium) to capture a real authenticated
screenshot of each Vector surface at each viewport. The bug is entirely in what happens AFTER the
screenshot is captured. `analyzeScreenshot()` checked only that the file existed and was ≥1024
bytes, then unconditionally returned:

```js
return {
  error: null,
  cls: 0.001,
  issues: [],
};
```

The caller then compared this fabricated `cls` against the 0.1 pass threshold (`if (analysis.cls >=
0.1) { fail... } else { pass... }`) and reported `issues: []` as if real tap-target/overflow
detection had run. Since `cls` was always the hardcoded literal `0.001`, this comparison could
**never fail**, regardless of the actual rendered page — a real CLS regression, a real sub-24px tap
target, or real horizontal overflow would all have been silently reported as `PASS`. This is the
same bug shape as `vector-gex-depth-consistency.mjs`'s Scenario 4 (a comparison that cannot
structurally fail), just dressed up with a real screenshot capture around it rather than being
100% fictional end-to-end.

**Blast radius:** not wired into `package.json`, so not part of the CI gate — same blast radius
shape as the sibling finding: anyone who ran it by hand, or trusted the status doc's "DONE" claim,
and believed Vector's UI had been checked for CLS/tap-targets/overflow across viewports when it had
not been.

**Fix rationale — honest narrowing, not a rebuild:** implementing REAL CLS measurement from this
harness would require injecting a `PerformanceObserver` before navigation (the technique
`cls-measure.cjs` already uses) into `proxy-browser.cjs`'s spawned subprocess — real new plumbing
work beyond this PR's scope, and `cls-measure.cjs` already exists and does this correctly for any
URL, Vector's included. Real tap-target/clipped-text/overflow detection from a static PNG is not
possible at all without a DOM-aware pass (pixel-level text-leaf intersection, as
`meridian-interaction-audit.mjs` does for Meridian) — also out of scope for a small fix PR. Per
CLAUDE.md's remedy guidance, the safe fix for a smaller issue inside an otherwise-real script is to
stop fabricating the result rather than rebuild undeliverable functionality: `analyzeScreenshot` is
now `checkScreenshotCaptured`, which honestly reports only capture/non-blank status, with no CLS or
issues field at all. The header comment and status doc are corrected to say plainly what is and
isn't measured, rather than silently leaving the "DONE" claim standing.

**Fix:**
- `scripts/audit/vector-ui-comprehensive-audit.mjs`: renamed `analyzeScreenshot` →
  `checkScreenshotCaptured`, removed the fabricated `cls`/`issues` fields, removed the CLS
  threshold comparison that could never fail, updated the per-surface result shape (`status:
  'CAPTURED'` instead of `'OK'` with a fake `cls`) and the header docstring to disclose the real,
  narrower scope.
- `docs/audit/VECTOR-PHASE2-STATUS.md`: corrected the UNKNOWN #5 table's Tap targets/Horizontal
  overflow rows and the "Scripts delivered" summary line for this script, with dated correction
  notes explaining what was fabricated and what remains genuinely unmeasured (tap targets, clipped
  text, overflow — all still open gaps, not closed by this fix).
- No test added: this is a `.mjs` CLI script with no corresponding `*.test.ts`, matching the
  pattern of its sibling audit scripts; `node --check` confirms the edited file parses, and the
  edit is a pure removal of a fabricated branch plus a rename — there is no new logic to regress.

| **Status** | FIXED |
|---|---|
