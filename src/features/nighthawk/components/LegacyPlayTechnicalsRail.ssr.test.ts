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

// BUG FIX (round 570, 2026-11-14 — repo-wide toFixed(0|1)-adjacent-sign-ternary grep, follow-up to
// the round 556 fix above, which only closed the EXACT-zero case). `stockPeakPct`/
// `stockTroughPct` are already rounded to 2dp upstream (use-legacy-quotes.ts's `round2`) — a
// FINER precision than this bullet's own `.toFixed(1)` display — so a genuinely reachable
// near-zero 2dp value (e.g. -0.03, a session high/low barely off entry) used to render flat
// "-0.0%" text (native toFixed preserves the original sign even once the rounded magnitude is
// exactly zero) while still painting a decisive "down" (red) tone off the RAW pre-display-
// rounding value. `pctToneAt1dp` shares `fmtPct`'s exact 1dp rounding so tone and text can never
// disagree again.
test("LegacyPlayTechnicalsRail: a near-zero (-0.03) Stock peak renders flat '0.0%' text, never '-0.0%', and 'muted' tone, never 'down'", async () => {
  const { LegacyPlayTechnicalsRail } = await load();
  const html = renderToStaticMarkup(
    React.createElement(LegacyPlayTechnicalsRail, {
      row: row(play({ stockPeakPct: -0.03, stockTroughPct: -5.5 } as Partial<TerminalPlay>)),
    }),
  );
  const peakValue = html.match(/Stock peak<\/span>\s*<span class="legacy-detail-bullet-value([^"]*)">([^<]*)<\/span>/);
  assert.ok(peakValue, "expected a Stock peak bullet");
  assert.doesNotMatch(peakValue![2], /-0\.0%/, `must never render a self-contradictory signed zero, got: ${peakValue![2]}`);
  assert.match(peakValue![2], /(?<!-)0\.0%/, "text must read flat");
  assert.doesNotMatch(peakValue![1], /is-down/, "a flat-rounding value must never paint the bearish 'down' tone");
  assert.match(peakValue![1], /is-muted/, "a flat-rounding value must render the neutral 'muted' tone");
});

test("LegacyPlayTechnicalsRail: a near-zero (0.03) Stock trough renders flat '0.0%' text, never '+0.0%', and 'muted' tone, never 'up'", async () => {
  const { LegacyPlayTechnicalsRail } = await load();
  const html = renderToStaticMarkup(
    React.createElement(LegacyPlayTechnicalsRail, {
      row: row(play({ stockPeakPct: 5.5, stockTroughPct: 0.03 } as Partial<TerminalPlay>)),
    }),
  );
  const troughValue = html.match(/Stock trough<\/span>\s*<span class="legacy-detail-bullet-value([^"]*)">([^<]*)<\/span>/);
  assert.ok(troughValue, "expected a Stock trough bullet");
  assert.doesNotMatch(troughValue![2], /\+0\.0%/, `must never render a stray '+0.0%', got: ${troughValue![2]}`);
  assert.match(troughValue![2], /(?<!\+)0\.0%/, "text must read flat");
  assert.doesNotMatch(troughValue![1], /is-up/, "a flat-rounding value must never paint the bullish 'up' tone");
  assert.match(troughValue![1], /is-muted/, "a flat-rounding value must render the neutral 'muted' tone");
});

test("LegacyPlayTechnicalsRail: a genuinely positive Stock trough now renders the bullish 'up' tone (disclosed behavior widening — real signal preserved, only the zero-rounding false positive removed)", async () => {
  const { LegacyPlayTechnicalsRail } = await load();
  const html = renderToStaticMarkup(
    React.createElement(LegacyPlayTechnicalsRail, {
      row: row(play({ stockPeakPct: 6.1, stockTroughPct: 2.4 } as Partial<TerminalPlay>)),
    }),
  );
  const troughValue = html.match(/Stock trough<\/span>\s*<span class="legacy-detail-bullet-value([^"]*)">([^<]*)<\/span>/);
  assert.ok(troughValue, "expected a Stock trough bullet");
  assert.match(troughValue![1], /is-up/, "a position that never dipped below a genuinely positive excursion is bullish, not merely 'muted'");
});

test("LegacyPlayTechnicalsRail: a genuinely negative Stock trough still renders the bearish 'down' tone (no regression)", async () => {
  const { LegacyPlayTechnicalsRail } = await load();
  const html = renderToStaticMarkup(
    React.createElement(LegacyPlayTechnicalsRail, {
      row: row(play({ stockPeakPct: 6.1, stockTroughPct: -5.5 } as Partial<TerminalPlay>)),
    }),
  );
  const troughValue = html.match(/Stock trough<\/span>\s*<span class="legacy-detail-bullet-value([^"]*)">([^<]*)<\/span>/);
  assert.ok(troughValue, "expected a Stock trough bullet");
  assert.match(troughValue![1], /is-down/, "a real negative Stock trough must render the bearish 'down' tone");
});
