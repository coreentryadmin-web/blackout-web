import { test } from "node:test";
import assert from "node:assert/strict";
import { buildScan, bullShare } from "./scan-build";

const open = Date.parse("2026-12-31T14:30:00Z");
const row = (o: object) => ({ ticker: "MU", premium: 100, option_type: "CALL", strike: 300, expiry: "2027-01-15", direction: "bullish", alerted_at: "2026-12-31T14:31:00Z", ask_pct: 90, ...o });

test("direction follows who was the buyer, and a mid trade takes no side", () => {
  const got = buildScan(
    [row({}), row({ option_type: "PUT", ask_pct: 5, premium: 50 }), row({ ask_pct: 5, premium: 30 }), row({ ask_pct: 50, premium: 1000 }), row({ ask_pct: undefined, premium: 7 })],
    open,
    {},
    {}
  );
  // Calls bought and puts sold are bullish; calls sold are bearish.
  assert.deepEqual([got.names[0].bull, got.names[0].bear, got.names[0].usd], [150, 30, 1187]);
  // 180 of 1187 has a side: just enough to say which way it leans.
  assert.equal(bullShare(got.names[0]), 83);
  assert.equal(bullShare({ usd: 100, bull: 10, bear: 0 }), null);
});

test("index roots are one name, funds are marked, times is against a normal day", () => {
  const got = buildScan(
    [row({ ticker: "SPXW", premium: 400 }), row({ ticker: "SPX", premium: 300 }), row({ premium: 300_000 }), row({ ticker: "ZZZ", premium: 200_000 })],
    open,
    { MU: 150_000, ZZZ: 1_000 },
    { MU: { price: 301, change_pct: 2 } }
  );
  const by = Object.fromEntries(got.names.map((n) => [n.ticker, n]));
  assert.deepEqual(got.names.map((n) => n.ticker), ["MU", "ZZZ", "SPX"]);
  assert.equal(by.SPX.usd, 700);
  assert.equal(by.SPX.fund, true);
  assert.deepEqual([by.MU.times, by.MU.price, by.MU.change_pct], [2, 301, 2]);
  // A name that barely trades can't claim 200 times normal.
  assert.equal(by.ZZZ.times, 2);
  assert.equal(by.SPX.times, null);
});

test("the top trade adds up hits on one contract, and money lands in its slot", () => {
  const got = buildScan([row({}), row({ premium: 90 }), row({ strike: 310, premium: 150 }), row({ premium: 40, alerted_at: "2026-12-31T20:59:00Z", ask_pct: 1 })], open, {}, {});
  assert.deepEqual([got.names[0].top.contract, got.names[0].top.usd], ["300C", 190]);
  assert.equal(got.names[0].pulse[0], 340);
  assert.equal(got.names[0].pulse[25], -40);
});
