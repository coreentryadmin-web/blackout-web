import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";

import { SwingAnalyticsPanel, avgChainTone } from "./SwingAnalyticsPanel";
import type { SwingRecordSummary } from "@/lib/swing/record";

(globalThis as unknown as { React: typeof React }).React = React;

function summary(overrides: Partial<SwingRecordSummary> = {}): SwingRecordSummary {
  return {
    methodology: "v1",
    window: { since: "2026-09-01", through: "2026-11-14", days: 30 },
    chains: 40,
    resolved_chains: 35,
    wins: 20,
    losses: 15,
    breakevens: 0,
    opens: 5,
    nativeOpens: 5,
    bangerOpens: 0,
    win_rate_pct: 57.1,
    avg_compounded_return_pct: 5,
    low_n: false,
    ...overrides,
  } as SwingRecordSummary;
}

function renderPanel(s: SwingRecordSummary): string {
  return renderToStaticMarkup(
    React.createElement(
      SWRConfig,
      { value: { fallback: { "/api/market/swing/record?days=30": { available: true, summary: s } } } },
      React.createElement(SwingAnalyticsPanel),
    ),
  );
}

// BUG FIX (round 544): `buildSwingRecordSummary`'s `roundSignSafe(avg, 1)` returns the numeric
// value `-0` whenever a genuinely NEGATIVE cross-chain average's magnitude rounds to exactly 0
// at 1dp (e.g. avg = -0.02). The panel's collapsed summary line used `v >= 0 ? "+" : ""`, which
// is TRUE for `-0`, rendering "+0% avg chain" for a losing-lane average.
test("collapsed summary never shows a spurious '+' on an avg_compounded_return_pct of -0", () => {
  const html = renderPanel(summary({ avg_compounded_return_pct: -0 }));
  assert.match(html, /0% avg chain/);
  assert.doesNotMatch(html, /\+0% avg chain/);
  assert.doesNotMatch(html, /-0% avg chain/);
});

test("collapsed summary still shows a real negative avg chain with its '-' sign", () => {
  const html = renderPanel(summary({ avg_compounded_return_pct: -6.2 }));
  assert.match(html, /-6\.2% avg chain/);
});

test("collapsed summary still shows a real positive avg chain with its '+' prefix", () => {
  const html = renderPanel(summary({ avg_compounded_return_pct: 4.1 }));
  assert.match(html, /\+4\.1% avg chain/);
});

// avgChainTone is the pure, exported tone helper behind the "Avg chain" tile's text color —
// extracted specifically so this case is testable without a client-mounted, effect-running
// render (the expanded body only reaches first paint after a useEffect SwingAnalyticsPanel
// itself never runs under node:test's synchronous renderToStaticMarkup).
test("avgChainTone never colors a -0 (negative-origin) average emerald/green", () => {
  assert.equal(avgChainTone(-0), "text-sky-100", "a -0 average must read neutral, not bullish-green");
  assert.notEqual(avgChainTone(-0), "text-emerald-300");
});

test("avgChainTone still colors a real negative average rose and a real positive one emerald", () => {
  assert.equal(avgChainTone(-3.2), "text-rose-300");
  assert.equal(avgChainTone(3.2), "text-emerald-300");
  assert.equal(avgChainTone(null), "text-sky-100");
});
