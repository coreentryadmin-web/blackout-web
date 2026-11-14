import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  fmtSignedPts1,
  roundedSignedPts1,
  signedPts1Bucket,
} from "./AdminSpxDashboard";

// REGRESSION (round 570, 2026-11-14 — repo-wide toFixed(0|1)-adjacent-sign-ternary grep, follow-up
// to round 569's Meridian evidenceNet fix, PR #7982). Both "Avg PnL" MegaStat tiles in
// AdminSpxDashboard.tsx built their "+"/"" text prefix AND their bull/bear tone/trend off the
// SAME raw, unrounded `avg_pnl_pts` (a plain Postgres AVG() aggregate with no rounding anywhere
// upstream — db.ts's fetchSpxAdminRollups: `Number(avgRes.rows[0]?.avg_pnl ?? 0)`), then
// independently truncated that raw value via `.toFixed(1)` for display. A session whose closed
// SPX plays roughly cancel out (e.g. avg_pnl_pts = -0.03) rounds to a flat "0.0" in text, but
// native `toFixed` preserves the ORIGINAL sign even once the rounded magnitude is exactly zero
// (`(-0.03).toFixed(1) === "-0.0"`) — and the raw `-0.03 < 0` check still painted a decisive
// "bear" (red) tone and a "down" trend arrow on top of text reading zero.

describe("roundedSignedPts1", () => {
  it("collapses a tiny negative value that rounds to 0.0 onto a signless zero", () => {
    const r = roundedSignedPts1(-0.03);
    assert.equal(Math.abs(r), 0, "magnitude 0.03 rounds to 0 at 1dp");
    assert.equal(r.toFixed(1), "0.0", "never the self-contradictory '-0.0'");
  });

  it("collapses a tiny positive value that rounds to 0.0 onto a signless zero", () => {
    const r = roundedSignedPts1(0.03);
    assert.equal(Math.abs(r), 0);
    assert.equal(r.toFixed(1), "0.0");
  });

  it("rounds genuine nonzero values normally, symmetric in both directions", () => {
    assert.equal(roundedSignedPts1(5.46), 5.5);
    assert.equal(roundedSignedPts1(-5.46), -5.5);
  });

  it("is 0 for non-finite input (defensive — db.ts already coalesces via ?? 0, but never trust a formatter to blow up on NaN)", () => {
    assert.equal(roundedSignedPts1(NaN), 0);
    assert.equal(roundedSignedPts1(Infinity), 0);
  });
});

describe("fmtSignedPts1", () => {
  it("renders a tiny negative value as a bare '0.0', never '-0.0'", () => {
    assert.equal(fmtSignedPts1(-0.03), "0.0");
  });

  it("renders a tiny positive value as a bare '0.0', never '+0.0'", () => {
    assert.equal(fmtSignedPts1(0.03), "0.0");
  });

  it("renders genuine signed values with the correct prefix", () => {
    assert.equal(fmtSignedPts1(1.26), "+1.3");
    assert.equal(fmtSignedPts1(-1.26), "-1.3");
  });
});

// RED proof — the OLD expressions, copied verbatim from the pre-fix source
// (`${n >= 0 ? "+" : ""}${n.toFixed(1)}` for text, `n >= 0 ? "bull" : "bear"` for tone, and for
// the second call site `n >= 0 ? "up" : "down"` for trend with no reachable "flat" branch), kept
// here only to prove what they would have rendered for the exact repro values this fix targets.
function oldAvgPnlRender(n: number): { text: string; tone: "bull" | "bear"; trend: "up" | "down" } {
  return {
    text: `${n >= 0 ? "+" : ""}${n.toFixed(1)}`,
    tone: n >= 0 ? "bull" : "bear",
    trend: n >= 0 ? "up" : "down",
  };
}

describe("RED proof: the old raw-sign derivation rendered a self-contradictory colored zero", () => {
  it("a tiny negative avg_pnl_pts (-0.03) rendered a signed '-0.0' inside a red 'bear'/'down' tile", () => {
    const old = oldAvgPnlRender(-0.03);
    assert.equal(old.text, "-0.0", "old code prints the self-contradictory '-0.0'");
    assert.equal(old.tone, "bear", "old code paints it red on top of the '-0.0' text");
    assert.equal(old.trend, "down");
  });

  it("a tiny positive avg_pnl_pts (0.03) rendered a stray '+0.0' inside a green 'bull'/'up' tile", () => {
    const old = oldAvgPnlRender(0.03);
    assert.equal(old.text, "+0.0", "old code prints a stray '+0.0'");
    assert.equal(old.tone, "bull", "old code paints it green despite displaying zero");
    assert.equal(old.trend, "up");
  });
});

describe("signedPts1Bucket", () => {
  it("is 'neutral' for a tiny negative value that fmtSignedPts1 renders as flat '0.0' — the bug this closes", () => {
    assert.equal(fmtSignedPts1(-0.03), "0.0", "fixture: text must read flat");
    assert.equal(signedPts1Bucket(-0.03), "neutral", "tone must agree — never 'neg' for a flat-reading value");
  });

  it("is 'neutral' for a tiny positive value that fmtSignedPts1 renders as flat '0.0'", () => {
    assert.equal(fmtSignedPts1(0.03), "0.0", "fixture: text must read flat");
    assert.equal(signedPts1Bucket(0.03), "neutral", "tone must agree — never 'pos' for a flat-reading value");
  });

  it("is exactly neutral at zero", () => {
    assert.equal(signedPts1Bucket(0), "neutral");
  });

  it("is 'pos'/'neg' for genuine nonzero values, matching fmtSignedPts1's own sign", () => {
    assert.equal(signedPts1Bucket(2.3), "pos");
    assert.equal(signedPts1Bucket(-4.9), "neg");
  });

  it("never disagrees with fmtSignedPts1 across a sweep of signed magnitudes", () => {
    for (const v of [-5.2, -0.5, -0.04, 0, 0.04, 0.5, 5.2]) {
      const text = fmtSignedPts1(v);
      const bucket = signedPts1Bucket(v);
      const textSign = text.startsWith("+") ? "pos" : text.startsWith("-") ? "neg" : "neutral";
      assert.equal(bucket, textSign, `signedPts1Bucket(${v})=${bucket} disagrees with fmtSignedPts1 text ${text}`);
    }
  });
});
