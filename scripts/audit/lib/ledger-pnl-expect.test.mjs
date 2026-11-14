import { test } from "node:test";
import assert from "node:assert/strict";
import { expectedLedgerPnlPct, ledgerPnlMatches } from "./ledger-pnl-expect.mjs";

function row(overrides) {
  return {
    is_condor: false,
    closed_reason: null,
    entry_premium: 1,
    last_mark: 1,
    peak_premium: null,
    trough_premium: null,
    exit_policy_at_commit: null,
    trim_regime: null,
    ...overrides,
  };
}

test("stopped row frozen under RATCHET pins flat to -50 regardless of how high the peak ran — ratchet banks nothing on the way up (matches directionalClosedDisplayPnlPct exactly)", () => {
  const r = row({
    closed_reason: "stopped",
    entry_premium: 1,
    peak_premium: 1.6, // +60% peak
    exit_policy_at_commit: "ratchet",
    trim_regime: "neutral",
  });
  assert.equal(expectedLedgerPnlPct(r), -50);
});

test("stopped row with NO frozen exit policy (legacy/unknown) also pins flat to -50, deliberately the safe direction", () => {
  const r = row({
    closed_reason: "stopped",
    entry_premium: 1,
    peak_premium: 1.6,
    exit_policy_at_commit: null,
  });
  assert.equal(expectedLedgerPnlPct(r), -50);
});

test("stopped row frozen under TRIM_SCALE in the NEUTRAL regime blends banked tranches at the REAL [20,50] thresholds, not a hardcoded [25,50]", () => {
  // peak +55% clears both neutral thresholds (20, 50): armed=2.
  // blended = 1/3*20 + 1/3*50 + 1/3*(-50) = (20+50-50)/3 = 6.67
  const r = row({
    closed_reason: "stopped",
    entry_premium: 1,
    peak_premium: 1.55,
    exit_policy_at_commit: "trim_scale",
    trim_regime: "neutral",
  });
  assert.equal(expectedLedgerPnlPct(r), 6.67);
});

test("stopped row frozen under TRIM_SCALE in the TREND regime uses the trend thresholds [40,80], never the neutral ones", () => {
  // peak +45% clears only the trend first threshold (40), not the second (80): armed=1.
  // blended = 1/3*40 + 2/3*(-50) = (40-100)/3 = -20
  const r = row({
    closed_reason: "stopped",
    entry_premium: 1,
    peak_premium: 1.45,
    exit_policy_at_commit: "trim_scale",
    trim_regime: "trend",
  });
  assert.equal(expectedLedgerPnlPct(r), -20);
});

test("stopped row frozen under TRIM_SCALE whose peak never cleared the first tranche threshold for its regime pins flat to -50 (armed=0)", () => {
  const r = row({
    closed_reason: "stopped",
    entry_premium: 1,
    peak_premium: 1.1, // +10%, below even the RANGE regime's 15% floor
    exit_policy_at_commit: "trim_scale",
    trim_regime: "range",
  });
  assert.equal(expectedLedgerPnlPct(r), -50);
});

test("non-stopped directional row uses the plain pinned (mark-entry)/entry formula, unaffected by this fix", () => {
  const r = row({ closed_reason: null, entry_premium: 2, last_mark: 2.5 });
  assert.equal(expectedLedgerPnlPct(r), 25);
});

test("condor branch is untouched by this fix (seller-framed, no exit-mode concept)", () => {
  const r = row({ is_condor: true, entry_premium: 2, last_mark: 1.5 });
  assert.equal(expectedLedgerPnlPct(r), 25);
});

test("ledgerPnlMatches: a real ratchet stop reported correctly at -50 is NOT flagged as a mismatch", () => {
  const r = row({
    closed_reason: "stopped",
    entry_premium: 1,
    peak_premium: 1.6,
    exit_policy_at_commit: "ratchet",
    live_pnl_pct: -50,
  });
  assert.equal(ledgerPnlMatches(r), true);
});
