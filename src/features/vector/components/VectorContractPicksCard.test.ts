import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(process.cwd(), "src/features/vector");

test("VectorContractPicksCard: loading and quality-bar-empty states are distinct from silent null", () => {
  const src = readFileSync(join(root, "components/VectorContractPicksCard.tsx"), "utf8");
  // Regression guard for the bug where `if (!picks.length) return null;` fired unconditionally —
  // a member had no way to tell "still fetching" apart from "no contract cleared the bar" apart
  // from "no directional play at all" (the one case that legitimately renders nothing).
  assert.match(src, /if \(!picks\.length && !closedPicks\.length\)/, "empty only when no active and no closed picks");
  assert.match(src, /if \(loading\)/, "loading state must be handled before falling through to the quality-bar-empty case");
  assert.match(
    src,
    /pivotPickWaitingCopy/,
    "pivot plays show an honest PLYS waiting state instead of rendering nothing"
  );
  assert.match(src, /vector-contract-picks-list-closed/);
});

test("VectorContractPicksCard: loading state acknowledges a closed session instead of reading as stuck", () => {
  // Regression guard (2026-09-04 audit finding): off-hours, the pick fetch genuinely still runs
  // (verified live — it resolves with real last-session picks, just slower than during RTH), but
  // the loading copy used to be a single hardcoded live-scan sentence with no liveSession branch
  // at all — unlike its sibling VectorHelixRail, which already distinguishes "waiting for prints"
  // from "session closed" once its own loading finishes. A member watching the slower off-hours
  // fetch had no signal the wait was expected, so it read as stuck/broken. Fixed by branching the
  // loading copy on `liveSession` — the fetch itself, and everything once it resolves, is untouched.
  const src = readFileSync(join(root, "components/VectorContractPicksCard.tsx"), "utf8");
  assert.match(src, /liveSession/, "Props must accept liveSession so the loading copy can be session-aware");
  const loadingBlockMatch = src.match(/if \(loading\) \{[\s\S]*?\n {4}\}/);
  assert.ok(loadingBlockMatch, "loading branch must exist");
  const loadingBlock = loadingBlockMatch![0];
  assert.match(
    loadingBlock,
    /liveSession/,
    "the loading branch itself must read liveSession, not just declare the prop"
  );
  assert.match(
    loadingBlock,
    /[Ss]ession closed/,
    "closed-market loading copy must say the session is closed, mirroring VectorHelixRail's pattern"
  );
});

// BUG FIX (round 307 DISCOVERY sweep): the "no contract cleared the bar" branch read
// `play.bias !== "neutral"` — the RAW bias, which stays "neutral" for a pivot play's whole
// lifetime even after spot commits past the gamma flip (vector-play-engine.ts: "pivot stays
// neutral in bias"). Because `spot` was a documented-but-unused prop, a committed pivot play with
// zero qualifying contracts fell through to `pivotPickWaitingCopy` and permanently showed the
// "contract picks rank once price commits above or below the flip" copy, even once it already
// had. Fixed by switching to `effectivePickBias` (spot + gammaFlip aware) and threading `spot`
// into `pivotPickWaitingCopy` too, so it stops claiming "still waiting" once commit has happened.
test("VectorContractPicksCard: quality-bar-empty check uses effective bias, not raw play.bias", () => {
  const src = readFileSync(join(root, "components/VectorContractPicksCard.tsx"), "utf8");
  assert.match(
    src,
    /effectivePickBias\(play, spot, gammaFlip\)/,
    "the empty-state branch must resolve EFFECTIVE bias (spot + gammaFlip), not read play.bias raw"
  );
  assert.doesNotMatch(
    src,
    /if \(play && play\.bias !== "neutral"\)/,
    "must not regress back to gating the quality-bar-empty message on raw play.bias"
  );
  assert.match(
    src,
    /pivotPickWaitingCopy\(play, spot, gammaFlip\)/,
    "spot must be threaded into pivotPickWaitingCopy so it can tell waiting-for-commit apart from already-committed"
  );
});

test("VectorContractPicksCard: both call sites thread liveSession through (blast radius)", () => {
  // Same root cause reaches VectorPageShell's action rail (desktop 4th column / mobile Plays
  // segment — the finding's own repro path) AND VectorComparePlayStrip (the 4-up Compare desk's
  // per-ticker play rail) — both call the card with a `loading` prop already, both had liveSession
  // in scope already, and neither passed it through before this fix.
  const shell = readFileSync(join(root, "components/VectorPageShell.tsx"), "utf8");
  const compareStrip = readFileSync(join(root, "components/VectorComparePlayStrip.tsx"), "utf8");
  for (const [label, src] of [
    ["VectorPageShell", shell],
    ["VectorComparePlayStrip", compareStrip],
  ] as const) {
    const callMatch = src.match(/<VectorContractPicksCard[\s\S]*?\/>/);
    assert.ok(callMatch, `${label}: VectorContractPicksCard call site must exist`);
    assert.match(callMatch![0], /liveSession=\{liveSession\}/, `${label}: must pass liveSession into VectorContractPicksCard`);
  }
});

// REGRESSION (round 551, 2026-11-14 sign-ternary audit): both premium-drift color decisions in
// this file used to read the RAW `premiumPctFromEntry >= 0` directly — independent of the
// already-fixed (#7930) text rounding in `formatPickPremiumDriftPct` — so a drift that rounds
// down to the honest "0%" text could still paint the chip green ("up"), a direction the
// displayed magnitude contradicts. Both call sites must route color through the shared,
// identically-rounded `pickPremiumDriftTone` helper, and the "Live premium" drawer tile must
// render its text through `formatPickPremiumDriftPct` rather than re-deriving the sign/toFixed
// inline (the exact pre-#7930 bug pattern, just at a second call site #7930 never touched).
test("VectorContractPicksCard: premium-drift color/text must route through the shared, rounding-consistent helpers", () => {
  const src = readFileSync(join(root, "components/VectorContractPicksCard.tsx"), "utf8");
  assert.doesNotMatch(
    src,
    /premiumPctFromEntry\s*(\?\?\s*0\s*)?>=\s*0/,
    "must not regress to a raw >= 0 comparison for drift color"
  );
  assert.doesNotMatch(
    src,
    /open\.premiumPctFromEntry\.toFixed\(0\)/,
    "the drawer 'Live premium' tile must not re-derive signed text inline — use formatPickPremiumDriftPct"
  );
  assert.match(src, /pickPremiumDriftTone\(pick\.premiumPctFromEntry\)/, "row chip color must use the shared tone helper");
  assert.match(src, /pickPremiumDriftTone\(open\.premiumPctFromEntry\)/, "drawer tile color must use the shared tone helper");
  assert.match(
    src,
    /\{formatPickPremiumDriftPct\(open\.premiumPctFromEntry\)\} vs pick/,
    "drawer tile text must use the shared, rounding-consistent formatter"
  );
});

// BUG FIX (round 586, fail-soft-vs-genuinely-empty sweep): the "no contract cleared the bar"
// empty-state branch used to fire identically whether the pick-rank fetch genuinely succeeded
// with zero qualifying contracts OR the fetch itself failed (useVectorContractPicks's `.catch`
// silently collapsed both to the same `picks: []`). A member reading "No contract in the chain
// cleared our setup-quality bar" during a real outage was being told something false and
// specific. `error` (now threaded from useVectorActionablePicks) must be checked FIRST, before
// that confident copy, and rendered distinctly.
test("VectorContractPicksCard: a real fetch error renders distinctly, checked before the quality-bar-empty copy", () => {
  const src = readFileSync(join(root, "components/VectorContractPicksCard.tsx"), "utf8");
  assert.match(src, /error\?:\s*boolean/, "Props must accept an optional error flag");
  const emptyBranchIdx = src.indexOf("if (!picks.length && !closedPicks.length) {");
  assert.ok(emptyBranchIdx >= 0, "expected the combined-empty branch");
  const loadingIdx = src.indexOf("if (loading) {", emptyBranchIdx);
  const errorIdx = src.indexOf("if (error) {", emptyBranchIdx);
  const qualityBarIdx = src.indexOf("const effBias = play ? effectivePickBias(play, spot, gammaFlip) : null;", emptyBranchIdx);
  assert.ok(loadingIdx >= 0 && errorIdx >= 0 && qualityBarIdx >= 0, "all three branches must exist inside the combined-empty block");
  assert.ok(loadingIdx < errorIdx, "loading must still be checked before error (an in-flight retry keeps its own loading copy)");
  assert.ok(errorIdx < qualityBarIdx, "error must be checked BEFORE the confident quality-bar-empty copy");
  const errorBlockMatch = src.slice(errorIdx).match(/if \(error\) \{[\s\S]*?\n {4}\}/);
  assert.ok(errorBlockMatch, "error branch body must exist");
  assert.doesNotMatch(
    errorBlockMatch![0],
    /cleared our setup-quality bar/,
    "the error branch must not reuse the confident 'no contract cleared the bar' copy"
  );
});

test("VectorContractPicksCard: both call sites thread the new `error` prop through (blast radius)", () => {
  const shell = readFileSync(join(root, "components/VectorPageShell.tsx"), "utf8");
  const compareStrip = readFileSync(join(root, "components/VectorComparePlayStrip.tsx"), "utf8");
  for (const [label, src] of [
    ["VectorPageShell", shell],
    ["VectorComparePlayStrip", compareStrip],
  ] as const) {
    assert.match(
      src,
      /error:\s*contractPicksError/,
      `${label}: must destructure \`error\` off useVectorActionablePicks's return`
    );
    const callMatch = src.match(/<VectorContractPicksCard[\s\S]*?\/>/);
    assert.ok(callMatch, `${label}: VectorContractPicksCard call site must exist`);
    assert.match(
      callMatch![0],
      /error=\{contractPicksError\}/,
      `${label}: must pass error into VectorContractPicksCard`
    );
  }
});
