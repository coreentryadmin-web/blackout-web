import test from "node:test";
import assert from "node:assert/strict";
import { COMMAND_CHANNELS } from "./channels";
import { plainText, quoteFor, toMessages, type StoredPost } from "./messages";

const ch = (n: string) => COMMAND_CHANNELS.find((c) => c.name === n)!;
let i = 0;
const p = (author: string, content: string, at: string, attachments: StoredPost["attachments"] = []): StoredPost => ({ id: String(++i), channel_id: "c", author, content, at, edited_at: null, attachments });

test("Discord markup becomes readable text and keeps line breaks and links", () => {
  assert.equal(plainText("<@&9> **Hi** <:gm:12>\n\n\n\n[Dash](https://a.co/x) $mu 700 tom\\. @everyone"), "Hi :gm:\n\nDash https://a.co/x $mu 700 tom.");
});

test("the alert bot's repeat is folded into the trader's own post", () => {
  const m = toMessages(
    [
      p("Chief", "Bto 10 spy 740c 12/28 @ 0.47\nsize small", "2026-12-28T14:46:00Z"),
      p("BlackOut Alert Bot", "SPY 740C 12/28 — Opened 10 SPY 740C 12/28 @ $0.47", "2026-12-28T14:46:04Z"),
      p("BlackOut Alert Bot", "🔔 End-of-Day Open Positions Reminder — you still have these open:", "2026-12-28T21:15:00Z"),
    ],
    ch("chief-alerts")
  );
  assert.equal(m.length, 1);
  assert.deepEqual([m[0].author, m[0].text, m[0].trades[0].qty], ["Chief", "size small", 10]);
});

test("bot cards show their note, images are kept, chat is untouched", () => {
  const [a] = toMessages([p("Swift Alerts", "🟢 BUY — QQQ 672C · Dec 31 — Entered\nEntry: $2.025\nContracts: 10\nWhy: 4H up", "2026-12-30T18:40:00Z")], ch("swiftx"));
  assert.deepEqual([a.text, a.trades.length], ["4H up", 1]);
  const [b] = toMessages([p("Kitty", "", "2026-12-19T14:20:00Z", [{ url: "https://cdn.discordapp.com/a.png", name: "a.png" }, { url: "https://x/y.pdf", name: "y.pdf" }])], ch("kitty"));
  assert.deepEqual([b.images.length, b.files], [1, 1]);
  const [c] = toMessages([p("Mara", "BTO 1 SPY 700C @ 1", "2026-12-19T14:20:00Z")], ch("market-talk"));
  assert.deepEqual([c.trades.length, c.text], [0, "BTO 1 SPY 700C @ 1"]);
});

test("replies and reactions: Discord's own, and quotes written on the site", () => {
  const own = p("Kit", "yes", "2026-12-30T15:00:00Z");
  const site = p("Chief", `${quoteFor("Kit", "Are you\nholding?")}Until the close`, "2026-12-30T15:01:00Z");
  const extras = new Map([[own.id, { reactions: [{ name: "🔥", id: null, count: 3 }], re: { author: "Mara", text: "**holding?**" } }]]);
  const [a, b] = toMessages([own, site], ch("market-talk"), extras);
  assert.deepEqual([a.re, a.reactions?.[0].count], [{ author: "Mara", text: "holding?" }, 3]);
  assert.deepEqual([b.re, b.text], [{ author: "Kit", text: "Are you holding?" }, "Until the close"]);
});
