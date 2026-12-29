import { test } from "node:test";
import assert from "node:assert/strict";
import { focusSymbol, nighthawkFocusTickers } from "./constants";

test("default focus is Mag 7 + SPY + QQQ + SPX", () => {
  const f = nighthawkFocusTickers({})!;
  for (const t of ["AAPL", "MSFT", "GOOGL", "AMZN", "NVDA", "META", "TSLA", "SPY", "QQQ", "SPX"]) assert.ok(f.has(t), t);
  assert.ok(!f.has("AMD"));
  assert.ok(!f.has("MU"));
});

test("env override and full-market escape hatch", () => {
  assert.equal(nighthawkFocusTickers({ NIGHTHAWK_FOCUS_TICKERS: "all" }), null);
  const f = nighthawkFocusTickers({ NIGHTHAWK_FOCUS_TICKERS: "tsla, spxw ,nvda" })!;
  assert.deepEqual([...f].sort(), ["NVDA", "SPX", "TSLA"]);
});

test("SPXW folds into SPX", () => {
  assert.equal(focusSymbol("spxw"), "SPX");
  assert.equal(focusSymbol("AAPL"), "AAPL");
});
