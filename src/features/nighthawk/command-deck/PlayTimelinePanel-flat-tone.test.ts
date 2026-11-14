import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TerminalPlay } from "./types";

(globalThis as unknown as { React: typeof React }).React = React;

const load = () => import("./PlayTimelinePanel");

function play(overrides: Partial<TerminalPlay> = {}): TerminalPlay {
  return {
    id: "SWING:NVDA",
    ticker: "NVDA",
    direction: "LONG",
    contract: "182C · SWING",
    score: 80,
    status: "OPEN",
    horizon: "SWING",
    exitModel: "SCALE_OUT",
    factors: [],
    gates: [],
    recommendation: "HOLD",
    firstFlaggedAt: "2026-08-03T11:20:00-04:00",
    ...overrides,
  };
}

function matchNowNode(html: string): string {
  // The "now" / "Live" node is the one whose own detail div reads "Live" (no nested divs
  // between the body open tag and its label+detail children — anchor tightly on that exact
  // shape so a different node earlier in the markup can never be captured instead).
  const m = html.match(
    /<div class="nh-deck-timeline-body([^"]*)"><div class="nh-deck-timeline-label">[^<]*<\/div><div class="nh-deck-timeline-detail">Live<\/div>/,
  );
  assert.ok(m, "expected a 'Live' timeline node to render");
  return m![1];
}

// BUG FIX (Ask Largo standing mandate, round 557, 2026-11-14 — same tone-vs-text contradiction
// class as #7945/#7946/#7947/#7948/#7955/#7966/#7968/#7969/#7970): `eventTone()` decided the
// "now"/"milestone" timeline node's color off a bare `(event.pnlPct ?? 0) >= 0 ? "up" : "dn"`
// split, with no flat/neutral branch. A live, still-open SWING or 0DTE play sitting at exactly
// 0% P&L (routine right after commit, before the underlying has moved) renders its own node's
// LABEL correctly as "0%" (formatSignedPct's `n > 0` sign check is already strict) but painted
// the node's text hard bullish green via the "up" tone class — a genuine, reproducible
// text-vs-color contradiction, not a hypothetical.
test("PlayTimelinePanel: a live SWING play flat at exactly 0% P&L renders a flat tone, not bullish 'up', on its 'now' node", async () => {
  const { PlayTimelinePanel } = await load();
  const html = renderToStaticMarkup(
    React.createElement(PlayTimelinePanel, {
      play: play({ pnlPct: 0 }),
      nowMs: Date.parse("2026-08-03T12:00:00-04:00"),
    }),
  );
  assert.match(html, />0%</, 'the "now" node must render the literal flat text "0%"');
  const cls = matchNowNode(html);
  assert.ok(!/\bup\b/.test(cls), `a flat (0%) "now" node must not carry the bullish "up" tone class (got class="${cls}")`);
  assert.ok(!/\bdn\b/.test(cls), `a flat (0%) "now" node must not carry the bearish "dn" tone class either (got class="${cls}")`);
});

test("PlayTimelinePanel: a live play genuinely up renders the bullish 'up' tone on its 'now' node", async () => {
  const { PlayTimelinePanel } = await load();
  const html = renderToStaticMarkup(
    React.createElement(PlayTimelinePanel, {
      play: play({ pnlPct: 12 }),
      nowMs: Date.parse("2026-08-03T12:00:00-04:00"),
    }),
  );
  const cls = matchNowNode(html);
  assert.match(cls, /\bup\b/);
});

test("PlayTimelinePanel: a live play genuinely down renders the bearish 'dn' tone on its 'now' node", async () => {
  const { PlayTimelinePanel } = await load();
  const html = renderToStaticMarkup(
    React.createElement(PlayTimelinePanel, {
      play: play({ pnlPct: -8 }),
      nowMs: Date.parse("2026-08-03T12:00:00-04:00"),
    }),
  );
  const cls = matchNowNode(html);
  assert.match(cls, /\bdn\b/);
});
