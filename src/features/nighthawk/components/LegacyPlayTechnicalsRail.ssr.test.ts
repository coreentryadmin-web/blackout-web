import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TerminalPlay } from "@/features/nighthawk/command-deck/types";
import type { LegacyBoardTableRow } from "@/features/nighthawk/lib/legacy-board-table-utils";

(globalThis as unknown as { React: typeof React }).React = React;

const load = () => import("./LegacyPlayTechnicalsRail");

function play(overrides: Partial<TerminalPlay> = {}): TerminalPlay {
  return {
    id: "LEGACY:NVDA",
    ticker: "NVDA",
    direction: "LONG",
    contract: "182C · 0DTE",
    occ: "NVDA260725C00182000",
    score: 80,
    status: "OPEN",
    horizon: "LEGACY" as TerminalPlay["horizon"],
    exitModel: "RATCHET",
    factors: [],
    gates: [],
    recommendation: "HOLD",
    entry: 100,
    mark: 100,
    pnlPct: 0,
    peak: null,
    trough: null,
    ...overrides,
  };
}

// Only `row.ticker`/`row.rank`/`row.play` are read by LegacyPlayTechnicalsRail — the rest of the
// real VectorBoardTableRow shape plays no part in this component's render path, so a minimal cast
// avoids hand-filling the whole (unrelated) VectorBoardTableRow contract for this test.
function row(p: TerminalPlay): LegacyBoardTableRow {
  return { ticker: p.ticker, rank: null, play: p } as unknown as LegacyBoardTableRow;
}

// BUG FIX (Ask Largo standing mandate, round 556, 2026-11-14 — same tone-vs-text contradiction
// class as #7945/#7946/#7947/#7948/#7955/#7966/#7968): "Stock peak" decided its tone with a
// strict `play.stockPeakPct >= 0 ? "up" : "down"` split and no neutral branch, painting an
// exactly-flat 0.0% session-high green ("up") even though its own sibling bullet ("Stock trough",
// same file) already treats a non-negative value as "muted", not "up". A fresh entry's peak is
// exactly 0 until price first ticks — a routine, reachable state, not a contrived edge.
test("LegacyPlayTechnicalsRail: a flat (exactly 0) Stock peak reading is 'muted', never painted the bullish 'up' tone", async () => {
  const { LegacyPlayTechnicalsRail } = await load();
  const html = renderToStaticMarkup(
    React.createElement(LegacyPlayTechnicalsRail, {
      row: row(play({ stockPeakPct: 0, stockTroughPct: -1.2 } as Partial<TerminalPlay>)),
    }),
  );
  const peakValue = html.match(/Stock peak<\/span>\s*<span class="legacy-detail-bullet-value([^"]*)"/);
  assert.ok(peakValue, "expected a Stock peak bullet");
  assert.doesNotMatch(peakValue![1], /is-up/, "flat Stock peak (0.0%) must never be painted the bullish 'up' tone");
  assert.match(peakValue![1], /is-muted/, "flat Stock peak (0.0%) must render the neutral 'muted' tone");
});

test("LegacyPlayTechnicalsRail: a genuinely positive Stock peak still renders the bullish 'up' tone (fix is not a regression on the real case)", async () => {
  const { LegacyPlayTechnicalsRail } = await load();
  const html = renderToStaticMarkup(
    React.createElement(LegacyPlayTechnicalsRail, {
      row: row(play({ stockPeakPct: 4.3, stockTroughPct: -1.2 } as Partial<TerminalPlay>)),
    }),
  );
  const peakValue = html.match(/Stock peak<\/span>\s*<span class="legacy-detail-bullet-value([^"]*)"/);
  assert.ok(peakValue, "expected a Stock peak bullet");
  assert.match(peakValue![1], /is-up/, "a real positive Stock peak must still render the bullish 'up' tone");
});

test("LegacyPlayTechnicalsRail: a genuinely negative Stock peak renders the bearish 'down' tone", async () => {
  const { LegacyPlayTechnicalsRail } = await load();
  const html = renderToStaticMarkup(
    React.createElement(LegacyPlayTechnicalsRail, {
      row: row(play({ stockPeakPct: -2.1, stockTroughPct: -5.5 } as Partial<TerminalPlay>)),
    }),
  );
  const peakValue = html.match(/Stock peak<\/span>\s*<span class="legacy-detail-bullet-value([^"]*)"/);
  assert.ok(peakValue, "expected a Stock peak bullet");
  assert.match(peakValue![1], /is-down/, "a real negative Stock peak must render the bearish 'down' tone");
});
