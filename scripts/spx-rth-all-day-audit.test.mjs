import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

// This script is a live, network-calling orchestrator (fetches real app endpoints) with no
// exported pure functions and no prior test file — same shape as full-site-deep-audit.mjs, whose
// own test file (full-site-deep-audit.test.mjs) pins source-level invariants for the identical
// reason: a true behavioral test would need a live server + live upstream data, which this
// sandbox's test run does not have. Source-text assertions are the honest, established pattern
// here for pinning "this call site is guarded the way it must be," not a workaround.
const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(here, "spx-rth-all-day-audit.mjs"), "utf8");

// REGRESSION (2026-11-14): spxCrossEndpointCheck's two spotsAgree() calls were the only
// spotsAgree/flipsAgree call sites in the whole repo that relied on cross-tool-tolerance.mjs's own
// internal "non-finite input -> treat as agreeing" fallback instead of declaring the fail-closed
// intent explicitly with a Number.isFinite pre-guard, the way every sibling call site does
// (this file's own deskLaneCheck a few dozen lines below, spx-dashboard-e2e-audit.mjs,
// vector-rth-minute-audit.mjs, grid-rth-all-day-audit.mjs, zerodte-integration-audit.mjs). A
// missing/NaN spot from either the heatmap or the positioning/merged endpoint would silently
// satisfy the comparison rather than being surfaced as a real data gap the same way every other
// cross-tool spot check in this codebase is guarded.
test("spxCrossEndpointCheck's liveSpot/hmSpot spotsAgree call is Number.isFinite-guarded on both operands", () => {
  assert.match(
    src,
    /if \(Number\.isFinite\(liveSpot\) && Number\.isFinite\(hmSpot\) && !spotsAgree\(liveSpot, hmSpot, hmSpot\)\)/,
    "the merged-vs-heatmap spotsAgree call must not rely on spotsAgree's own non-finite fallback"
  );
});

test("spxCrossEndpointCheck's hmSpot/posSpot spotsAgree call is Number.isFinite-guarded on both operands", () => {
  assert.match(
    src,
    /if \(Number\.isFinite\(hmSpot\) && Number\.isFinite\(posSpot\) && !spotsAgree\(hmSpot, posSpot, hmSpot\)\)/,
    "the heatmap-vs-positioning spotsAgree call must not rely on spotsAgree's own non-finite fallback"
  );
});

test("every spotsAgree/flipsAgree call in this file is immediately preceded by a Number.isFinite guard on the same line or the line above", () => {
  const lines = src.split("\n");
  let checked = 0;
  for (let i = 0; i < lines.length; i++) {
    if (/\b(?:spotsAgree|flipsAgree)\(/.test(lines[i])) {
      const window = `${lines[i - 1] ?? ""}\n${lines[i]}`;
      assert.match(
        window,
        /Number\.isFinite\(/,
        `line ${i + 1} calls spotsAgree/flipsAgree without a visible Number.isFinite guard: ${lines[i].trim()}`
      );
      checked++;
    }
  }
  assert.ok(checked >= 4, `expected to find the known spotsAgree/flipsAgree call sites, found ${checked}`);
});
