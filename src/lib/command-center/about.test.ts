import test from "node:test";
import assert from "node:assert/strict";
import { aboutTrade, mentions } from "./about";
import type { CommandMessage } from "./messages";
import type { Trade } from "./trades";

test("tickers that are also words need a $ or capitals", () => {
  assert.equal(mentions("spx looks heavy", "SPX"), true);
  assert.equal(mentions("that will be fine", "BE"), false);
  assert.equal(mentions("BE is running", "BE"), true);
  assert.equal(mentions("$be is running", "BE"), true);
  assert.equal(mentions("SPXW and QQQM", "SPX"), false);
  assert.equal(mentions("https://x.com/SPX", "SPX"), false);
});

test("a trade's chat has its own posts and every channel's mentions since it opened", () => {
  const trade = { id: "1", channel_id: "vip", ticker: "QQQ", strike: 672, side: "call", openedAt: "2026-12-30T18:00:00Z" } as Trade;
  const m = (id: string, at: string, text: string, trades: unknown[] = []) => ({ id, author: "a", text, trades, images: [], files: 0, at: `2026-12-30T${at}:00Z` }) as CommandMessage;
  const ev = { ticker: "QQQ", strike: 672, side: "call" };
  const got = aboutTrade(trade, {
    vip: [m("1", "17:58", "", [ev]), m("2", "18:20", "", [{ ...ev, strike: 680 }])],
    talk: [m("3", "17:50", "qqq early"), m("4", "18:10", "qqq holding"), m("5", "18:11", "gm")],
  });
  assert.deepEqual(got.map((x) => [x.id, x.channelId]), [["1", "vip"], ["4", "talk"]]);
});
