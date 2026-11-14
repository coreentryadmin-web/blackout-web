import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DailyPnlBucket } from "@/features/nighthawk/lib/analytics-panel";

(globalThis as unknown as { React: typeof React }).React = React;

const loadComponent = () => import("./PlayHistoryCalendar");

function bucket(overrides: Partial<DailyPnlBucket> = {}): DailyPnlBucket {
  return {
    session_date: "2026-11-13",
    net_pnl_pct: 5,
    graded: 2,
    n: 2,
    tone: "up",
    ...overrides,
  };
}

async function render(buckets: DailyPnlBucket[]) {
  const { PlayHistoryCalendar } = await loadComponent();
  return renderToStaticMarkup(
    React.createElement(PlayHistoryCalendar, { buckets, selectedDate: null, onSelectDate: () => {} }),
  );
}

// BUG FIX (round 544): `dailyPnlByDate`'s `net_pnl_pct` (analytics-panel.ts) can be the numeric
// value `-0` for a genuinely negative day whose net rounds to exactly 0 at 1dp (e.g. a day that
// nets -0.03%, or -0.05% exactly before this round's sign-safety fix). The old
// `v >= 0 ? "+" : ""` check is TRUE for `-0`, so the heat-strip tile rendered the spurious,
// bullish-reading "+0%" (and the matching title text) for a day that was actually a net loss —
// flatly contradicting the SAME tile's own tone (already correctly `net < 0 ? "down" : ...`).
test("calendar tile never shows a spurious '+' on a net_pnl_pct of -0 (self-contradictory signed zero)", async () => {
  const html = await render([bucket({ session_date: "2026-11-13", net_pnl_pct: -0, tone: "flat" })]);
  assert.match(html, /<span class="nh-history-cal-net tabular-nums">0%<\/span>/);
  assert.doesNotMatch(html, /nh-history-cal-net tabular-nums">\+0%/);
  assert.doesNotMatch(html, /net \+0%/, "the tile's own title text must not assert a '+' either");
});

test("calendar tile still shows a real positive net with its '+' prefix", async () => {
  const html = await render([bucket({ net_pnl_pct: 12, tone: "up" })]);
  assert.match(html, /<span class="nh-history-cal-net tabular-nums">\+12%<\/span>/);
});

test("calendar tile still shows a real negative net with its '-' sign", async () => {
  const html = await render([bucket({ net_pnl_pct: -8, tone: "down" })]);
  assert.match(html, /<span class="nh-history-cal-net tabular-nums">-8%<\/span>/);
});
