import { test } from "node:test";
import assert from "node:assert/strict";
import { changePctTone, fmtChangePct, roundedChangePct } from "./vector-daily-chart-format";

test("fmtChangePct: ordinary signed percent with 2 decimals", () => {
  assert.equal(fmtChangePct(1.25), "+1.25%");
  assert.equal(fmtChangePct(-1.25), "-1.25%");
  assert.equal(fmtChangePct(null), "—");
  assert.equal(fmtChangePct(undefined), "—");
});

// REGRESSION (round 551, 2026-11-14): a bar-body change that rounds to exactly 0.00% must never
// print a self-contradictory signed zero, matching the bug this desk already fixed elsewhere
// (signedWholePct, fmtSignedDistPct).
test("fmtChangePct: a change that rounds to exactly 0.00% never prints a signed zero", () => {
  assert.equal(fmtChangePct(-0.001), "0.00%", "must not be \"-0.00%\"");
  assert.equal(fmtChangePct(0.001), "0.00%", "must not be \"+0.00%\"");
  assert.equal(fmtChangePct(-0.004), "0.00%", "must not be \"-0.00%\"");
  assert.equal(fmtChangePct(0), "0.00%");
  assert.equal(fmtChangePct(-0), "0.00%");
});

// REGRESSION (round 551, 2026-11-14): the hover readout's color class used to key off the same
// raw, unrounded value the (already buggy) text did — so the SAME near-zero change that now
// renders "0.00%" above used to also paint the figure red/green. Tone must agree with the text.
test("changePctTone: agrees with fmtChangePct's rounding — a near-zero change is flat, not up/down", () => {
  assert.equal(changePctTone(-0.001), "flat");
  assert.equal(changePctTone(0.001), "flat");
  assert.equal(changePctTone(1.25), "up");
  assert.equal(changePctTone(-1.25), "down");
  assert.equal(changePctTone(null), "flat");
  assert.equal(changePctTone(undefined), "flat");
});

test("roundedChangePct: rounds to 2 decimals, null-tolerant", () => {
  assert.equal(roundedChangePct(1.2345), 1.23);
  assert.equal(roundedChangePct(1.237), 1.24);
  assert.equal(roundedChangePct(null), null);
  assert.equal(roundedChangePct(Number.NaN), null);
});
