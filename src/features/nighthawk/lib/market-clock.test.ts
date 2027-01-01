import { test } from "node:test";
import assert from "node:assert/strict";
import { marketClock } from "./market-clock";

const at = (iso: string) => {
  const c = marketClock(new Date(iso));
  return [c.inSession, c.label, c.left];
};

test("a holiday on a weekday is not a session", () => {
  // New Year's Day, Friday, 11:00 in New York. The next bell is Monday 9:30.
  assert.deepEqual(at("2027-01-01T16:00:00Z"), [false, "Opens in", "2d 22h"]);
});

test("counts to the close, to the same-day open and across the clock change", () => {
  assert.deepEqual(at("2026-12-31T20:51:00Z"), [true, "To close", "9m"]);
  assert.deepEqual(at("2027-01-04T13:30:00Z"), [false, "Opens in", "1h 00m"]);
  // Friday 17:00 EST to Monday 9:30 EDT is an hour shorter than the wall clock suggests.
  assert.deepEqual(at("2027-03-12T22:00:00Z"), [false, "Opens in", "2d 15h"]);
});

test("the day after Thanksgiving closes at 1", () => {
  assert.deepEqual(at("2026-11-27T17:30:00Z"), [true, "To close", "30m"]);
  assert.equal(at("2026-11-27T18:30:00Z")[0], false);
});
