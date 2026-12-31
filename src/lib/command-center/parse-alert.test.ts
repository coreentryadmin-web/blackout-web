import test from "node:test";
import assert from "node:assert/strict";
import { isBotNoise, parsePost, resolveExpiry, type Post } from "./parse-alert";
import { buildTrades } from "./trades";
import { COMMAND_CHANNELS, TRADERS, findCommandChannel, type CommandChannel } from "./channels";

const ch = (name: string): CommandChannel => COMMAND_CHANNELS.find((c) => c.name === name)!;
let seq = 0;
const post = (at: string, content: string, author = "Trader", edited_at: string | null = null): Post => ({ id: String(++seq), channel_id: "c", author, content, at, edited_at });
const BOT = "BlackOut Alert Bot";
const NOW = Date.parse("2026-12-30T19:00:00Z");

test("expiry dates in every style, with the year worked out from the post", () => {
  const at = "2026-12-30T14:32:00Z";
  assert.equal(resolveExpiry("12/31", at), "2026-12-31");
  assert.equal(resolveExpiry("1/15", at), "2027-01-15");
  assert.equal(resolveExpiry("Dec 31", at), "2026-12-31");
  assert.equal(resolveExpiry("0DTE", "2026-12-30T01:00:00Z"), "2026-12-29");
  assert.equal(resolveExpiry("13/40", at), null);
});

test("typed trades and the alert bot's echo are one trade", () => {
  const [t, ...rest] = buildTrades(
    [
      post("2026-12-28T14:46:00Z", "Bto 10 spy 740c 12/28 @ 0.47", "Chief"),
      post("2026-12-28T14:46:04Z", "SPY 740C 12/28 — Opened 10 SPY 740C 12/28 @ $0.47", BOT),
      post("2026-12-28T21:00:00Z", "⏰ Auto-Expired Position — <@1>, this contract expired and was still open.\n\n**SPY 740C 12/28** | LONG | Qty 10 | Avg Entry $0.47\n\nAuto-closed at **$0.00**", BOT),
    ],
    ch("chief-alerts"),
    NOW
  );
  assert.equal(rest.length, 0);
  assert.deepEqual([t.status, t.pct, t.qty, t.entry, t.trader], ["closed", -100, 10, 0.47, "Chief"]);
});

test("scaling in and out gives one blended result", () => {
  const b = (at: string, s: string) => post(`2026-12-23T20:${at}:00Z`, `NDX 27810C 12/23 — ${s}`, BOT);
  const [t, ...rest] = buildTrades(
    [
      b("28", "Opened 4 NDX 27810C 12/23 @ $10"),
      b("45", "Opened 4 NDX 27810C 12/23 @ $7"),
      b("50", "Opened 4 NDX 27810C 12/23 @ $7"),
      b("51", "Partially Closed 1 NDX 27810C 12/23 @ $14 (Entry: $10.00) | Gain: +40.0%"),
      b("52", "Partially Closed 4 NDX 27810C 12/23 @ $16 (Entry: $9.25) | Gain: +73.0%"),
      b("53", "Partially Closed 4 NDX 27810C 12/23 @ $23 (Entry: $7.00) | Gain: +228.6%"),
      b("54", "Closed 3 NDX 27810C 12/23 @ $26 (Entry: $7.00) | Gain: +271.4%"),
    ],
    ch("alex-ndx-spx-sniper"),
    NOW
  );
  assert.equal(rest.length, 0);
  assert.deepEqual([t.status, t.entry, t.qty, t.steps.length, t.pct], ["closed", 8, 12, 7, 158.3]);
});

test("Trade Monkey: open as posted, finished once the same message is edited", () => {
  const c = ch("trade-monkey");
  const [open] = buildTrades([post("2026-12-30T16:27:00Z", "🟢 ENTRY · QQQ 673C 2026-12-31 — `ENTRY` $2.50 · 5x\n`SIZE` 5x\nRemaining: 5\nRealized gross P/L: $0.00 (+0.0%)", "Trade monkey")], c, NOW);
  assert.deepEqual([open.status, open.entry, open.qty, open.expiry], ["open", 2.5, 5, "2026-12-31"]);
  const [done, ...rest] = buildTrades([post("2026-12-30T13:02:00Z", "🟢 CLOSED · MU 700P 2026-12-30 — `ENTRY` $1.15 · 5x\n`EXIT` $3.30\nP/L: +187.0%\nhold: 2h 36m\nGross realized: $1075.00", "Trade monkey", "2026-12-30T15:38:00Z")], c, NOW);
  assert.equal(rest.length, 0);
  assert.deepEqual([done.status, done.pct, done.updatedAt, done.steps[1].price], ["closed", 187, "2026-12-30T15:38:00Z", 3.3]);
});

test("Trade Monkey: a post rewritten to OPEN with the parts sold so far, then closed", () => {
  const c = ch("trade-monkey");
  const now = Date.parse("2026-12-31T15:30:00Z");
  const p = (text: string) => buildTrades([post("2026-12-31T14:23:00Z", text, "Trade monkey", "2026-12-31T14:45:00Z")], c, now);
  const sold = "`SIZE` 3x\n`TRIM1` $6.00 +135.3% · 1x\n`TRIM2` $6.20 +143.1% · 1x\n";
  const [t, ...rest] = p(`🟢 OPEN · SPX 7230P 2026-12-31 — \`ENTRY\` $2.55 · 3x\n${sold}Remaining: 1\nRealized gross P/L: $710.00 (+92.8%)`);
  assert.equal(rest.length, 0);
  assert.deepEqual([t.status, t.entry, t.qty, t.openedAt], ["open", 2.55, 3, "2026-12-31T14:23:00Z"]);
  assert.deepEqual(t.steps.map((s) => [s.kind, s.price, s.qty, s.pct]), [["open", 2.55, 3, null], ["trim", 6, 1, 135.3], ["trim", 6.2, 1, 143.1]]);
  const [done] = p(`🟢 CLOSED · SPX 7230P 2026-12-31 — \`ENTRY\` $2.55 · 3x\n${sold}\`EXIT\` $2.55\nP/L: +92.8%`);
  assert.deepEqual([done.status, done.pct, done.steps.at(-1)!.qty], ["closed", 92.8, 1]);
});

test("Swift: buy with fields, averaging down, trims, final result", () => {
  const c = ch("swiftx");
  const [buy] = buildTrades([post("2026-12-30T18:40:00Z", "<@&1>\n🟢 BUY — QQQ 672C · Dec 31 — Entered **QQQ Dec31 '26 672 Call**\n[Open Live Dashboard →](https://x.co)\nEntry: `$2.025`\nContracts: `10`\nCost: `$2,025`\nTrim Targets: ```25% $2.531```\nWhy: 4H up, 1H and D mixed; 10m left the cloud down · Trend", "Swift Alerts")], c, NOW);
  assert.deepEqual([buy.status, buy.entry, buy.qty, buy.expiry], ["open", 2.025, 10, "2026-12-31"]);
  assert.match(buy.note ?? "", /^4H up/);
  assert.deepEqual(buy.targets, [2.531]);
  const p = (m: string, s: string) => post(`2026-12-29T${m}:00Z`, s, "Swift Alerts");
  const [t, ...rest] = buildTrades(
    [
      p("20:46", "🟢 BUY — SPX 7395C · 0DTE — Entered SPX\nEntry: $1.875\nContracts: 20"),
      p("20:47", "🚀 +10% — SPX 7395C · 0DTE — $1.875 → $2.125 · +13.3% (+$25.00/contract)"),
      p("20:48", "✂️ TRIM +25% — SPX 7395C · 0DTE — Sold 4 of 20 @ $2.344 · 16 still running."),
      p("20:54", "➕ AVERAGING DOWN — SPX 7395C · 0DTE — Averaging down on SPX\nAdded 12 @ $0.975\nAverage $1.875 → $1.425 · 12 → 24 contracts"),
      p("21:15", "⏰ EXPIRED · WIN — SPX 7395C · 0DTE — Peaked at $3.50 from $1.425 · +86.7%"),
    ],
    c,
    NOW
  );
  assert.equal(rest.length, 0);
  // +86.7% is the peak against the first entry. Nobody posted the final price.
  assert.deepEqual([t.status, t.entry, t.pct, t.outcome, t.steps.at(-1)!.peak], ["closed", 1.425, null, "win", 3.5]);
  assert.deepEqual(t.steps.map((s) => s.kind), ["open", "update", "trim", "add", "expired"]);
  const lost = buildTrades([p("16:00", "🟢 BUY — SPY 737C · 0DTE — Entered SPY\nEntry: $0.515"), p("21:15", "⏰ EXPIRED · LOSS — SPY 737C · 0DTE — Peaked at $0.63 from $0.365 · +22.3%")], c, NOW)[0];
  assert.deepEqual([lost.status, lost.pct, lost.outcome], ["closed", null, "loss"]);
});

test("Swift: a full sale uses what was realized, not the peak printed after it", () => {
  const c = ch("swiftx");
  const p = (m: string, s: string) => post(`2026-12-29T${m}:00Z`, s, "Swift Alerts");
  const [t] = buildTrades(
    [
      p("15:00", "🟢 BUY — SPX 7450C · 0DTE — Entered SPX\nEntry: $1.025"),
      p("16:00", "➕ AVERAGING DOWN — SPX 7450C · 0DTE — Averaging down on SPX\nAdded 12 @ $0.425\nAverage $1.025 → $0.725 · 12 → 24 contracts"),
      p("18:23", "🛑 SOLD ALL -79% — SPX 7450C · 0DTE — Fully out of SPX Dec29 '26 7450 Call.\nEntry → avg exit: $0.725 → $0.15\nRealized: -79.31%\nPeak: +0.0% ($0.425)"),
    ],
    c,
    NOW
  );
  assert.deepEqual([t.status, t.pct, t.steps.at(-1)!.price], ["closed", -79.31, 0.15]);
  // Without the realized line, the two prices decide.
  const [m] = buildTrades([p("15:00", "🟢 BUY — MSFT 460C · 0DTE — Entered\nEntry: $0.745"), p("18:00", "✅ SOLD ALL +43% — MSFT 460C · 0DTE — Fully out\nEntry → avg exit: $0.745 → $1.066\nPeak: +148.3% ($1.85)")], c, NOW);
  assert.equal(m.pct, 43.1);
  const [trim] = buildTrades([p("15:00", "🟢 BUY — SPX 7395C · 0DTE — Entered\nEntry: $1.875\nContracts: 20"), p("16:00", "✂️ TRIM +50% — SPX 7395C · 0DTE — Sold 8 of 20 · avg $2.578 · 12 still running\n4 × $2.344 +25%\n4 × $2.813 +50%")], c, Date.parse("2026-12-29T17:00:00Z"));
  assert.deepEqual([trim.status, trim.steps[1].qty, trim.steps[1].price, trim.steps[1].pct], ["open", 8, 2.578, 37.5]);
});

test("an alert without any price is dropped from the open list after a day", () => {
  const p = [post("2026-12-01T15:00:00Z", "🟢 BUY — SPY 1000C · Jan 19 — Entered", "Swift Alerts")];
  assert.equal(buildTrades(p, ch("swiftx"), Date.parse("2026-12-01T16:00:00Z"))[0].status, "open");
  assert.equal(buildTrades(p, ch("swiftx"), NOW)[0].status, "silent");
});

test("spy.exe: a bare entry counts in his channel only, and bare prices track it", () => {
  const posts = [post("2026-12-09T14:53:00Z", "SPX 7100P@ 1.10\n\n@here"), post("2026-12-09T15:31:00Z", "1.55 @here")];
  const [t] = buildTrades(posts, ch("spy-exe"), NOW);
  assert.deepEqual([t.entry, t.steps[1].pct, t.status], [1.1, 40.9, "silent"]);
  assert.deepEqual(buildTrades(posts, ch("jworx-setups"), NOW), []);
});

test("ordinary talk, reminders and wheel sales are never read as buys", () => {
  for (const s of ["Also GoPro might squeeze", "watching spy 740c today", "$mu 700 tom", "Sold 20 SOFI 11.50 puts exp. 12/8 and collected $1000.00", "!current"])
    for (const c of TRADERS) assert.deepEqual(parsePost(post("2026-12-28T15:00:00Z", s), c), [], `${c.name}: ${s}`);
  const reminder = post("2026-12-28T15:00:00Z", "🔔 End-of-Day Open Positions Reminder — you still have these open:\n\n**GOOGL 295C 12/4** | LONG | Qty 3 | Avg Entry $2.65", BOT);
  assert.equal(isBotNoise(reminder), true);
  assert.deepEqual(parsePost(reminder, ch("chief-alerts")), []);
});

test("a trade nobody closed stops counting as open once the contract is gone", () => {
  const [t] = buildTrades([post("2026-12-29T14:53:00Z", "🟢 ENTRY · SPX 7440C 2026-12-29 — ENTRY $1.40 · 3x", "Trade monkey")], ch("trade-monkey"), NOW);
  assert.deepEqual([t.status, t.pct], ["silent", null]);
});

test("selling part leaves it open; a repeated sale is ignored", () => {
  const p = (m: string, s: string) => post(`2026-12-30T15:${m}:00Z`, s);
  const c = ch("jworx-setups");
  assert.equal(buildTrades([p("00", "BTO 5 AMD 500C 12/31 @ 3"), p("05", "STC 2 AMD 500C 12/31 @ 4")], c, NOW)[0].status, "open");
  const again = buildTrades([p("00", "BTO 5 AMD 500C 12/31 @ 3"), p("05", "STC 5 AMD 500C 12/31 @ 4"), p("06", "STC 5 AMD 500C 12/31 @ 4")], c, NOW);
  assert.deepEqual([again.length, again[0].pct], [1, 33.3]);
});

test("only pinned channels are allowed, and private ones are not pinned", () => {
  assert.equal(new Set(COMMAND_CHANNELS.map((c) => c.id)).size, COMMAND_CHANNELS.length);
  // discord-logs, website-logs, ticket-logs, support-center-panel, challenge watchlist, trading floor
  for (const id of ["1505323453392097456", "1505313232842260560", "1504963342354092132", "1504717694711103499", "1548148120523640843", "1585311543359316018"])
    assert.equal(findCommandChannel(id), null);
});
