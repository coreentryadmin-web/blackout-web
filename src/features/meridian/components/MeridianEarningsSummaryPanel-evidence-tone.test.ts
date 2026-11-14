/**
 * Regression (round 569, 2026-11-14 — Meridian UI-consumers sign-bias audit, the follow-up round
 * 565 asked for after fixing the same bug class in meridian-viz.tsx).
 *
 * `idea.evidenceNet` (meridian-summary-core.ts) is a SIGNED score already rounded to 4dp by the
 * sign-safe `round()` (meridian-viz-core.ts — ties away from zero symmetrically and collapses
 * `-0` to `0`). `MeridianEarningsSummaryPanel.tsx`'s `IdeaCard` used to re-truncate that value to
 * a coarser 0dp display precision (`(evidenceNet * 100).toFixed(0)`) while deriving its "mv-bull"/
 * "mv-bear" tone and its "+" sign prefix from the RAW, pre-truncation value — the exact shape
 * round 551/565 already fixed in meridian-viz.tsx's `fmtSignedPct`/`pctTone`: text and tone must
 * derive from the SAME rounded value, or a value that rounds to zero can render as a colored,
 * signed non-zero.
 *
 * Two concrete failure modes this proves:
 *  - evidenceNet = 0.003 (tiny bullish): old code painted "mv-bull" (green) with a "+" sign, but
 *    `(0.3).toFixed(0)` prints "0" — a green "+0" that looks decisively bullish while displaying
 *    zero.
 *  - evidenceNet = -0.003 (tiny bearish): old code painted "mv-bear" (red), and native `toFixed`
 *    preserves the sign of a magnitude that rounds to zero (`(-0.3).toFixed(0) === "-0"`), so the
 *    text itself read the self-contradictory "-0" inside a red badge.
 *
 * The fix rounds ONCE, at display precision, with the same sign-safe `round()`, and derives both
 * the sign prefix and the tone from that single value — so a score that rounds to zero is neutral
 * text "0" with no color, and a real non-zero score keeps a consistent sign/tone/text triple.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { round } from "@/lib/meridian/meridian-viz-core";

const SRC_PATH = join(
  process.cwd(),
  "src/features/meridian/components/MeridianEarningsSummaryPanel.tsx"
);
const src = readFileSync(SRC_PATH, "utf8");

/** The OLD, buggy derivation — kept here only to prove what it would have rendered. */
function oldEvidenceRender(evidenceNet: number): { tone: "bull" | "bear" | "flat"; text: string } {
  const tone = evidenceNet > 0 ? "bull" : evidenceNet < 0 ? "bear" : "flat";
  const sign = evidenceNet > 0 ? "+" : "";
  const text = `${sign}${(evidenceNet * 100).toFixed(0)}`;
  return { tone, text };
}

/** The NEW derivation, mirroring exactly what the fixed component now does. */
function newEvidenceRender(evidenceNet: number): { tone: "bull" | "bear" | "flat"; text: string } {
  const evidenceScore = round(evidenceNet * 100, 0);
  const tone = evidenceScore > 0 ? "bull" : evidenceScore < 0 ? "bear" : "flat";
  const sign = evidenceScore > 0 ? "+" : "";
  const text = `${sign}${evidenceScore}`;
  return { tone, text };
}

test("RED proof: the old raw-sign derivation renders a self-contradictory colored zero", () => {
  // Tiny bullish score that rounds to zero at display precision.
  const posBug = oldEvidenceRender(0.003);
  assert.equal(posBug.text, "+0", "old code prints a signed '+0'");
  assert.equal(posBug.tone, "bull", "old code paints it green despite displaying zero");

  // Tiny bearish score — native toFixed preserves the sign of a zero-rounding magnitude.
  const negBug = oldEvidenceRender(-0.003);
  assert.equal(negBug.text, "-0", "old code prints the self-contradictory '-0'");
  assert.equal(negBug.tone, "bear", "old code paints it red on top of the '-0' text");
});

test("GREEN proof: the fixed derivation is neutral, never a colored zero", () => {
  const pos = newEvidenceRender(0.003);
  assert.equal(pos.text, "0", "fixed code must not print a signed zero");
  assert.equal(pos.tone, "flat", "fixed code must not color a value that rounds to zero");

  const neg = newEvidenceRender(-0.003);
  assert.equal(neg.text, "0", "fixed code must not print '-0'");
  assert.equal(neg.tone, "flat", "fixed code must not color a value that rounds to zero");
});

test("GREEN proof: a genuine non-zero evidence score still renders signed and colored", () => {
  const bullish = newEvidenceRender(0.3); // -> 30 after *100
  assert.equal(bullish.text, "+30");
  assert.equal(bullish.tone, "bull");

  const bearish = newEvidenceRender(-0.3); // -> -30 after *100
  assert.equal(bearish.text, "-30");
  assert.equal(bearish.tone, "bear");
});

test("source: IdeaCard's evidence tone/text must derive from the SAME rounded value, not the raw idea.evidenceNet", () => {
  assert.doesNotMatch(
    src,
    /idea\.evidenceNet > 0 \? "mv-bull" : idea\.evidenceNet < 0 \? "mv-bear" : ""/,
    "evidence tone must not regress to reading the raw, pre-rounded evidenceNet"
  );
  assert.match(
    src,
    /round\(idea\.evidenceNet \* 100, 0\)/,
    "evidence score must be rounded once, at display precision, with the sign-safe round()"
  );
  assert.match(
    src,
    /evidenceScore > 0 \? "mv-bull" : evidenceScore < 0 \? "mv-bear" : ""/,
    "evidence tone must derive from the rounded evidenceScore"
  );
});

test("source: MeridianEarningsSummaryPanel imports the sign-safe round() from meridian-viz-core", () => {
  assert.match(
    src,
    /import\s*\{\s*etWallClockToIso,\s*round\s*\}\s*from\s*"@\/lib\/meridian\/meridian-viz-core"/,
    "must import the shared sign-safe round(), not reinvent rounding locally"
  );
});
