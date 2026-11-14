import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ThesisHealthPayload } from "@/lib/zerodte/thesis-health";

(globalThis as unknown as { React: typeof React }).React = React;

const load = () => import("./ThesisHealthPanel");

function health(overrides: Partial<ThesisHealthPayload> = {}): ThesisHealthPayload {
  return {
    health: 80,
    entryIndex: 62,
    currentIndex: 62,
    delta: 0,
    rung: "INTACT",
    rungLabel: "Intact",
    pillars: [],
    moves: ["All scored pillars unchanged since commit."],
    committedAtEt: "11/14 09:31",
    computedAtEt: "10:05",
    advisory: "Hold while thesis health supports the plan.",
    thesisBreakLevel: "intact",
    thesisBreakNote: "",
    ...overrides,
  };
}

function matchDelta(html: string): [string, string] {
  const m = html.match(/<span class="d([^"]*)">\s*Δ\s*([^<]*)<\/span>/);
  assert.ok(m, "expected a delta chip");
  return [m![1], m![2]];
}

// BUG FIX (Ask Largo standing mandate, round 556, 2026-11-14 — same tone-vs-text contradiction
// class as #7945/#7946/#7947/#7948/#7955/#7966/#7968/#7969): the delta chip used to paint an
// exactly-0 conviction-index delta bullish green with a fabricated "+0" sign. delta===0 is the
// routine state right after commit, before the first live re-score (entryIndex===currentIndex).
test("ThesisHealthPanel: a delta of exactly 0 (fresh commit, no live re-score yet) renders no sign and no bullish/bearish class", async () => {
  const { ThesisHealthPanel } = await load();
  const html = renderToStaticMarkup(
    React.createElement(ThesisHealthPanel, { health: health({ delta: 0 }), liveRec: "HOLD" }),
  );
  const [cls, text] = matchDelta(html);
  assert.equal(cls, "", "a flat delta must carry no tone class (neither 'up' nor 'dn')");
  assert.equal(text.trim(), "0", 'a flat delta must render bare "0", not a fabricated "+0"');
});

test("ThesisHealthPanel: a genuinely positive delta still renders '+N' and the bullish 'up' class", async () => {
  const { ThesisHealthPanel } = await load();
  const html = renderToStaticMarkup(
    React.createElement(ThesisHealthPanel, {
      health: health({ delta: 7, entryIndex: 55, currentIndex: 62 }),
      liveRec: "HOLD",
    }),
  );
  const [cls, text] = matchDelta(html);
  assert.match(cls, / up/);
  assert.equal(text.trim(), "+7");
});

test("ThesisHealthPanel: a genuinely negative delta renders the bearish 'dn' class with no spurious '+'", async () => {
  const { ThesisHealthPanel } = await load();
  const html = renderToStaticMarkup(
    React.createElement(ThesisHealthPanel, {
      health: health({ delta: -9, entryIndex: 62, currentIndex: 53 }),
      liveRec: "HOLD",
    }),
  );
  const [cls, text] = matchDelta(html);
  assert.match(cls, / dn/);
  assert.equal(text.trim(), "-9");
});
