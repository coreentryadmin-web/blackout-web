import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DiscoveryRationale, PlayRow, fmtPct } from "./BangerBoard.tsx";

(globalThis as unknown as { React: typeof React }).React = React;

function play(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    ticker: "TEST",
    session_date: "2026-11-13",
    contract: { strike: 100, expiry: "2026-11-20", occ: "TEST261120C00100000" },
    entry_premium: 2.5,
    last_mark: 2.5,
    peak_premium: 3.0,
    status: "STOPPED",
    scaled_already: false,
    scale_out_action: null,
    scale_out_reason: null,
    realized_pnl_pct: null,
    realized_pnl_usd: null,
    discovery: { gain: null, vol: null, dollar_vol: null, close_strength: null },
    committed_at: null,
    closed_at: "2026-11-13T20:00:00Z",
    ...overrides,
  };
}

// BUG FIX (round 483): `DiscoveryRationale`'s "$-volume" stat used to hand-roll
// `$${(v / 1_000_000).toFixed(1)}M` — no billions tier, and no round-first-then-promote guard at
// the M boundary. `screenBangerMovers` (src/lib/banger/discovery.ts) ranks candidates by raw
// dollar-volume DESCENDING with a $5-$400 price band and no upper volume cap, so this card's
// highest-ranked candidates are exactly the ones most likely to carry a multi-billion-dollar
// `dollar_vol` (a $300 stock trading 10M+ shares on a breakout day clears $3B easily).
describe("BangerBoard DiscoveryRationale: $-volume formatting", () => {
  it("promotes a billions-scale dollar_vol to the B tier instead of an overflowed 4-digit M label", () => {
    const html = renderToStaticMarkup(
      React.createElement(DiscoveryRationale, {
        discovery: { gain: 0.08, vol: 10_000_000, dollar_vol: 2_500_000_000, close_strength: 0.9 },
      })
    );
    assert.match(html, /\$2\.5B/, "2.5 billion dollars of volume must read \"$2.5B\"");
    assert.doesNotMatch(html, /\$2500\.0M/, "must never render the un-promoted, wrong-unit \"$2500.0M\"");
  });

  it("promotes a dollar_vol that ROUNDS to 1000.0M across the boundary, not just one that exceeds $1B outright", () => {
    // 999_950_000 / 1e6 = 999.95, which .toFixed(1) rounds to "1000.0" — the exact
    // round-first-then-promote boundary bug already fixed ~18+ times elsewhere in this repo
    // (fmt-money.ts's own fmtPremium, zerodte-board-format.ts, helix-flow-format.ts, spx-pulse.ts).
    const html = renderToStaticMarkup(
      React.createElement(DiscoveryRationale, {
        discovery: { gain: 0.06, vol: 4_000_000, dollar_vol: 999_950_000, close_strength: 0.85 },
      })
    );
    assert.match(html, /\$1\.0B/, "a dollar_vol that rounds to 1000.0M must promote to \"$1.0B\"");
    assert.doesNotMatch(html, /\$1000\.0M/, "must never render the literal overflowed \"$1000.0M\"");
  });

  it("still renders an ordinary sub-billion dollar_vol as an M figure", () => {
    const html = renderToStaticMarkup(
      React.createElement(DiscoveryRationale, {
        discovery: { gain: 0.05, vol: 1_000_000, dollar_vol: 38_200_000, close_strength: 0.7 },
      })
    );
    assert.match(html, /\$38\.2M/);
  });
});

// REGRESSION (round 547, 2026-11-14): `fmtPct`'s prefix check used to be `v >= 0 ? "+" : ""`
// applied to the RAW value, with a separate `.toFixed(0)` call on that same raw value.
// `.toFixed` keeps the ORIGINAL sign even once the rounded magnitude is 0
// (`(-0.3).toFixed(0) === "-0"`), so a small genuinely-negative input (e.g. a -0.3% day gain, or
// a real `-0` reaching through a sign-safe-rounding pipeline upstream) rendered a
// self-contradictory "-0%" in signed mode.
describe("BangerBoard fmtPct: signed-zero regression", () => {
  it("rounds a tiny negative value to a plain '0%', never '-0%', in signed mode", () => {
    assert.equal(fmtPct(-0.3, { signed: true }), "0%");
    assert.equal(fmtPct(-0, { signed: true }), "0%");
    assert.equal(fmtPct(0, { signed: true }), "0%");
  });

  it("still renders a real signed value correctly", () => {
    assert.equal(fmtPct(12.4, { signed: true }), "+12%");
    assert.equal(fmtPct(-12.4, { signed: true }), "-12%");
  });

  it("unsigned mode never fabricates a '-0%' either", () => {
    assert.equal(fmtPct(-0.3), "0%");
  });
});

// REGRESSION (round 547, 2026-11-14): the inline realized_pnl_pct Badge in `PlayRow` used to
// decide BOTH its tone (`play.realized_pnl_pct >= 0 ? "bull" : "bear"`, no neutral option) and
// its text sign off the RAW value, then separately `.toFixed(0)`'d that same raw value — a
// closed position realizing a hair's-breadth loss (e.g. -0.3%) rendered a BEAR (red) badge
// reading the self-contradictory "-0%".
describe("BangerBoard PlayRow: realized_pnl_pct signed-zero regression", () => {
  it("a tiny negative realized_pnl_pct renders a neutral badge reading a plain '0%'", () => {
    const html = renderToStaticMarkup(
      React.createElement(PlayRow, { play: play({ realized_pnl_pct: -0.3 }) })
    );
    assert.doesNotMatch(html, /-0%/, "a tiny loss rendered the self-contradictory '-0%'");
    assert.doesNotMatch(html, /\+0%/, "a tiny loss must never render a fabricated '+0%' gain");
    assert.match(html, /(?<![+-])0%/, "a tiny loss that rounds to zero must still render '0%'");
  });

  it("a real negative realized_pnl_pct still renders its true sign and bear tone", () => {
    const html = renderToStaticMarkup(
      React.createElement(PlayRow, { play: play({ realized_pnl_pct: -22 }) })
    );
    assert.match(html, /-22%/);
  });

  it("a real positive realized_pnl_pct still renders its true sign and bull tone", () => {
    const html = renderToStaticMarkup(
      React.createElement(PlayRow, { play: play({ realized_pnl_pct: 48 }) })
    );
    assert.match(html, /\+48%/);
  });
});
