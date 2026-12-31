import { test } from "node:test";
import assert from "node:assert/strict";
import { passReasons } from "./pass-reasons";

const of = (...codes: string[]) => passReasons(codes.map((code) => ({ code })));

test("several codes with one meaning are said once, and a missing price comes first", () => {
  assert.deepEqual(of("late_afternoon", "vix_elevated", "plan_quote_invalid", "no_market_bias"), [
    "It couldn't get a live price, so it wouldn't guess.",
    "The market was jumpy, so it wanted a stronger setup.",
    "It was too late in the day.",
  ]);
});

test("an unknown code still gets an answer, never the code itself", () => {
  assert.deepEqual(of("cortex_veto_new"), ["One of its safety checks said no."]);
  assert.equal(of().length, 1);
});
