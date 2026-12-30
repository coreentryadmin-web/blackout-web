import test from "node:test";
import assert from "node:assert/strict";
import { etMinutes, indexSymbol, toFiveMinute } from "./bars";

const bar = (iso: string, o: number, h: number, l: number, c: number) => ({ t: Date.parse(iso), o, h, l, c });

test("New York time is right in winter and summer", () => {
  assert.equal(etMinutes(Date.parse("2026-12-28T14:30:00Z")), 570);
  assert.equal(etMinutes(Date.parse("2026-07-28T13:30:00Z")), 570);
});

test("rolls minutes into 5-minute candles and drops premarket", () => {
  const out = toFiveMinute([
    bar("2026-12-28T14:29:00Z", 1, 99, 1, 1),
    bar("2026-12-28T14:30:00Z", 10, 12, 9, 11),
    bar("2026-12-28T14:34:00Z", 11, 15, 10, 14),
    bar("2026-12-28T14:35:00Z", 14, 14, 8, 9),
    bar("2026-12-28T21:00:00Z", 1, 99, 1, 1),
  ]);
  assert.equal(out.length, 2);
  assert.deepEqual([out[0].o, out[0].h, out[0].l, out[0].c], [10, 15, 9, 14]);
});

test("index options chart the index", () => {
  assert.equal(indexSymbol("SPXW"), "I:SPX");
  assert.equal(indexSymbol("SPY"), null);
});
