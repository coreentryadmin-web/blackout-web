import assert from "node:assert/strict";
import test from "node:test";
import * as React from "react";
import { XAxis } from "recharts";
import type { PnlCurvePoint } from "@/features/nighthawk/lib/analytics-panel";

(globalThis as unknown as { React: typeof React }).React = React;

const loadComponent = () => import("./NighthawkSessionPnlChart");

function point(overrides: Partial<PnlCurvePoint> = {}): PnlCurvePoint {
  return {
    seq: 1,
    ticker: "QQQ",
    pnl_pct: 1,
    cumulative_pct: 1,
    ...overrides,
  };
}

/**
 * Walk a React element tree (as returned directly by calling a function component — no DOM,
 * no ResponsiveContainer measurement needed) looking for the first element of the given type.
 * `children` can be a single element, an array, or absent, so all three are normalized.
 */
function findElement(node: unknown, type: unknown): React.ReactElement | null {
  if (node == null || typeof node !== "object") return null;
  const el = node as React.ReactElement<{ children?: unknown }>;
  if (el.type === type) return el;
  const children = el.props?.children;
  if (children == null) return null;
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    const found = findElement(child, type);
    if (found) return found;
  }
  return null;
}

// BUG FIX (round 607, tablet-width live-UI sweep): recharts' default category/point-scale
// XAxis spaces N ticks evenly from x=0 to x=innerWidth, including the two endpoints, and each
// tick's <text> renders text-anchor="middle" centered exactly on that x — so the first and
// last tick labels are each centered AT the chart's own edge, guaranteeing half their width
// falls outside the plotted area and gets clipped by the outer <svg>'s own overflow:hidden.
// Confirmed live on prod at both 1024px and 1440px: a real 5-point session curve rendered
// "Q NVDA META SPY TSL" instead of "QQQ NVDA META SPY TSLA". `padding` on the XAxis reserves
// blank space at both ends before the point scale lays ticks out, pushing the first/last tick
// inward so their full labels fit. This test calls the component as a plain function (it uses
// no hooks) and walks the returned element tree directly — no DOM/ResponsiveContainer
// measurement needed — so a future edit that drops `padding` (or zeroes it out) fails loudly
// instead of silently reintroducing the clip.
test("NighthawkSessionPnlChart's XAxis reserves left/right padding so edge tick labels are not clipped", async () => {
  const { NighthawkSessionPnlChart } = await loadComponent();
  const points = [
    point({ ticker: "QQQ", cumulative_pct: 1 }),
    point({ ticker: "NVDA", cumulative_pct: 2 }),
    point({ ticker: "META", cumulative_pct: 3 }),
    point({ ticker: "SPY", cumulative_pct: 4 }),
    point({ ticker: "TSLA", cumulative_pct: 5 }),
  ];
  // Call directly — it is a plain function component with no hooks, so this returns the
  // element tree synchronously without needing a renderer or a measured container.
  const tree = (NighthawkSessionPnlChart as unknown as (p: { points: PnlCurvePoint[] }) => React.ReactElement)({
    points,
  });
  const xAxis = findElement(tree, XAxis);
  assert.ok(xAxis, "expected to find an XAxis element in the chart's render tree");
  const padding = xAxis!.props.padding as { left?: number; right?: number } | undefined;
  assert.ok(padding, "XAxis must set padding so edge tick labels are not centered on the plot's own edge");
  assert.ok(
    typeof padding.left === "number" && padding.left > 0,
    `expected a positive left padding, got ${JSON.stringify(padding)}`,
  );
  assert.ok(
    typeof padding.right === "number" && padding.right > 0,
    `expected a positive right padding, got ${JSON.stringify(padding)}`,
  );
});
