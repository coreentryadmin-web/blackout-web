import { test } from "node:test";
import assert from "node:assert/strict";
import { detectTickers, isMarketQuestion } from "./live-tickers";

test("finds $tags, uppercase tickers and well-known lowercase ones", () => {
  assert.deepEqual(detectTickers("what's the flow on $nvda and TSLA today"), ["NVDA", "TSLA"]);
  assert.deepEqual(detectTickers("where are spx gamma levels"), ["SPX"]);
  assert.deepEqual(detectTickers("Who is the top trader this week?"), []);
});

test("ignores trading jargon and all-caps questions", () => {
  assert.deepEqual(detectTickers("is the 0DTE GEX flip near ATM? ET open"), []);
  assert.deepEqual(detectTickers("WHO IS THE BEST TRADER ON SPY"), ["SPY"]);
  assert.deepEqual(detectTickers("I like the app and my coin"), []);
});

test("caps at three tickers", () => {
  assert.equal(detectTickers("AAPL MSFT NVDA AMZN").length, 3);
});

test("market questions", () => {
  assert.equal(isMarketQuestion("what's the market doing right now"), true);
  assert.equal(isMarketQuestion("How does Thermal work?"), false);
});
