import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { VectorBoardScorecard as ScorecardData } from "@/features/nighthawk/lib/vector-board-row-utils";
import type { VectorBoardTableRow } from "@/features/nighthawk/lib/vector-board-table-utils";

// Same SSR idiom as PlaybookBoard.test.ts (classic JSX runtime expects a global React).
(globalThis as unknown as { React: typeof React }).React = React;

const loadComponent = () => import("./VectorBoardScorecard");

function scorecard(overrides: Partial<ScorecardData> = {}): ScorecardData {
  return {
    total: 6,
    winners: 2,
    runners: 1,
    open: 2,
    closed: 4,
    hitRate: 50,
    netPremiumPct: null,
    winnersFloorPct: null,
    runnerPipelinePct: null,
    avgGivebackPct: null,
    bestPick: null,
    ...overrides,
  };
}

function bestPickRow(overrides: Partial<VectorBoardTableRow> = {}): VectorBoardTableRow {
  return {
    key: "AAPL-1",
    kind: "open",
    status: "open",
    statusLabel: "OPEN",
    ticker: "AAPL",
    contractLabel: "CALL $200",
    occ: "AAPL260101C00200000",
    sessionDate: "2026-11-14",
    rank: 1,
    tier: "standard",
    entryMid: 5,
    markMid: 5.2,
    premiumPct: 4,
    peakPct: 10,
    progressPct: 40,
    reason: "",
    timestamp: new Date().toISOString(),
    setupInvalidated: false,
    ...overrides,
  };
}

async function render(data: ScorecardData) {
  const { VectorBoardScorecard } = await loadComponent();
  return renderToStaticMarkup(React.createElement(VectorBoardScorecard, { data, sessionLabel: "Today" }));
}

// BUG FIX (round 544): `vectorBoardScorecard()`'s own sign-safe rounding
// (`Math.sign(avg) * Math.round(Math.abs(avg))`, vector-board-row-utils.ts) returns the
// numeric value `-0` whenever a genuinely NEGATIVE average's magnitude rounds to exactly 0
// (e.g. sumPct/pctN = -0.3 -> Math.sign(-0.3) * Math.round(0.3) = -1 * 0 = -0, confirmed
// live via `Object.is`). `fmtSigned`'s old `v >= 0 ? "+" : ""` check is TRUE for `-0`
// (`-0 >= 0` is `true` in JS even though `Object.is(-0, 0)` is `false`), so a session whose
// net premium was actually negative rendered the spurious, direction-asserting "Net premium
// +0%" instead of a neutral "Net premium 0%".
test("VectorBoardScorecard never shows a spurious '+' prefix on a net premium of -0 (self-contradictory signed zero)", async () => {
  const html = await render(scorecard({ netPremiumPct: -0 }));
  assert.match(html, /Net premium 0%/);
  assert.doesNotMatch(html, /Net premium \+0%/);
  assert.doesNotMatch(html, /Net premium -0%/);
});

test("VectorBoardScorecard still shows a real positive net premium with its '+' prefix", async () => {
  const html = await render(scorecard({ netPremiumPct: 7 }));
  assert.match(html, /Net premium \+7%/);
});

test("VectorBoardScorecard still shows a real negative net premium with its '-' sign", async () => {
  const html = await render(scorecard({ netPremiumPct: -7 }));
  assert.match(html, /Net premium -7%/);
  assert.doesNotMatch(html, /Net premium \+-7%/);
});

// Same fix applies to the "Best pick" chip, the formatter's other call site.
test("VectorBoardScorecard best-pick chip never shows a spurious '+' on a -0 premiumPct", async () => {
  const html = await render(scorecard({ bestPick: bestPickRow({ premiumPct: -0 }) }));
  assert.match(html, /<strong>AAPL<\/strong> 0%/);
  assert.doesNotMatch(html, /<strong>AAPL<\/strong> \+0%/);
});
