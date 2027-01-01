import assert from "node:assert/strict";
import { test } from "node:test";
import { moveFromCloses, moveFromOptions, NIGHT, optionChange, plainWhy, reachChance, spread } from "./tomorrow-build";

test("the day's spread starts at zero, has opened by the bell and ends at one", () => {
  assert.equal(spread(0), 0);
  assert.ok(Math.abs(spread(NIGHT) - 0.5) < 1e-9);
  assert.equal(spread(1), 1);
  assert.ok(spread(0.5) > spread(0.3));
});

test("a 32% volatility is about a 2% day, and far strikes don't count", () => {
  const got = moveFromOptions([{ strike: 100, iv: 0.32 }, { strike: 101, iv: 0.31 }, { strike: 99, iv: 0.33 }, { strike: 150, iv: 2 }], 100);
  assert.ok(got != null && Math.abs(got - 2.02) < 0.02, String(got));
  assert.equal(moveFromOptions([{ strike: 150, iv: 0.3 }, { strike: 160, iv: 0.3 }], 100), null);
});

test("with no options, recent closes give the move; too few give nothing", () => {
  const closes = Array.from({ length: 21 }, (_, i) => (i % 2 ? 101 : 100));
  assert.ok(Math.abs(moveFromCloses(closes)! - 1) < 0.02);
  assert.equal(moveFromCloses([100, 101]), null);
});

test("a call gains when the stock rises and loses when it falls, a put the other way", () => {
  const call = { side: "call" as const, strike: 270, paid: 4.37, days: 5 };
  assert.ok(Math.abs(optionChange(call, 270.05, 277)! - 92) <= 3);
  assert.ok(optionChange(call, 270.05, 262.58)! < -60);
  const put = { side: "put" as const, strike: 730, paid: 3.39, days: 3 };
  assert.ok(optionChange(put, 730, 715)! > 100);
  assert.ok(optionChange(put, 730, 740)! < -50);
  // Less than the option is worth if used today: no volatility explains it.
  assert.equal(optionChange({ ...call, strike: 250, paid: 4 }, 270, 277), null);
});

test("a target one normal day away is reached about a third of the time, one three and a half days away almost never", () => {
  assert.equal(Math.round(reachChance(100, 102.02, 2)!), 32);
  assert.ok(reachChance(390.9, 430.5, 2.9)! < 0.2);
  assert.equal(reachChance(100, 101, 0), null);
});

test("the edition's shorthand reads as a sentence", () => {
  assert.equal(
    plainWhy("AMZN showing bullish MA stack in bullish trend. R:R 0.5:1 (acceptable). 3-day bullish flow streak with bullish flow conviction. Dealer positioning bullish."),
    "Big buyers have been bullish 3 days in a row, the price is above its key averages and market makers are positioned bullish."
  );
  assert.equal(plainWhy("Earnings drift continues. More here."), "Earnings drift continues.");
});
