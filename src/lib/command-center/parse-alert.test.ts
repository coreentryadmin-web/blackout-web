import test from "node:test";
import assert from "node:assert/strict";
import { buildAlerts, parseTrades } from "./parse-alert";
import { ALERT_CHANNEL_IDS, COMMAND_CHANNELS, findCommandChannel } from "./channels";

test("reads a trader's own post, any case", () => {
  assert.deepEqual(parseTrades("Bto 10 spy 740c 12/28 @ 0.47"), [
    { action: "open", ticker: "SPY", strike: 740, side: "call", expiry: "12/28", qty: 10, price: 0.47, pct: null },
  ]);
  assert.equal(parseTrades("STC 2 QQQ 610.5P 0dte @ .85")[0]?.price, 0.85);
  assert.equal(parseTrades("BTO SPX 7000P")[0]?.expiry, null);
});

test("reads the bot's open, close and expired cards", () => {
  assert.equal(parseTrades("SPY 740C 12/28 — Opened 10 SPY 740C 12/28 @ $0.47")[0]?.action, "open");
  const closed = parseTrades("QQQ 668C 12/2 — Closed 10 QQQ 668C 12/2 @ $1.18 (Entry: $0.72) | Gain: +63.9%")[0];
  assert.equal(closed.action, "close");
  assert.equal(closed.pct, 63.9);
  const exp = parseTrades(
    "⏰ Auto-Expired Position — <@1>, this contract expired and was still open.\n\n**SPY 740C 12/28** | LONG | Qty 10 | Avg Entry $0.47\n\nAuto-closed at **$0.00**\nRealized P/L: **$-470.00**"
  )[0];
  assert.deepEqual([exp.action, exp.ticker, exp.qty, exp.price, exp.pct], ["expired", "SPY", 10, 0, -100]);
});

test("never guesses a trade from ordinary talk or reminders", () => {
  for (const s of [
    "Also GoPro might squeeze",
    "Target is 308-310",
    "watching spy 740c today",
    "🔔 End-of-Day Open Positions Reminder — you still have these open:\n\nGOOGL 295C 12/4 | LONG | Qty 3 | Avg Entry $2.65",
  ])
    assert.deepEqual(parseTrades(s), [], s);
});

test("a post and its bot confirmation become one alert, credited to the trader", () => {
  const c = "1577463088687612087";
  const out = buildAlerts([
    { id: "2", channel_id: c, author: "BlackOut Alert Bot", bot: true, content: "SPY 740C 12/28 — Opened 10 SPY 740C 12/28 @ $0.47", at: "2026-12-28T14:46:05Z" },
    { id: "1", channel_id: c, author: "Chief", bot: false, content: "Bto 10 spy 740c 12/28 @ 0.47", at: "2026-12-28T14:46:00Z" },
    { id: "3", channel_id: c, author: "Chief", bot: false, content: "Bto 5 spy 740c 12/28 @ 0.30", at: "2026-12-28T16:00:00Z" },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[1].author, "Chief");
  assert.equal(out[1].at, "2026-12-28T14:46:00Z");
});

test("only pinned channels are allowed, and private ones are not pinned", () => {
  assert.equal(new Set(COMMAND_CHANNELS.map((c) => c.id)).size, COMMAND_CHANNELS.length);
  // discord-logs, website-logs, ticket-logs, support-center-panel, challenge watchlist, trading floor
  for (const id of ["1505323453392097456", "1505313232842260560", "1504963342354092132", "1504717694711103499", "1548148120523640843", "1585311543359316018"]) {
    assert.equal(findCommandChannel(id), null);
    assert.ok(!ALERT_CHANNEL_IDS.includes(id));
  }
});
