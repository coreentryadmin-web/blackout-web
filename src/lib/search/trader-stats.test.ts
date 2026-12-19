import { test } from "node:test";
import assert from "node:assert/strict";
import { computeTraderStats, parsePost, type TraderMsg } from "./trader-stats";

test("parses contracts, percents and money", () => {
  const p = parsePost("CLOSED - NVDA 127C · ENTRY $3.90 → EXIT $6.20 +55.1% ✅");
  assert.deepEqual(p.contracts, [{ ticker: "NVDA", side: "C" }]);
  assert.deepEqual(p.pcts, [55.1]);
  assert.equal(p.win, true);
  assert.equal(parsePost("SPX 6050C 0DTE in 2.50").contracts[0].ticker, "SPX");
  assert.equal(parsePost("Bto 1 IWM 274P 10/23 0.40").contracts[0].side, "P");
  assert.deepEqual(parsePost("+ $4,497.47 for the week").money, [4497.47]);
  const l = parsePost("MU 790C stopped -22%");
  assert.equal(l.loss, true);
  assert.equal(l.win, false);
});

test("aggregates per trader and ranks by wins then posts", () => {
  const now = new Date("2026-12-19T18:00:00Z");
  const msgs: TraderMsg[] = [
    { author_id: "a", author_name: "Monkey", channel_name: "trade-monkey", content: "NVDA 127C +55% ✅", created_at: "2026-12-19T15:00:00Z" },
    { author_id: "a", author_name: "Monkey", channel_name: "trade-monkey", content: "AMD 440P +107%", created_at: "2026-12-18T15:00:00Z" },
    { author_id: "a", author_name: "Monkey", channel_name: "trade-monkey", content: "MU 790C stopped -22%", created_at: "2026-12-17T15:00:00Z" },
    { author_id: "b", author_name: "Talker", channel_name: "market-talk", content: "gm", created_at: "2026-12-19T15:00:00Z" },
    { author_id: "b", author_name: "Talker", channel_name: "market-talk", content: "gm", created_at: "2026-12-19T16:00:00Z" },
  ];
  const [first, second] = computeTraderStats(msgs, now);
  assert.equal(first.name, "Monkey");
  assert.equal(first.posts, 3);
  assert.equal(first.wins, 2);
  assert.equal(first.losses, 1);
  assert.equal(first.winPct, 67);
  assert.equal(first.best, "+107%");
  assert.equal(first.postsToday, 1);
  assert.equal(first.topChannel, "trade-monkey");
  assert.deepEqual(first.tickers.sort(), ["AMD", "MU", "NVDA"]);
  assert.equal(first.spark.length, 10);
  assert.equal(first.spark[9], 1);
  assert.equal(second.name, "Talker");
  assert.equal(second.winPct, null);
});
