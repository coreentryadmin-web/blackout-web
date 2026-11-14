import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { VectorBoardCalendar, fmtSigned } from "./VectorBoardCalendar";
import type { VectorBoardCalendarBucket } from "@/features/nighthawk/lib/vector-board-table-utils";

(globalThis as unknown as { React: typeof React }).React = React;

function bucket(overrides: Partial<VectorBoardCalendarBucket> = {}): VectorBoardCalendarBucket {
  return {
    session_date: "2026-11-13",
    tone: "flat",
    net_premium_pct: 0,
    n: 3,
    winners: 1,
    closed: 2,
    ...overrides,
  };
}

function render(buckets: VectorBoardCalendarBucket[]) {
  return renderToStaticMarkup(
    React.createElement(VectorBoardCalendar, {
      buckets,
      selectedDate: null,
      onSelectDate: () => {},
    })
  );
}

// REGRESSION (round 547, 2026-11-14): `fmtSigned`'s prefix check used to be
// `v >= 0 ? "+" : ""`. `-0 >= 0` is `true` in JS, so a real `-0` `net_premium_pct` — produced by
// `vector-board-table-utils.ts`'s own `Math.sign(avg) * Math.round(Math.abs(avg))` for a losing
// session whose average premium rounds to magnitude 0 — rendered a fabricated "+0%" gain sign in
// the calendar cell and its tooltip, the exact bug class already fixed in VectorBoardScorecard.tsx
// (#7945), which reuses the identical upstream formula.
test("REGRESSION: fmtSigned renders a -0 net_premium_pct as plain '0%', never a fabricated '+0%'", () => {
  assert.equal(fmtSigned(-0), "0%");
  assert.equal(fmtSigned(0), "0%");
  assert.equal(fmtSigned(-3), "-3%");
  assert.equal(fmtSigned(3), "+3%");
});

test("REGRESSION: a -0 session bucket renders '0%' in the cell and tooltip, never '+0%'", () => {
  const html = render([bucket({ net_premium_pct: -0, n: 4 })]);
  assert.doesNotMatch(html, /\+0%/, "a -0 net_premium_pct rendered a fabricated '+0%' gain sign");
  assert.match(html, /(?<![+-])0%/, "a -0 net_premium_pct must still render as a plain 0%");
});

test("a real positive/negative net_premium_pct still renders its true sign", () => {
  const html = render([bucket({ net_premium_pct: 12, session_date: "2026-11-10" }), bucket({ net_premium_pct: -8, session_date: "2026-11-11" })]);
  assert.match(html, /\+12%/);
  assert.match(html, /-8%/);
});

test("an empty bucket list renders nothing", () => {
  assert.equal(render([]), "");
});
